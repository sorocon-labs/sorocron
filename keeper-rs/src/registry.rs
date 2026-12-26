//! The registry calls the keeper makes: reads answered by simulation
//! (`job_count`, `limits`, `get_jobs`, `due_jobs`, `is_due`, `current_fee`, `config`,
//! `keeper_stats`, `get_keeper`), its events, and the transactions `execute_batch` and `stake`, which are
//! simulated, checked, assembled, signed and sent, from the keeper's account
//! or from a channel account, plus the `RestoreFootprint` a simulation can
//! ask for first.

use ed25519_dalek::SigningKey;
use sha2::{Digest, Sha256};
use stellar_rpc_client::{
    AuthMode, Client, EventStart, EventType, FeeStat, GetEventsResponse,
    SimulateTransactionResponse,
};
use stellar_xdr::{
    Asset, ContractId, ContractIdPreimage, Hash, HashIdPreimage, HashIdPreimageContractId,
    Int128Parts, Limits, ReadXdr, ScAddress, ScVal, SorobanAuthorizationEntry,
    SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials,
    SorobanTransactionData, Transaction, TransactionEnvelope, TransactionV1Envelope, VecM,
    WriteXdr,
};

use crate::config::{address, Config};
use crate::fees::MIN_FEE;
use crate::job_index::{job_from, IndexedJob};
use crate::topup::KeeperStake;
use crate::tx::{self, Error};

/// Registry error names by code (contracts/registry/src/errors.rs).
const ERRORS: [&str; 35] = [
    "Paused",
    "JobNotFound",
    "InvalidInterval",
    "InvalidFee",
    "InvalidAmount",
    "ForbiddenTarget",
    "JobNotDue",
    "InsufficientJobBalance",
    "MaxRunsReached",
    "ResolverRejected",
    "KeeperNotFound",
    "InsufficientStake",
    "KeeperUnbonding",
    "UnbondingNotStarted",
    "UnbondingNotFinished",
    "ExecutorNotSet",
    "ExecutorAlreadySet",
    "NoPendingAdmin",
    "JobPaused",
    "JobExpired",
    "IntervalTooShort",
    "TooManyArgs",
    "TargetFailed",
    "InvalidBatchSize",
    "LengthMismatch",
    "KeeperNotAllowed",
    "NotAssignedKeeper",
    "TargetHalted",
    "InvalidCalendar",
    "InvalidSetting",
    "TooManyKeepers",
    "AwaitingDependency",
    "NoPendingUpgrade",
    "UpgradeNotReady",
    "NoPendingOwner",
];

/// Turns a simulation error into `Name (#code)` when it is a registry error.
pub fn describe_error(message: &str) -> String {
    let code = message
        .split("Error(Contract, #")
        .nth(1)
        .and_then(|rest| rest.split(')').next())
        .and_then(|n| n.parse::<usize>().ok());
    match code {
        Some(c) if (1..=ERRORS.len()).contains(&c) => format!("{} (#{c})", ERRORS[c - 1]),
        Some(c) => format!("contract error #{c}"),
        None => message.lines().next().unwrap_or(message).to_owned(),
    }
}

/// What happened to one `execute_batch` attempt.
#[derive(Debug, PartialEq)]
pub enum BatchOutcome {
    /// Sent and applied: the jobs that ran, the fees they earned and the hash.
    Executed {
        ran: Vec<u64>,
        earned: i128,
        hash: String,
    },
    /// Dry run: the jobs simulation says would run.
    Simulated(Vec<u64>),
    /// Nothing in the batch would run, or simulation failed; the reason.
    Skipped(String),
    /// The runnable jobs earn less than the transaction costs, or (when fees
    /// aren't in XLM) cost more than `MAX_COST_PER_JOB_STROOPS` each.
    Unprofitable {
        ran: Vec<u64>,
        earned: i128,
        cost: i128,
    },
    /// One of the jobs stops the batch: the simulation failed as a whole (a
    /// job exhausting the budget, say), or a job asked for the keeper's
    /// authorization. The keeper retries the jobs one by one to find it.
    JobProblem(String),
    /// Simulated and worth running, but sending failed or the transaction
    /// didn't apply; the error. Another keeper may have run the jobs first,
    /// or the inclusion fee was too low.
    SendFailed(String),
    /// Something the batch touches was archived: simulation says it has to
    /// be restored first, and what that costs.
    NeedsRestore(Restore),
}

/// Archived ledger entries a simulation needs restored first, from its
/// restore preamble: the footprint to restore and the restore's resource fee.
#[derive(Debug, Clone, PartialEq)]
pub struct Restore {
    /// Resource fee of the restore, in stroops.
    pub fee: u64,
    pub data: SorobanTransactionData,
}

/// The restore a simulation asks for, if any.
pub fn restore_needed(sim: &SimulateTransactionResponse) -> Result<Option<Restore>, Error> {
    let Some(preamble) = &sim.restore_preamble else {
        return Ok(None);
    };
    let data =
        SorobanTransactionData::from_xdr_base64(&preamble.transaction_data, Limits::depth(64))?;
    Ok(Some(Restore {
        fee: preamble.min_resource_fee,
        data,
    }))
}

/// What to do about a batch that needs archived state restored.
#[derive(Debug, PartialEq, Eq)]
pub enum RestorePlan {
    /// Send the restore, then simulate the batch again.
    Send,
    /// Restores are off, or this one costs more than allowed. One of the
    /// batch's jobs needs it, so the batch is split to find that job.
    Refuse(String),
    /// A dry run: nothing is restored; the reason the batch is skipped.
    DryRun(String),
}

/// Restores happen only up to `MAX_RESTORE_FEE_STROOPS` (`max`; 0 turns
/// them off) and never in a dry run, as in the TypeScript keeper.
pub fn plan_restore(fee: u64, max: i128, dry_run: bool) -> RestorePlan {
    if max <= 0 {
        RestorePlan::Refuse(format!(
            "archived state needs a restore (~{fee} stroops); set MAX_RESTORE_FEE_STROOPS to allow it"
        ))
    } else if i128::from(fee) > max {
        RestorePlan::Refuse(format!(
            "archived state needs a restore (~{fee} stroops), above MAX_RESTORE_FEE_STROOPS ({max})"
        ))
    } else if dry_run {
        RestorePlan::DryRun(format!(
            "would restore archived state first (~{fee} stroops)"
        ))
    } else {
        RestorePlan::Send
    }
}

/// Ledgers (about 8 minutes) the keeper's signature on its authorization
/// stays valid when a channel account sends the transaction.
const AUTH_VALID_LEDGERS: u32 = 100;

/// Refuses any authorization beyond `registry.function(...)` itself. A job's
/// target can ask for the keeper's own authorization (a transfer of its XLM,
/// say), and simulation records that under the keeper's signature; the
/// registry can't stop it, so the signer has to look. The keeper authorizes
/// either as the transaction source or, when a channel account sends it,
/// with address credentials, which must be the keeper's own.
pub fn check_auth(
    entries: &[SorobanAuthorizationEntry],
    registry: [u8; 32],
    function: &str,
    keeper: &ScAddress,
) -> Result<(), String> {
    for entry in entries {
        if let SorobanCredentials::Address(credentials) = &entry.credentials {
            if &credentials.address != keeper {
                return Err(format!(
                    "refusing to sign: the call also needs authorization from {}",
                    describe_address(&credentials.address)
                ));
            }
        }
        let root = &entry.root_invocation;
        let expected = match &root.function {
            SorobanAuthorizedFunction::ContractFn(call) => {
                call.contract_address == ScAddress::Contract(ContractId(Hash(registry)))
                    && call.function_name.0.to_utf8_string_lossy() == function
            }
            _ => false,
        };
        if !expected {
            return Err(format!(
                "refusing to sign: the call would also authorize {}",
                describe(root)
            ));
        }
        if let Some(inner) = root.sub_invocations.first() {
            return Err(format!(
                "refusing to sign: the call would also authorize {} inside {function}",
                describe(inner)
            ));
        }
    }
    Ok(())
}

fn describe_address(address: &ScAddress) -> String {
    match address {
        ScAddress::Account(stellar_xdr::AccountId(
            stellar_xdr::PublicKey::PublicKeyTypeEd25519(stellar_xdr::Uint256(key)),
        )) => stellar_strkey::ed25519::PublicKey(*key)
            .to_string()
            .as_str()
            .to_owned(),
        ScAddress::Contract(ContractId(Hash(id))) => stellar_strkey::Contract(*id)
            .to_string()
            .as_str()
            .to_owned(),
        other => format!("{other:?}"),
    }
}

fn describe(invocation: &SorobanAuthorizedInvocation) -> String {
    match &invocation.function {
        SorobanAuthorizedFunction::ContractFn(call) => {
            let contract = match &call.contract_address {
                ScAddress::Contract(ContractId(Hash(id))) => stellar_strkey::Contract(*id)
                    .to_string()
                    .as_str()
                    .to_owned(),
                other => format!("{other:?}"),
            };
            format!(
                "{} on {contract}",
                call.function_name.0.to_utf8_string_lossy()
            )
        }
        _ => "a contract deployment".into(),
    }
}

/// Splits due jobs into batches of at most `size` (the registry allows 20).
pub fn batches(ids: &[u64], size: usize) -> Vec<Vec<u64>> {
    ids.chunks(size.clamp(1, 20)).map(<[u64]>::to_vec).collect()
}

/// Splits a batch that doesn't pay into two halves to try separately, so
/// one expensive job can't hold back cheap ones. The first half is the
/// larger.
pub fn halves(ids: &[u64]) -> (Vec<u64>, Vec<u64>) {
    let (a, b) = ids.split_at(ids.len().div_ceil(2));
    (a.to_vec(), b.to_vec())
}

/// `execute_batch` returns, per job, whether it would run.
pub fn ran_flags(value: &ScVal, len: usize) -> Vec<bool> {
    let flags: Vec<bool> = match value {
        ScVal::Vec(Some(items)) => items
            .iter()
            .map(|v| matches!(v, ScVal::Bool(true)))
            .collect(),
        _ => vec![],
    };
    (0..len)
        .map(|i| flags.get(i).copied().unwrap_or(false))
        .collect()
}

/// A batch is worth sending when its fees, less the network cost, reach
/// `min_profit`. Only meaningful when fees are paid in XLM like the network fee.
pub fn profitable(earned: i128, cost: i128, min_profit: i128) -> bool {
    earned - cost >= min_profit
}

/// Contract id of the native XLM token on the network with this passphrase.
pub fn native_token_id(passphrase: &str) -> [u8; 32] {
    let preimage = HashIdPreimage::ContractId(HashIdPreimageContractId {
        network_id: Hash(tx::network_id(passphrase)),
        contract_id_preimage: ContractIdPreimage::Asset(Asset::Native),
    });
    let bytes = preimage
        .to_xdr(Limits::none())
        .expect("a fixed-size preimage encodes");
    Sha256::digest(bytes).into()
}

pub fn i128_of(value: &ScVal) -> Option<i128> {
    match value {
        ScVal::I128(parts) => Some(((parts.hi as i128) << 64) | parts.lo as i128),
        _ => None,
    }
}

/// The value under `key` in a contract struct (a symbol-keyed map).
pub fn field<'a>(value: &'a ScVal, key: &str) -> Option<&'a ScVal> {
    let ScVal::Map(Some(entries)) = value else {
        return None;
    };
    entries
        .iter()
        .find(|e| matches!(&e.key, ScVal::Symbol(s) if s.0.as_slice() == key.as_bytes()))
        .map(|e| &e.val)
}

/// `limits()`'s `max_get_jobs_limit`: how many ids one `due_jobs` call
/// checks. `None` when it is missing or zero.
pub fn page_size(limits: &ScVal) -> Option<u32> {
    match field(limits, "max_get_jobs_limit") {
        Some(ScVal::U32(n)) if *n > 0 => Some(*n),
        _ => None,
    }
}

/// The job ids in a `due_jobs` result (`Vec<u64>`).
pub fn job_ids(value: &ScVal) -> Option<Vec<u64>> {
    let ScVal::Vec(Some(items)) = value else {
        return None;
    };
    items
        .iter()
        .map(|v| match v {
            ScVal::U64(id) => Some(*id),
            _ => None,
        })
        .collect()
}

/// The registry settings the keeper needs.
#[derive(Debug, Default, PartialEq)]
pub struct Settings {
    /// Jobs pay keepers in native XLM, so fees and network cost compare.
    pub fee_is_native: bool,
    /// Stake a keeper needs to execute, in the stake token's units.
    pub min_stake: i128,
    /// Nothing can run: the registry is paused or has no executor yet.
    pub halted: bool,
}

/// Reads `Settings` from the value `config()` returned.
pub fn settings_from(config: &ScVal, native_token: [u8; 32]) -> Settings {
    Settings {
        fee_is_native: matches!(
            field(config, "fee_token"),
            Some(ScVal::Address(ScAddress::Contract(id))) if id.0 .0 == native_token
        ),
        min_stake: field(config, "min_stake").and_then(i128_of).unwrap_or(0),
        halted: matches!(field(config, "paused"), Some(ScVal::Bool(true)))
            || matches!(field(config, "executor"), Some(ScVal::Void)),
    }
}

/// The keeper's standing, from `keeper_stats`.
#[derive(Debug, PartialEq)]
pub struct Standing {
    pub stake: i128,
    pub slashed: i128,
    /// Can execute jobs right now.
    pub eligible: bool,
}

/// Reads `keeper_stats`'s value: `None` for a keeper that never staked.
pub fn standing_from(value: &ScVal) -> Option<Standing> {
    if !matches!(value, ScVal::Map(Some(_))) {
        return None;
    }
    Some(Standing {
        stake: field(value, "stake").and_then(i128_of).unwrap_or(0),
        slashed: field(value, "slashed").and_then(i128_of).unwrap_or(0),
        eligible: matches!(field(value, "eligible"), Some(ScVal::Bool(true))),
    })
}

fn i128_val(n: i128) -> ScVal {
    ScVal::I128(Int128Parts {
        hi: (n >> 64) as i64,
        lo: n as u64,
    })
}

/// The stake fields of `get_keeper`'s `Option<Keeper>`: `None` (void) for an
/// account that has never staked.
pub fn keeper_stake(value: &ScVal) -> Option<KeeperStake> {
    let ScVal::Map(Some(entries)) = value else {
        return None;
    };
    let field = |name: &[u8]| {
        entries
            .iter()
            .find(|e| matches!(&e.key, ScVal::Symbol(s) if s.0.as_slice() == name))
            .map(|e| &e.val)
    };
    Some(KeeperStake {
        stake: field(b"stake").and_then(i128_of).unwrap_or(0),
        unbonding_at: match field(b"unbonding_at") {
            Some(ScVal::U64(at)) => Some(*at),
            _ => None,
        },
    })
}

/// An `execute_batch` transaction, its simulation and the jobs that run in it.
type SimulatedBatch = (Transaction, SimulateTransactionResponse, Vec<u64>);

pub struct Registry {
    rpc: Client,
    config: Config,
    /// `due_jobs` page size, read from `limits()` on first use. `None` inside
    /// means this registry has no usable `limits`/`due_jobs`, so the keeper
    /// falls back to one `is_due` per job.
    page: std::sync::OnceLock<Option<u32>>,
}

impl Registry {
    /// Calls the registry through `rpc`.
    pub fn new(config: Config, rpc: Client) -> Self {
        Registry {
            rpc,
            config,
            page: std::sync::OnceLock::new(),
        }
    }

    /// Calls the registry through another RPC endpoint from now on.
    pub fn use_rpc(&mut self, rpc: Client) {
        self.rpc = rpc;
    }

    /// Jobs per `execute_batch`.
    pub fn batch_size(&self) -> usize {
        self.config.batch_size
    }

    /// Recent Soroban inclusion fees, to bid from.
    pub async fn fee_stats(&self) -> Result<FeeStat, Error> {
        Ok(self.rpc.get_fee_stats().await?.soroban_inclusion_fee)
    }

    pub fn keeper_address(&self) -> String {
        address(&self.config.keeper)
    }

    /// Native XLM balance of `account` (a `G...` address), in stroops.
    pub async fn native_balance(&self, account: &str) -> Result<i64, Error> {
        Ok(self.rpc.get_account(account).await?.balance)
    }

    /// Next sequence number for `source`'s account, or 0 when it doesn't
    /// exist yet (fine for simulating reads).
    async fn next_sequence(&self, source: &SigningKey) -> i64 {
        match self.rpc.get_account(&address(source)).await {
            Ok(account) => account.seq_num.0 + 1,
            Err(_) => 0,
        }
    }

    /// Simulates `function(args)` sent by the keeper, bidding `inclusion_fee`.
    /// Reads pass `MIN_FEE`: simulation doesn't charge it.
    async fn simulate(
        &self,
        function: &str,
        args: Vec<ScVal>,
        inclusion_fee: u32,
    ) -> Result<Result<(Transaction, SimulateTransactionResponse, ScVal), String>, Error> {
        self.simulate_from(&self.config.keeper, function, args, inclusion_fee)
            .await
    }

    /// Simulates `function(args)` in a transaction from `source`.
    async fn simulate_from(
        &self,
        source: &SigningKey,
        function: &str,
        args: Vec<ScVal>,
        inclusion_fee: u32,
    ) -> Result<Result<(Transaction, SimulateTransactionResponse, ScVal), String>, Error> {
        let tx = tx::invoke(
            source,
            self.next_sequence(source).await,
            self.config.registry,
            function,
            args,
            inclusion_fee,
        )?;
        let envelope = TransactionEnvelope::Tx(TransactionV1Envelope {
            tx: tx.clone(),
            signatures: VecM::default(),
        });
        let sim = self
            .rpc
            .simulate_transaction_envelope(&envelope, None)
            .await?;
        if let Some(error) = &sim.error {
            return Ok(Err(describe_error(error)));
        }
        let value = sim
            .results()?
            .into_iter()
            .next()
            .map(|r| r.xdr)
            .unwrap_or(ScVal::Void);
        Ok(Ok((tx, sim, value)))
    }

    pub async fn job_count(&self) -> Result<u64, Error> {
        match self.simulate("job_count", vec![], MIN_FEE).await? {
            Ok((_, _, ScVal::U64(n))) => Ok(n),
            Ok((_, _, other)) => Err(format!("job_count returned {other:?}").into()),
            Err(e) => Err(e.into()),
        }
    }

    pub async fn is_due(&self, job_id: u64) -> Result<bool, Error> {
        Ok(matches!(
            self.simulate("is_due", vec![ScVal::U64(job_id)], MIN_FEE)
                .await?,
            Ok((_, _, ScVal::Bool(true)))
        ))
    }

    /// How many ids one `due_jobs` call checks: `limits().max_get_jobs_limit`,
    /// read once. The keeper must step by exactly the contract's own cap:
    /// a larger step would skip the ids the contract silently cut off.
    /// `None` when the registry can't say (an older deployment), in which
    /// case the caller falls back to `is_due` per job.
    pub async fn due_page_size(&self) -> Result<Option<u32>, Error> {
        if let Some(page) = self.page.get() {
            return Ok(*page);
        }
        let page = match self.simulate("limits", vec![], MIN_FEE).await? {
            Ok((_, _, value)) => page_size(&value),
            Err(_) => None,
        };
        Ok(*self.page.get_or_init(|| page))
    }

    /// The jobs with ids in `[start, start + limit)` and the ledger they were
    /// read at, one simulation. Cancelled ids are left out.
    pub async fn get_jobs(&self, start: u64, limit: u32) -> Result<(Vec<IndexedJob>, u32), Error> {
        let args = vec![ScVal::U64(start), ScVal::U32(limit)];
        let (_, sim, value) = self
            .simulate("get_jobs", args, MIN_FEE)
            .await?
            .map_err(Error::from)?;
        let jobs = match &value {
            ScVal::Vec(Some(items)) => items.iter().map(job_from).collect(),
            _ => None,
        };
        match jobs {
            Some(jobs) => Ok((jobs, sim.latest_ledger)),
            None => Err("get_jobs returned jobs this keeper can't read".into()),
        }
    }

    /// The latest ledger the RPC server has.
    pub async fn latest_ledger(&self) -> Result<u32, Error> {
        Ok(self.rpc.get_latest_ledger().await?.sequence)
    }

    /// One page of the registry's events.
    pub async fn events(
        &self,
        start: EventStart,
        limit: usize,
    ) -> Result<GetEventsResponse, Error> {
        let registry = stellar_strkey::Contract(self.config.registry);
        Ok(self
            .rpc
            .get_events(
                start,
                Some(EventType::Contract),
                &[registry.to_string().as_str().to_owned()],
                &[],
                Some(limit),
            )
            .await?)
    }

    /// The due job ids in `[start, start + limit)`, one simulation.
    pub async fn due_jobs(&self, start: u64, limit: u32) -> Result<Vec<u64>, Error> {
        match self
            .simulate(
                "due_jobs",
                vec![ScVal::U64(start), ScVal::U32(limit)],
                MIN_FEE,
            )
            .await?
        {
            Ok((_, _, value)) => {
                job_ids(&value).ok_or_else(|| format!("due_jobs returned {value:?}").into())
            }
            Err(e) => Err(e.into()),
        }
    }

    /// The fee a run of `job_id` would pay now (0 when it can't be read).
    pub async fn current_fee(&self, job_id: u64) -> Result<i128, Error> {
        Ok(
            match self
                .simulate("current_fee", vec![ScVal::U64(job_id)], MIN_FEE)
                .await?
            {
                Ok((_, _, value)) => i128_of(&value).unwrap_or(0),
                Err(_) => 0,
            },
        )
    }

    /// The registry settings the keeper needs: whether fees are in XLM, and
    /// the minimum stake.
    pub async fn settings(&self) -> Result<Settings, Error> {
        match self.simulate("config", vec![], MIN_FEE).await? {
            Ok((_, _, value)) => Ok(settings_from(
                &value,
                native_token_id(&self.config.passphrase),
            )),
            Err(e) => Err(e.into()),
        }
    }

    /// The keeper's stake and whether it is unbonding; `None` before its
    /// first stake.
    pub async fn get_keeper(&self) -> Result<Option<KeeperStake>, Error> {
        let args = vec![tx::account_address(&self.config.keeper)];
        match self.simulate("get_keeper", args, MIN_FEE).await? {
            Ok((_, _, value)) => Ok(keeper_stake(&value)),
            Err(e) => Err(e.into()),
        }
    }

    /// Stakes `amount` more stroops from the keeper's account in a
    /// transaction bidding `inclusion_fee`, and returns the new stake.
    pub async fn stake(&self, amount: i128, inclusion_fee: u32) -> Result<i128, Error> {
        let args = vec![tx::account_address(&self.config.keeper), i128_val(amount)];
        let (unsigned, sim, value) = self
            .simulate("stake", args, inclusion_fee)
            .await?
            .map_err(Error::from)?;
        if let Some(restore) = restore_needed(&sim)? {
            return Err(format!(
                "staking needs archived state restored first (~{} stroops)",
                restore.fee
            )
            .into());
        }
        self.send(&self.config.keeper, unsigned, sim).await?;
        Ok(i128_of(&value).unwrap_or(amount))
    }

    /// Whether to restore archived state costing `fee` stroops, given
    /// `MAX_RESTORE_FEE_STROOPS` and `--dry-run`.
    pub fn plan_restore(&self, fee: u64) -> RestorePlan {
        plan_restore(fee, self.config.max_restore_fee, self.config.dry_run)
    }

    /// Sends the `RestoreFootprint` a simulation asked for from `source`
    /// (the keeper, or the channel account that simulated the batch),
    /// bidding `inclusion_fee`, and waits for it to apply. Returns its hash.
    pub async fn restore(
        &self,
        source: &SigningKey,
        restore: &Restore,
        inclusion_fee: u32,
    ) -> Result<String, Error> {
        let unsigned = tx::restore_footprint(
            source,
            self.next_sequence(source).await,
            restore.data.clone(),
            restore.fee,
            inclusion_fee,
        )?;
        self.submit(source, unsigned).await
    }

    /// The keeper's stake and eligibility, or `None` if it never staked.
    pub async fn keeper_standing(&self) -> Result<Option<Standing>, Error> {
        let args = vec![tx::account_address(&self.config.keeper)];
        match self.simulate("keeper_stats", args, MIN_FEE).await? {
            Ok((_, _, value)) => Ok(standing_from(&value)),
            Err(e) => Err(e.into()),
        }
    }

    /// Simulates `execute_batch(job_ids)` from `source` and checks what it
    /// authorizes. Returns the transaction, its simulation and the jobs that
    /// would run, or the outcome when it can't go ahead.
    async fn simulate_batch(
        &self,
        source: &SigningKey,
        job_ids: &[u64],
        inclusion_fee: u32,
    ) -> Result<Result<SimulatedBatch, BatchOutcome>, Error> {
        let ids = ScVal::Vec(Some(
            job_ids
                .iter()
                .map(|id| ScVal::U64(*id))
                .collect::<Vec<_>>()
                .try_into()?,
        ));
        let args = vec![tx::account_address(&self.config.keeper), ids];
        let (unsigned, sim, value) = match self
            .simulate_from(source, "execute_batch", args, inclusion_fee)
            .await?
        {
            Ok(simulated) => simulated,
            // Registry errors (paused, not staked) apply to every job; any
            // other failure comes from something one of the jobs does.
            Err(reason) if reason.contains('#') => return Ok(Err(BatchOutcome::Skipped(reason))),
            Err(reason) => return Ok(Err(BatchOutcome::JobProblem(reason))),
        };
        if let Some(restore) = restore_needed(&sim)? {
            return Ok(Err(BatchOutcome::NeedsRestore(restore)));
        }
        let auth: Vec<SorobanAuthorizationEntry> = sim
            .results()?
            .into_iter()
            .next()
            .map(|r| r.auth)
            .unwrap_or_default();
        let keeper = tx::account_sc_address(&self.config.keeper);
        if let Err(reason) = check_auth(&auth, self.config.registry, "execute_batch", &keeper) {
            return Ok(Err(BatchOutcome::JobProblem(reason)));
        }
        let ran = job_ids
            .iter()
            .zip(ran_flags(&value, job_ids.len()))
            .filter_map(|(id, ran)| ran.then_some(*id))
            .collect();
        Ok(Ok((unsigned, sim, ran)))
    }

    /// Runs every job in `job_ids` that may run now in one transaction from
    /// `source` (the keeper, or a channel account) bidding `inclusion_fee`,
    /// once simulation shows something runs and, when fees are in XLM, that
    /// the fees cover the cost by `min_profit` stroops.
    pub async fn execute_batch(
        &self,
        source: &SigningKey,
        job_ids: &[u64],
        fee_is_native: bool,
        inclusion_fee: u32,
    ) -> Result<BatchOutcome, Error> {
        let (unsigned, sim, ran) = match self.simulate_batch(source, job_ids, inclusion_fee).await?
        {
            // Jobs that can't run yet (a resolver says no, say) would still
            // add to the transaction's cost: send only the ones that can.
            Ok((_, _, ran)) if !ran.is_empty() && ran.len() < job_ids.len() => {
                match self.simulate_batch(source, &ran, inclusion_fee).await? {
                    Ok(simulated) => simulated,
                    Err(outcome) => return Ok(outcome),
                }
            }
            Ok(simulated) => simulated,
            Err(outcome) => return Ok(outcome),
        };
        if ran.is_empty() {
            return Ok(BatchOutcome::Skipped("nothing would run".into()));
        }

        let mut earned = 0i128;
        for id in &ran {
            earned += self.current_fee(*id).await?;
        }
        let cost = sim.min_resource_fee as i128 + inclusion_fee as i128;
        let too_costly = !fee_is_native
            && self.config.max_cost_per_job > 0
            && cost > self.config.max_cost_per_job * ran.len() as i128;
        if too_costly || (fee_is_native && !profitable(earned, cost, self.config.min_profit)) {
            return Ok(BatchOutcome::Unprofitable { ran, earned, cost });
        }
        if self.config.dry_run {
            return Ok(BatchOutcome::Simulated(ran));
        }
        match self.send(source, unsigned, sim).await {
            Ok(hash) => Ok(BatchOutcome::Executed { ran, earned, hash }),
            Err(err) => Ok(BatchOutcome::SendFailed(err.to_string())),
        }
    }

    /// Assembles a simulated call, signs it as `source` and waits for it to
    /// apply. From a channel account, the keeper first signs its own
    /// authorization entry and the call is simulated again with that
    /// signature enforced, which also prices verifying it.
    async fn send(
        &self,
        source: &SigningKey,
        unsigned: Transaction,
        sim: SimulateTransactionResponse,
    ) -> Result<String, Error> {
        let mut auth = sim
            .results()?
            .into_iter()
            .next()
            .map(|r| r.auth)
            .unwrap_or_default();
        let mut sim = sim;
        if source.to_bytes() != self.config.keeper.to_bytes() {
            let valid_until = sim.latest_ledger + AUTH_VALID_LEDGERS;
            auth = auth
                .into_iter()
                .map(|entry| {
                    tx::sign_auth_entry(
                        entry,
                        &self.config.keeper,
                        &self.config.passphrase,
                        valid_until,
                    )
                })
                .collect::<Result<_, _>>()?;
            let signed = TransactionEnvelope::Tx(TransactionV1Envelope {
                tx: tx::with_auth(unsigned.clone(), auth.clone())?,
                signatures: VecM::default(),
            });
            sim = self
                .rpc
                .simulate_transaction_envelope(&signed, Some(AuthMode::Enforce))
                .await?;
            if let Some(error) = &sim.error {
                return Err(describe_error(error).into());
            }
        }
        let assembled = tx::assemble(
            unsigned,
            sim.transaction_data()?,
            auth,
            sim.min_resource_fee,
        )?;
        self.submit(source, assembled).await
    }

    /// Signs a ready transaction as `source`, sends it and waits for it to
    /// apply.
    async fn submit(&self, source: &SigningKey, ready: Transaction) -> Result<String, Error> {
        let envelope = tx::sign(ready, source, &self.config.passphrase)?;
        let hash = hex_hash(&envelope, &self.config.passphrase)?;
        let response = self.rpc.send_transaction_polling(&envelope).await?;
        if response.status != "SUCCESS" {
            return Err(format!(
                "transaction {hash} finished with status {}",
                response.status
            )
            .into());
        }
        Ok(hash)
    }
}

fn hex_hash(envelope: &TransactionEnvelope, passphrase: &str) -> Result<String, Error> {
    let hash = envelope.hash(tx::network_id(passphrase))?;
    Ok(hash.iter().map(|b| format!("{b:02x}")).collect())
}

#[cfg(test)]
mod tests {
    use super::*;

    fn symbol_map(entries: Vec<(&str, ScVal)>) -> ScVal {
        ScVal::Map(Some(stellar_xdr::ScMap(
            entries
                .into_iter()
                .map(|(k, v)| stellar_xdr::ScMapEntry {
                    key: ScVal::Symbol(stellar_xdr::ScSymbol(k.try_into().unwrap())),
                    val: v,
                })
                .collect::<Vec<_>>()
                .try_into()
                .unwrap(),
        )))
    }

    #[test]
    fn reads_the_due_jobs_page_size_from_limits() {
        let limits = symbol_map(vec![
            ("max_batch", ScVal::U32(64)),
            ("max_get_jobs_limit", ScVal::U32(50)),
        ]);
        assert_eq!(page_size(&limits), Some(50));
        let zero = symbol_map(vec![("max_get_jobs_limit", ScVal::U32(0))]);
        assert_eq!(page_size(&zero), None);
        assert_eq!(page_size(&symbol_map(vec![])), None);
        assert_eq!(page_size(&ScVal::Void), None);
    }

    #[test]
    fn reads_due_jobs_ids() {
        let ids = ScVal::Vec(Some(
            vec![ScVal::U64(3), ScVal::U64(49)].try_into().unwrap(),
        ));
        assert_eq!(job_ids(&ids), Some(vec![3, 49]));
        assert_eq!(
            job_ids(&ScVal::Vec(Some(stellar_xdr::ScVec(VecM::default())))),
            Some(vec![])
        );
        let bad = ScVal::Vec(Some(vec![ScVal::U32(3)].try_into().unwrap()));
        assert_eq!(job_ids(&bad), None);
        assert_eq!(job_ids(&ScVal::Void), None);
    }

    #[test]
    fn decodes_registry_errors() {
        assert_eq!(
            describe_error("HostError: Error(Contract, #7)\n..."),
            "JobNotDue (#7)"
        );
        assert_eq!(
            describe_error("Error(Contract, #32)"),
            "AwaitingDependency (#32)"
        );
        assert_eq!(describe_error("Error(Contract, #99)"), "contract error #99");
        assert_eq!(describe_error("network down\ndetails"), "network down");
    }

    #[test]
    fn splits_due_jobs_into_batches() {
        assert_eq!(
            batches(&[1, 2, 3, 4, 5], 2),
            vec![vec![1, 2], vec![3, 4], vec![5]]
        );
        assert_eq!(batches(&[1, 2, 3], 50), vec![vec![1, 2, 3]]);
        assert_eq!(batches(&(0..25).collect::<Vec<_>>(), 100).len(), 2);
        assert!(batches(&[], 10).is_empty());
    }

    #[test]
    fn halves_an_unprofitable_batch() {
        assert_eq!(halves(&[1, 2, 3, 4]), (vec![1, 2], vec![3, 4]));
        assert_eq!(halves(&[1, 2, 3]), (vec![1, 2], vec![3]));
        assert_eq!(halves(&[7, 9]), (vec![7], vec![9]));
    }

    #[test]
    fn reads_which_jobs_would_run() {
        let value = ScVal::Vec(Some(
            vec![ScVal::Bool(true), ScVal::Bool(false), ScVal::Bool(true)]
                .try_into()
                .unwrap(),
        ));
        assert_eq!(ran_flags(&value, 3), vec![true, false, true]);
        // A short or odd result never claims a job ran.
        assert_eq!(ran_flags(&value, 4), vec![true, false, true, false]);
        assert_eq!(ran_flags(&ScVal::Void, 2), vec![false, false]);
    }

    #[test]
    fn sends_only_batches_that_pay() {
        assert!(profitable(3_000_000, 2_200_000, 0));
        assert!(!profitable(2_000_000, 2_200_000, 0));
        assert!(!profitable(3_000_000, 2_200_000, 1_000_000));
    }

    #[test]
    fn knows_the_native_token() {
        let testnet = stellar_strkey::Contract(native_token_id(crate::config::TESTNET_PASSPHRASE));
        assert_eq!(
            testnet.to_string().as_str(),
            "CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC"
        );
        let parts = stellar_xdr::Int128Parts {
            hi: 0,
            lo: 2_500_000,
        };
        assert_eq!(i128_of(&ScVal::I128(parts)), Some(2_500_000));
        assert_eq!(i128_of(&ScVal::Void), None);
    }

    fn auth_entry(
        contract: [u8; 32],
        function: &str,
        nested: Vec<SorobanAuthorizedInvocation>,
    ) -> SorobanAuthorizationEntry {
        let invocation = |contract: [u8; 32],
                          function: &str,
                          nested: Vec<SorobanAuthorizedInvocation>| {
            SorobanAuthorizedInvocation {
                function: SorobanAuthorizedFunction::ContractFn(stellar_xdr::InvokeContractArgs {
                    contract_address: ScAddress::Contract(ContractId(Hash(contract))),
                    function_name: stellar_xdr::ScSymbol(function.try_into().unwrap()),
                    args: VecM::default(),
                }),
                sub_invocations: nested.try_into().unwrap(),
            }
        };
        SorobanAuthorizationEntry {
            credentials: stellar_xdr::SorobanCredentials::SourceAccount,
            root_invocation: invocation(contract, function, nested),
        }
    }

    fn keeper() -> ScAddress {
        tx::account_sc_address(&SigningKey::from_bytes(&[3u8; 32]))
    }

    /// The entry simulation records for the keeper when a channel account
    /// is the transaction source: address credentials, not source-account.
    fn from_channel(
        mut entry: SorobanAuthorizationEntry,
        signer: ScAddress,
    ) -> SorobanAuthorizationEntry {
        entry.credentials = SorobanCredentials::Address(stellar_xdr::SorobanAddressCredentials {
            address: signer,
            nonce: 7,
            signature_expiration_ledger: 0,
            signature: ScVal::Void,
        });
        entry
    }

    #[test]
    fn signs_only_the_registry_call() {
        let registry = [1u8; 32];
        let token = [2u8; 32];
        let ok = auth_entry(registry, "execute_batch", vec![]);
        assert!(check_auth(
            std::slice::from_ref(&ok),
            registry,
            "execute_batch",
            &keeper()
        )
        .is_ok());
        assert!(check_auth(&[], registry, "execute_batch", &keeper()).is_ok());

        // A job's target asking to move the keeper's tokens.
        let theft = auth_entry(
            registry,
            "execute_batch",
            vec![auth_entry(token, "transfer", vec![]).root_invocation],
        );
        let err = check_auth(&[theft], registry, "execute_batch", &keeper()).unwrap_err();
        assert!(err.contains("transfer on C"), "{err}");

        // Anything rooted elsewhere, or another registry function.
        assert!(check_auth(
            &[ok, auth_entry(token, "transfer", vec![])],
            registry,
            "execute_batch",
            &keeper()
        )
        .is_err());
        assert!(check_auth(
            &[auth_entry(registry, "cancel_job", vec![])],
            registry,
            "execute_batch",
            &keeper()
        )
        .is_err());
    }

    fn simulation(restore: Option<(&SorobanTransactionData, u64)>) -> SimulateTransactionResponse {
        let mut json = serde_json::json!({ "latestLedger": 1, "minResourceFee": "100" });
        if let Some((data, fee)) = restore {
            json["restorePreamble"] = serde_json::json!({
                "transactionData": data.to_xdr_base64(Limits::none()).unwrap(),
                "minResourceFee": fee.to_string(),
            });
        }
        serde_json::from_value(json).unwrap()
    }

    fn archived_footprint() -> SorobanTransactionData {
        SorobanTransactionData {
            ext: stellar_xdr::SorobanTransactionDataExt::V0,
            resources: stellar_xdr::SorobanResources {
                footprint: stellar_xdr::LedgerFootprint {
                    read_only: VecM::default(),
                    read_write: vec![stellar_xdr::LedgerKey::ContractData(
                        stellar_xdr::LedgerKeyContractData {
                            contract: ScAddress::Contract(ContractId(Hash([4u8; 32]))),
                            key: ScVal::LedgerKeyContractInstance,
                            durability: stellar_xdr::ContractDataDurability::Persistent,
                        },
                    )]
                    .try_into()
                    .unwrap(),
                },
                instructions: 0,
                disk_read_bytes: 0,
                write_bytes: 0,
            },
            resource_fee: 5_000,
        }
    }

    #[test]
    fn reads_the_restore_a_simulation_asks_for() {
        assert_eq!(restore_needed(&simulation(None)).unwrap(), None);
        let data = archived_footprint();
        assert_eq!(
            restore_needed(&simulation(Some((&data, 5_000)))).unwrap(),
            Some(Restore { fee: 5_000, data })
        );
    }

    #[test]
    fn restores_only_when_allowed() {
        assert_eq!(plan_restore(5_000, 10_000, false), RestorePlan::Send);
        assert_eq!(plan_restore(10_000, 10_000, false), RestorePlan::Send);
        let RestorePlan::Refuse(off) = plan_restore(5_000, 0, false) else {
            panic!("restores are off by default");
        };
        assert!(off.contains("set MAX_RESTORE_FEE_STROOPS"), "{off}");
        assert_eq!(
            plan_restore(5_000, 1_000, false),
            RestorePlan::Refuse(
                "archived state needs a restore (~5000 stroops), above MAX_RESTORE_FEE_STROOPS (1000)"
                    .into()
            )
        );
        // A dry run never restores, but only says so when it would have.
        assert!(matches!(
            plan_restore(5_000, 10_000, true),
            RestorePlan::DryRun(_)
        ));
        assert!(matches!(
            plan_restore(5_000, 0, true),
            RestorePlan::Refuse(_)
        ));
    }

    #[test]
    fn reads_the_keepers_stake() {
        let entry = |key: &str, val: ScVal| stellar_xdr::ScMapEntry {
            key: ScVal::Symbol(stellar_xdr::ScSymbol(key.try_into().unwrap())),
            val,
        };
        let keeper = |unbonding: ScVal| {
            ScVal::Map(Some(stellar_xdr::ScMap(
                vec![
                    entry("executions", ScVal::U32(3)),
                    entry("stake", i128_val(400_000_000)),
                    entry("unbonding_at", unbonding),
                ]
                .try_into()
                .unwrap(),
            )))
        };
        assert_eq!(
            keeper_stake(&keeper(ScVal::Void)),
            Some(KeeperStake {
                stake: 400_000_000,
                unbonding_at: None
            })
        );
        assert_eq!(
            keeper_stake(&keeper(ScVal::U64(1_800_000_000))).map(|k| k.unbonding_at),
            Some(Some(1_800_000_000))
        );
        assert_eq!(keeper_stake(&ScVal::Void), None);
        assert_eq!(i128_of(&i128_val(-5)), Some(-5));
        assert_eq!(i128_of(&i128_val(i128::MAX)), Some(i128::MAX));
    }

    #[test]
    fn signs_only_the_registry_call_from_a_channel() {
        let registry = [1u8; 32];
        let token = [2u8; 32];
        // The keeper's own entry, sent by a channel account: fine.
        let ok = from_channel(auth_entry(registry, "execute_batch", vec![]), keeper());
        assert!(check_auth(
            std::slice::from_ref(&ok),
            registry,
            "execute_batch",
            &keeper()
        )
        .is_ok());

        // The same theft as above is refused with address credentials too.
        let theft = from_channel(
            auth_entry(
                registry,
                "execute_batch",
                vec![auth_entry(token, "transfer", vec![]).root_invocation],
            ),
            keeper(),
        );
        let err = check_auth(&[theft], registry, "execute_batch", &keeper()).unwrap_err();
        assert!(err.contains("transfer on C"), "{err}");
        let elsewhere = from_channel(auth_entry(token, "transfer", vec![]), keeper());
        assert!(check_auth(
            &[ok.clone(), elsewhere],
            registry,
            "execute_batch",
            &keeper()
        )
        .is_err());

        // An entry someone else would have to sign: the keeper can't, and won't.
        let other = tx::account_sc_address(&SigningKey::from_bytes(&[4u8; 32]));
        let err = check_auth(
            &[from_channel(
                auth_entry(registry, "execute_batch", vec![]),
                other,
            )],
            registry,
            "execute_batch",
            &keeper(),
        )
        .unwrap_err();
        assert!(err.contains("authorization from G"), "{err}");
    }

    fn map(fields: Vec<(&str, ScVal)>) -> ScVal {
        ScVal::Map(Some(
            fields
                .into_iter()
                .map(|(k, v)| stellar_xdr::ScMapEntry {
                    key: ScVal::Symbol(stellar_xdr::ScSymbol(k.try_into().unwrap())),
                    val: v,
                })
                .collect::<Vec<_>>()
                .try_into()
                .unwrap(),
        ))
    }

    fn i128(n: i128) -> ScVal {
        ScVal::I128(stellar_xdr::Int128Parts {
            hi: (n >> 64) as i64,
            lo: n as u64,
        })
    }

    #[test]
    fn reads_registry_settings() {
        let native = [8u8; 32];
        let config = map(vec![
            (
                "fee_token",
                ScVal::Address(ScAddress::Contract(ContractId(Hash(native)))),
            ),
            ("min_stake", i128(1_000_000_000)),
        ]);
        assert_eq!(
            settings_from(&config, native),
            Settings {
                fee_is_native: true,
                min_stake: 1_000_000_000,
                halted: false,
            }
        );
        assert!(!settings_from(&config, [9u8; 32]).fee_is_native);
        assert_eq!(settings_from(&ScVal::Void, native), Settings::default());
    }

    #[test]
    fn reads_the_keepers_standing() {
        let stats = map(vec![
            ("eligible", ScVal::Bool(true)),
            ("executions", ScVal::U32(4)),
            ("slashed", i128(0)),
            ("stake", i128(1_050_000_000)),
        ]);
        assert_eq!(
            standing_from(&stats),
            Some(Standing {
                stake: 1_050_000_000,
                slashed: 0,
                eligible: true
            })
        );
        assert_eq!(standing_from(&ScVal::Void), None);
    }

    #[test]
    fn error_table_matches_the_contract() {
        // Codes are stable: 11 is KeeperNotFound, 23 TargetFailed, 27 NotAssignedKeeper.
        assert_eq!(ERRORS[10], "KeeperNotFound");
        assert_eq!(ERRORS[22], "TargetFailed");
        assert_eq!(ERRORS[26], "NotAssignedKeeper");
    }
}
