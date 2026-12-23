#![no_std]
//! # SoroCron Registry
//!
//! Decentralized automation for Soroban. Job owners register calls to be
//! made on a schedule (and optionally only when a resolver contract agrees),
//! prepaying a per-run fee. Staked keepers watch for due jobs, execute them,
//! and collect the fee.
//!
//! Security model (see `docs/security.md`): the registry custodies funds but
//! never calls job targets itself. Target calls go through a separate
//! executor contract that holds nothing, so jobs can't borrow the registry's
//! authority.

mod errors;
mod events;
mod executor;
#[cfg(test)]
mod invariants;
#[cfg(test)]
mod proptests;
mod schedule;
mod storage;
#[cfg(test)]
mod test;
#[cfg(test)]
mod test_review;
#[cfg(test)]
mod test_security;
#[cfg(test)]
mod test_v4;
#[cfg(test)]
mod test_v5;
#[cfg(test)]
mod test_windows_rotation;
mod types;

pub use errors::Error;
pub use schedule::{first_calendar_run, next_run_after, ramped_fee, smooth, split_fee};
pub use types::{
    AutoFunding, Config, Job, JobParams, JobSpec, JobState, JobUpdate, Keeper, KeeperStats,
    PendingUpgrade, Schedule,
};

use executor::ExecutorClient;
use soroban_sdk::{
    contract, contractimpl, contracttype, panic_with_error, token, vec, xdr::ToXdr, Address, Bytes,
    BytesN, ContractExecutable, Env, IntoVal, Symbol, Vec,
};
use types::KeeperRecent;

/// Function a resolver contract must expose: `should_run(job_id: u64) -> bool`.
pub const RESOLVER_FN: &str = "should_run";

/// Hard cap on `limit` in `get_jobs` and `due_jobs`, regardless of what the caller passes.
pub const MAX_GET_JOBS_LIMIT: u32 = 50;

/// Maximum number of jobs in one `create_jobs` or `execute_batch` call, and
/// of keepers in one `withdraw_stakes` call.
pub const MAX_BATCH: u32 = 20;

/// Maximum length of a job's keeper allowlist.
pub const MAX_JOB_KEEPERS: u32 = 10;

/// Upper bound for `protocol_fee_bps` (10%).
pub const MAX_BPS: u32 = 1_000;

/// Longest assigned window, in seconds. The bookkeeping that decides whether
/// a miss counts lives in temporary storage for two days, so windows must
/// end well within that.
pub const MAX_GRACE_PERIOD: u64 = 86_400;

/// Longest unbonding epoch, in seconds (30 days). Without a cap the admin
/// could set an epoch so long that keepers who start unbonding never get
/// their stake back.
pub const MAX_UNBONDING_EPOCH: u64 = 30 * 86_400;

/// Largest `min_interval`, in seconds (30 days). Without a cap the admin
/// could set a minimum no schedule meets (`u64::MAX`, say), so every new job
/// and every interval change to an existing one would be refused.
pub const MAX_MIN_INTERVAL: u64 = 30 * 86_400;

/// 100% in basis points: a missed window's sample in `recent_miss_bps`.
const MAX_BPS_SCALE: u64 = 10_000;

/// Consecutive failures before a job pauses itself, until the admin changes it.
pub const DEFAULT_MAX_FAILURES: u32 = 3;

/// Returned by `version()`. See its doc comment.
pub const VERSION: u32 = 8;

/// Read-only registry limits, in the units used by their corresponding views and settings.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Limits {
    pub max_get_jobs_limit: u32,
    pub max_batch: u32,
    pub max_job_keepers: u32,
    /// Maximum active keepers; `0` means the rotation has no cap.
    pub max_active_keepers: u32,
    pub max_grace_period: u64,
    pub max_unbonding_epoch: u64,
    pub max_bps: u32,
}

#[contract]
pub struct SoroCron;

#[contractimpl]
impl SoroCron {
    /// Initializes the registry.
    // Runs exactly once, at deploy time. The executor is connected afterwards
    // with `set_executor`, because it needs the registry's address in its own
    // constructor.
    pub fn __constructor(
        env: Env,
        admin: Address,
        fee_token: Address,
        stake_token: Address,
        min_stake: i128,
        unbonding_period: u64,
    ) {
        if min_stake < 0 {
            panic_with_error!(&env, Error::InvalidAmount);
        }
        storage::set_config(
            &env,
            &Config {
                admin,
                fee_token,
                stake_token,
                min_stake,
                unbonding_period,
                paused: false,
                executor: None,
                min_interval: 0,
                max_args: 0,
                protocol_fee_bps: 0,
                treasury: None,
                max_failures: DEFAULT_MAX_FAILURES,
                grace_period: 0,
                slash_bps: 0,
                unbonding_epoch: 0,
            },
        );
    }

    // ------------------------------------------------------------------
    // Jobs
    // ------------------------------------------------------------------

    /// Registers a new job and escrows `deposit` of the fee token.
    // Returns the new job id.
    pub fn create_job(
        env: Env,
        owner: Address,
        params: JobParams,
        deposit: i128,
    ) -> Result<u64, Error> {
        let config = storage::load_config(&env);
        ensure_not_paused(&config)?;
        owner.require_auth();

        validate_job(&env, &config, &params, deposit)?;
        token::TokenClient::new(&env, &config.fee_token).transfer(
            &owner,
            env.current_contract_address(),
            &deposit,
        );
        Ok(insert_job(&env, &owner, params, deposit))
    }

    /// Registers several jobs for one owner with a single token transfer.
    // `deposits[i]` funds `jobs[i]`. All-or-nothing: if any job is invalid,
    // none are created. Returns the new ids in input order.
    pub fn create_jobs(
        env: Env,
        owner: Address,
        jobs: Vec<JobParams>,
        deposits: Vec<i128>,
    ) -> Result<Vec<u64>, Error> {
        let config = storage::load_config(&env);
        ensure_not_paused(&config)?;
        owner.require_auth();

        if jobs.is_empty() || jobs.len() > MAX_BATCH {
            return Err(Error::InvalidBatchSize);
        }
        if jobs.len() != deposits.len() {
            return Err(Error::LengthMismatch);
        }
        let mut total: i128 = 0;
        for (params, deposit) in jobs.iter().zip(deposits.iter()) {
            validate_job(&env, &config, &params, deposit)?;
            total = total.checked_add(deposit).ok_or(Error::InvalidAmount)?;
        }

        token::TokenClient::new(&env, &config.fee_token).transfer(
            &owner,
            env.current_contract_address(),
            &total,
        );
        let mut ids = Vec::new(&env);
        for (params, deposit) in jobs.iter().zip(deposits.iter()) {
            ids.push_back(insert_job(&env, &owner, params, deposit));
        }
        Ok(ids)
    }

    /// Changes a job's call, schedule, fees, limits, resolver and keeper
    /// allowlist.
    // Owner only. The target can't change (cancel and recreate instead).
    // `next_run` is kept unless the calendar changes, so a new interval takes
    // effect after the next run.
    pub fn update_job(env: Env, job_id: u64, update: JobUpdate) -> Result<(), Error> {
        let config = storage::load_config(&env);
        ensure_not_paused(&config)?;
        let (mut spec, mut state) =
            storage::get_job_parts(&env, job_id).ok_or(Error::JobNotFound)?;
        spec.owner.require_auth();

        let interval = validate_schedule(
            &config,
            update.interval,
            &update.schedule,
            update.args.len(),
            update.fee_per_run,
            update.max_fee_per_run,
            &update.keepers,
        )?;

        if update.schedule != Schedule::Interval && update.schedule != spec.schedule {
            state.next_run = first_calendar_run(&update.schedule, env.ledger().timestamp());
        }
        spec.function = update.function;
        spec.args = update.args;
        spec.interval = interval;
        spec.schedule = update.schedule;
        spec.fee_per_run = update.fee_per_run;
        spec.max_fee_per_run = update.max_fee_per_run;
        spec.max_runs = update.max_runs;
        spec.end_at = update.end_at;
        spec.resolver = update.resolver;
        spec.keepers = update.keepers;
        if update.after != spec.after {
            state.leader_runs = leader_runs(&env, job_id, update.after)?;
            spec.after = update.after;
        }
        storage::set_spec(&env, job_id, &spec);
        storage::set_state(&env, job_id, &state);
        touch(&env, &config, job_id);

        events::JobUpdated {
            job_id,
            interval: spec.interval,
            fee_per_run: spec.fee_per_run,
            max_runs: spec.max_runs,
            end_at: spec.end_at,
        }
        .publish(&env);
        Ok(())
    }

    /// Tops up a job's fee balance.
    // Anyone may fund any job.
    pub fn fund_job(env: Env, from: Address, job_id: u64, amount: i128) -> Result<i128, Error> {
        let config = storage::load_config(&env);
        ensure_not_paused(&config)?;
        from.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut state = storage::get_state(&env, job_id).ok_or(Error::JobNotFound)?;

        token::TokenClient::new(&env, &config.fee_token).transfer(
            &from,
            env.current_contract_address(),
            &amount,
        );
        state.balance += amount;
        storage::set_state(&env, job_id, &state);
        touch(&env, &config, job_id);

        events::JobFunded {
            job_id,
            from,
            amount,
            balance: state.balance,
        }
        .publish(&env);
        Ok(state.balance)
    }

    /// Sets how a job tops itself up from the owner's allowance (`0, 0` = off).
    // When a run leaves fewer than `below_runs` runs funded, the registry pulls
    // `amount` of the fee token from what the owner approved for it. A failed
    // pull emits `JobAutoFundFailed` and never reverts the run. Accepting a job
    // handover clears the policy.
    pub fn set_auto_funding(
        env: Env,
        job_id: u64,
        amount: i128,
        below_runs: u32,
    ) -> Result<(), Error> {
        let spec = storage::get_spec(&env, job_id).ok_or(Error::JobNotFound)?;
        spec.owner.require_auth();
        if amount == 0 && below_runs == 0 {
            storage::remove_auto_funding(&env, job_id);
            return Ok(());
        }
        if amount <= 0 || below_runs == 0 {
            return Err(Error::InvalidSetting);
        }
        storage::set_auto_funding(&env, job_id, &AutoFunding { amount, below_runs });
        Ok(())
    }

    /// Returns the configured auto-funding policy, if any.
    pub fn get_auto_funding(env: Env, job_id: u64) -> Option<AutoFunding> {
        storage::get_auto_funding(&env, job_id)
    }

    /// Deletes a job and refunds its remaining balance to the owner.
    // Always allowed, even while the registry is paused.
    pub fn cancel_job(env: Env, job_id: u64) -> Result<i128, Error> {
        let config = storage::load_config(&env);
        let (spec, state) = storage::get_job_parts(&env, job_id).ok_or(Error::JobNotFound)?;
        spec.owner.require_auth();

        storage::remove_job(&env, job_id);
        storage::remove_owner_job(&env, &spec.owner, job_id);
        if state.balance > 0 {
            token::TokenClient::new(&env, &config.fee_token).transfer(
                &env.current_contract_address(),
                &spec.owner,
                &state.balance,
            );
        }

        events::JobCancelled {
            job_id,
            refund: state.balance,
        }
        .publish(&env);
        Ok(state.balance)
    }

    /// Withdraws part of a job's fee balance back to the owner, without
    /// cancelling the job.
    // Allowed while the registry is paused or the target is halted (it is an
    // exit, like `cancel_job`).
    pub fn withdraw_job_balance(env: Env, job_id: u64, amount: i128) -> Result<i128, Error> {
        let config = storage::load_config(&env);
        let (spec, mut state) = storage::get_job_parts(&env, job_id).ok_or(Error::JobNotFound)?;
        spec.owner.require_auth();

        if amount <= 0 || amount > state.balance {
            return Err(Error::InvalidAmount);
        }

        state.balance -= amount;
        storage::set_state(&env, job_id, &state);
        touch(&env, &config, job_id);
        token::TokenClient::new(&env, &config.fee_token).transfer(
            &env.current_contract_address(),
            &spec.owner,
            &amount,
        );

        events::JobWithdrawn {
            job_id,
            amount,
            balance: state.balance,
        }
        .publish(&env);
        Ok(state.balance)
    }

    /// Pauses (`active = false`) or resumes a job.
    // A paused job keeps its balance and schedule but can't be executed;
    // funding and cancelling still work. Resuming clears the failure count.
    // Owner only.
    pub fn set_job_active(env: Env, job_id: u64, active: bool) -> Result<(), Error> {
        let config = storage::load_config(&env);
        let (spec, mut state) = storage::get_job_parts(&env, job_id).ok_or(Error::JobNotFound)?;
        spec.owner.require_auth();

        state.active = active;
        if active {
            state.failures = 0;
        }
        storage::set_state(&env, job_id, &state);
        touch(&env, &config, job_id);

        events::JobActiveSet { job_id, active }.publish(&env);
        Ok(())
    }

    /// Starts handing a job to `new_owner`, who takes over by calling
    /// `accept_job_owner`.
    // Proposing again replaces the pending owner, and proposing the current
    // owner withdraws the proposal. Owner only.
    pub fn propose_job_owner(env: Env, job_id: u64, new_owner: Address) -> Result<(), Error> {
        let spec = storage::get_spec(&env, job_id).ok_or(Error::JobNotFound)?;
        spec.owner.require_auth();

        if new_owner == spec.owner {
            storage::remove_pending_owner(&env, job_id);
        } else {
            storage::set_pending_owner(&env, job_id, &new_owner);
        }
        events::JobOwnerProposed {
            job_id,
            owner: spec.owner,
            proposed: new_owner,
        }
        .publish(&env);
        Ok(())
    }

    /// Completes a job handover.
    // Must be signed by the proposed owner. The job keeps its id, balance,
    // schedule and run history.
    pub fn accept_job_owner(env: Env, job_id: u64) -> Result<(), Error> {
        let mut spec = storage::get_spec(&env, job_id).ok_or(Error::JobNotFound)?;
        let new_owner = storage::get_pending_owner(&env, job_id).ok_or(Error::NoPendingOwner)?;
        new_owner.require_auth();

        storage::remove_pending_owner(&env, job_id);
        // The policy pulls from the owner, so only the new owner may set one.
        storage::remove_auto_funding(&env, job_id);
        storage::remove_owner_job(&env, &spec.owner, job_id);
        storage::add_owner_job(&env, &new_owner, job_id);
        let previous = core::mem::replace(&mut spec.owner, new_owner.clone());
        storage::set_spec(&env, job_id, &spec);

        events::JobOwnerChanged {
            job_id,
            previous,
            new_owner,
        }
        .publish(&env);
        Ok(())
    }

    /// Executes a due job: calls the target through the executor, advances
    /// the schedule and pays the run's fee to the calling keeper (minus the
    /// protocol fee).
    // A failed target call is still charged and recorded.
    pub fn execute(env: Env, keeper: Address, job_id: u64) -> Result<(), Error> {
        let config = storage::load_config(&env);
        let (executor, info) = authorize_keeper(&env, &config, &keeper)?;
        let mut record = KeeperRecord::load(&env, &keeper, info);

        let mut payout = Payout::default();
        run_job(
            &env,
            &config,
            &executor,
            &keeper,
            &mut record,
            job_id,
            &mut payout,
        )?;
        record.save(&env, &keeper);
        settle(&env, &config, &keeper, &payout);
        Ok(())
    }

    /// Executes every job in `job_ids` that this keeper may run now, in
    /// order, and pays all earnings in one transfer.
    // Jobs that aren't due, are reserved for another keeper, or are rejected by
    // their resolver are skipped instead of reverting the batch. Returns, per
    // input id, whether it ran (a run whose target failed still counts as run).
    pub fn execute_batch(env: Env, keeper: Address, job_ids: Vec<u64>) -> Result<Vec<bool>, Error> {
        if job_ids.is_empty() || job_ids.len() > MAX_BATCH {
            return Err(Error::InvalidBatchSize);
        }
        let config = storage::load_config(&env);
        let (executor, info) = authorize_keeper(&env, &config, &keeper)?;
        let mut record = KeeperRecord::load(&env, &keeper, info);

        let mut ran = Vec::new(&env);
        let mut payout = Payout::default();
        for job_id in job_ids.iter() {
            let ok = run_job(
                &env,
                &config,
                &executor,
                &keeper,
                &mut record,
                job_id,
                &mut payout,
            )
            .is_ok();
            ran.push_back(ok);
        }
        record.save(&env, &keeper);
        settle(&env, &config, &keeper, &payout);
        Ok(ran)
    }

    // ------------------------------------------------------------------
    // Keepers
    // ------------------------------------------------------------------

    /// Stakes `amount` of the stake token.
    // Registers the keeper on first call and adds it to the assigned-window
    // rotation while there is room.
    pub fn stake(env: Env, keeper: Address, amount: i128) -> Result<i128, Error> {
        let config = storage::load_config(&env);
        ensure_not_paused(&config)?;
        keeper.require_auth();

        if amount <= 0 {
            return Err(Error::InvalidAmount);
        }
        let mut info = storage::get_keeper(&env, &keeper).unwrap_or(Keeper {
            stake: 0,
            unbonding_at: None,
            executions: 0,
            total_lateness: 0,
            missed: 0,
            slashed: 0,
        });
        if info.unbonding_at.is_some() {
            return Err(Error::KeeperUnbonding);
        }
        let was_eligible = ensure_active_keeper(&config, &info).is_ok();

        token::TokenClient::new(&env, &config.stake_token).transfer(
            &keeper,
            env.current_contract_address(),
            &amount,
        );
        info.stake += amount;
        storage::set_keeper(&env, &keeper, &info);
        // Joining the rotation or becoming eligible reassigns some runs.
        let joined = storage::add_active_keeper(&env, &keeper);
        if joined || !was_eligible {
            storage::reset_windows(&env);
        }

        events::KeeperStaked {
            keeper,
            amount,
            total: info.stake,
        }
        .publish(&env);
        Ok(info.stake)
    }

    /// Starts the unbonding period.
    // The keeper stops being eligible to execute immediately and leaves the
    // window rotation. With an unbonding epoch configured, the period starts
    // when the current epoch ends, so every keeper unbonding in the same epoch
    // can withdraw together. Returns the timestamp when stake is withdrawable.
    pub fn begin_unbonding(env: Env, keeper: Address) -> Result<u64, Error> {
        let config = storage::load_config(&env);
        keeper.require_auth();

        let mut info = storage::get_keeper(&env, &keeper).ok_or(Error::KeeperNotFound)?;
        if info.unbonding_at.is_some() {
            return Err(Error::KeeperUnbonding);
        }
        let withdrawable_at = schedule::unbonding_release(
            env.ledger().timestamp(),
            config.unbonding_period,
            config.unbonding_epoch,
        );
        info.unbonding_at = Some(withdrawable_at);
        storage::set_keeper(&env, &keeper, &info);
        storage::remove_active_keeper(&env, &keeper);
        storage::reset_windows(&env);

        events::KeeperUnbonding {
            keeper,
            withdrawable_at,
        }
        .publish(&env);
        Ok(withdrawable_at)
    }

    /// Withdraws the full stake once unbonding has finished.
    // Always allowed, even while the registry is paused.
    pub fn withdraw_stake(env: Env, keeper: Address) -> Result<i128, Error> {
        let config = storage::load_config(&env);
        keeper.require_auth();
        release_stake(&env, &config, &keeper)
    }

    /// Pays out every listed keeper whose unbonding has finished, to that
    /// keeper.
    // Anyone may call it, so one transaction can settle a whole unbonding
    // epoch. Returns the amount released per keeper (`0` for keepers that
    // aren't ready or don't exist).
    pub fn withdraw_stakes(env: Env, keepers: Vec<Address>) -> Result<Vec<i128>, Error> {
        if keepers.is_empty() || keepers.len() > MAX_BATCH {
            return Err(Error::InvalidBatchSize);
        }
        let config = storage::load_config(&env);
        let mut released = Vec::new(&env);
        for keeper in keepers.iter() {
            released.push_back(release_stake(&env, &config, &keeper).unwrap_or(0));
        }
        Ok(released)
    }

    // ------------------------------------------------------------------
    // Admin
    // ------------------------------------------------------------------

    /// Connects the executor contract.
    // Can only be done once, so users can verify which executor their jobs will
    // run through.
    pub fn set_executor(env: Env, executor: Address) -> Result<(), Error> {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        if config.executor.is_some() {
            return Err(Error::ExecutorAlreadySet);
        }
        config.executor = Some(executor.clone());
        storage::set_config(&env, &config);
        events::ExecutorSet { executor }.publish(&env);
        Ok(())
    }

    /// Starts an admin handover.
    // The proposed admin must call `accept_admin` to take over. Proposing again
    // replaces the pending proposal.
    pub fn propose_admin(env: Env, new_admin: Address) {
        let config = storage::load_config(&env);
        config.admin.require_auth();
        storage::set_pending_admin(&env, &new_admin);
        events::AdminProposed {
            current: config.admin,
            proposed: new_admin,
        }
        .publish(&env);
    }

    /// Completes an admin handover.
    // Must be signed by the proposed admin, which proves the new key is
    // controlled before the old one lets go.
    pub fn accept_admin(env: Env) -> Result<(), Error> {
        let mut config = storage::load_config(&env);
        let pending = storage::get_pending_admin(&env).ok_or(Error::NoPendingAdmin)?;
        pending.require_auth();

        storage::remove_pending_admin(&env);
        let previous = core::mem::replace(&mut config.admin, pending.clone());
        storage::set_config(&env, &config);

        events::AdminChanged {
            previous,
            new_admin: pending,
        }
        .publish(&env);
        Ok(())
    }

    /// Admin proposed with `propose_admin` that hasn't accepted yet.
    pub fn pending_admin(env: Env) -> Option<Address> {
        storage::get_pending_admin(&env)
    }

    /// Withdraws a pending admin proposal.
    // Current admin only.
    pub fn cancel_admin_proposal(env: Env) -> Result<(), Error> {
        let config = storage::load_config(&env);
        config.admin.require_auth();

        let pending = storage::get_pending_admin(&env).ok_or(Error::NoPendingAdmin)?;
        storage::remove_pending_admin(&env);

        events::AdminProposalCancelled {
            current: config.admin,
            cancelled: pending,
        }
        .publish(&env);
        Ok(())
    }

    /// Emergency switch.
    // While paused, no jobs run and no new funds enter; cancellations and stake
    // withdrawals keep working.
    pub fn set_paused(env: Env, paused: bool) {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        config.paused = paused;
        storage::set_config(&env, &config);
        if !paused {
            storage::reset_windows(&env);
        }
        events::PausedSet { paused }.publish(&env);
    }

    /// Circuit breaker for one contract: while halted, no job that calls
    /// `target` can run, without pausing the rest of the registry.
    // Owners keep withdrawing and cancelling as usual. Works while paused.
    pub fn set_target_halted(env: Env, target: Address, halted: bool) {
        let config = storage::load_config(&env);
        config.admin.require_auth();
        storage::set_target_halted(&env, &target, halted);
        if !halted {
            storage::set_target_resumed(&env, &target, env.ledger().timestamp());
        }
        events::TargetHaltSet { target, halted }.publish(&env);
    }

    pub fn set_min_stake(env: Env, min_stake: i128) -> Result<(), Error> {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        if min_stake < 0 {
            return Err(Error::InvalidAmount);
        }
        config.min_stake = min_stake;
        storage::set_config(&env, &config);
        // Who is eligible, and so who is assigned, may have changed.
        storage::reset_windows(&env);
        events::MinStakeSet { min_stake }.publish(&env);
        Ok(())
    }

    /// Sets the minimum `interval` new jobs may schedule, at most `MAX_MIN_INTERVAL`; `0` disables the check.
    pub fn set_min_interval(env: Env, min_interval: u64) -> Result<(), Error> {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        if min_interval > MAX_MIN_INTERVAL {
            return Err(Error::InvalidSetting);
        }
        config.min_interval = min_interval;
        storage::set_config(&env, &config);
        events::MinIntervalSet { min_interval }.publish(&env);
        Ok(())
    }

    /// Sets the maximum length of a job's `args` vector. `0` disables the check.
    pub fn set_max_args(env: Env, max_args: u32) {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        config.max_args = max_args;
        storage::set_config(&env, &config);
        events::MaxArgsSet { max_args }.publish(&env);
    }

    /// Sends `protocol_fee_bps` (at most `MAX_BPS`) of every run's fee to
    /// `treasury`. `0` turns the protocol fee off.
    pub fn set_protocol_fee(
        env: Env,
        protocol_fee_bps: u32,
        treasury: Option<Address>,
    ) -> Result<(), Error> {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        if protocol_fee_bps > MAX_BPS || (protocol_fee_bps > 0 && treasury.is_none()) {
            return Err(Error::InvalidSetting);
        }
        config.protocol_fee_bps = protocol_fee_bps;
        config.treasury = treasury.clone();
        storage::set_config(&env, &config);
        events::ProtocolFeeSet {
            protocol_fee_bps,
            treasury,
        }
        .publish(&env);
        Ok(())
    }

    /// Consecutive target failures after which a job pauses itself. `0` never pauses.
    pub fn set_max_failures(env: Env, max_failures: u32) {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        config.max_failures = max_failures;
        storage::set_config(&env, &config);
        events::MaxFailuresSet { max_failures }.publish(&env);
    }

    /// Turns on assigned keeper windows: for `grace_period` seconds (at most
    /// `MAX_GRACE_PERIOD`) after a run is due only its assigned keeper may
    /// execute it; after that anyone may.
    // A keeper that had its whole window and let it pass gets the miss recorded
    // in `keeper_stats`. Missing a window never costs stake: whether a run was
    // possible depends on things the job's owner controls, so a miss proves
    // nothing about the keeper. `grace_period = 0` returns to first come, first
    // served.
    pub fn set_keeper_windows(env: Env, grace_period: u64) -> Result<(), Error> {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        if grace_period > MAX_GRACE_PERIOD {
            return Err(Error::InvalidSetting);
        }
        config.grace_period = grace_period;
        config.slash_bps = 0;
        storage::set_config(&env, &config);
        storage::reset_windows(&env);
        events::KeeperWindowsSet { grace_period }.publish(&env);
        Ok(())
    }

    /// Groups unbonding into epochs of this many seconds, at most
    /// `MAX_UNBONDING_EPOCH`. `0` disables epochs.
    pub fn set_unbonding_epoch(env: Env, unbonding_epoch: u64) -> Result<(), Error> {
        let mut config = storage::load_config(&env);
        config.admin.require_auth();
        if unbonding_epoch > MAX_UNBONDING_EPOCH {
            return Err(Error::InvalidSetting);
        }
        config.unbonding_epoch = unbonding_epoch;
        storage::set_config(&env, &config);
        push_back_pending_upgrade(&env, &config);
        events::UnbondingEpochSet { unbonding_epoch }.publish(&env);
        Ok(())
    }

    /// Announces new registry code.
    // `apply_upgrade` installs it once `upgrade_delay()` seconds have passed,
    // which gives job owners time to review it and leave, and keepers time to
    // unbond and withdraw. Proposing again replaces the pending upgrade and
    // restarts the delay. Admin only. Returns when the upgrade becomes
    // available.
    pub fn propose_upgrade(env: Env, wasm_hash: BytesN<32>) -> u64 {
        let config = storage::load_config(&env);
        config.admin.require_auth();
        let now = env.ledger().timestamp();
        let available_at = now.saturating_add(upgrade_delay_for(&env, &config));
        storage::set_pending_upgrade(
            &env,
            &PendingUpgrade {
                wasm_hash: wasm_hash.clone(),
                proposed_at: now,
                available_at,
            },
        );
        events::UpgradeProposed {
            wasm_hash,
            available_at,
        }
        .publish(&env);
        available_at
    }

    /// Installs the pending upgrade once its delay has passed, keeping the
    /// registry's storage and address.
    // Admin only.
    pub fn apply_upgrade(env: Env) -> Result<(), Error> {
        let config = storage::load_config(&env);
        config.admin.require_auth();
        let pending = storage::get_pending_upgrade(&env).ok_or(Error::NoPendingUpgrade)?;
        if env.ledger().timestamp() < pending.available_at {
            return Err(Error::UpgradeNotReady);
        }

        storage::remove_pending_upgrade(&env);
        env.deployer()
            .update_current_contract(ContractExecutable::Wasm(pending.wasm_hash.clone()));
        events::Upgraded {
            wasm_hash: pending.wasm_hash,
            previous_version: VERSION,
        }
        .publish(&env);
        Ok(())
    }

    /// Withdraws the pending upgrade.
    // Admin only.
    pub fn cancel_upgrade(env: Env) -> Result<(), Error> {
        let config = storage::load_config(&env);
        config.admin.require_auth();
        let pending = storage::get_pending_upgrade(&env).ok_or(Error::NoPendingUpgrade)?;
        storage::remove_pending_upgrade(&env);
        events::UpgradeCancelled {
            wasm_hash: pending.wasm_hash,
        }
        .publish(&env);
        Ok(())
    }

    /// Sets how many seconds a proposed upgrade waits.
    // It can't be shorter than a keeper needs to unbond and withdraw
    // (`unbonding_period + unbonding_epoch`), so everyone can leave before new
    // code runs. Admin only.
    pub fn set_upgrade_delay(env: Env, upgrade_delay: u64) -> Result<(), Error> {
        let config = storage::load_config(&env);
        config.admin.require_auth();
        if upgrade_delay < min_upgrade_delay(&config) {
            return Err(Error::InvalidSetting);
        }
        storage::set_upgrade_delay(&env, upgrade_delay);
        push_back_pending_upgrade(&env, &config);
        events::UpgradeDelaySet { upgrade_delay }.publish(&env);
        Ok(())
    }

    // ------------------------------------------------------------------
    // Views
    // ------------------------------------------------------------------

    /// Interface version of this code.
    // Bumped whenever functions, types or events change, so clients can tell
    // which registry they're talking to.
    pub fn version() -> u32 {
        VERSION
    }

    pub fn config(env: Env) -> Config {
        storage::load_config(&env)
    }

    /// Protocol limits that clients may otherwise need to hardcode.
    pub fn limits() -> Limits {
        Limits {
            max_get_jobs_limit: MAX_GET_JOBS_LIMIT,
            max_batch: MAX_BATCH,
            max_job_keepers: MAX_JOB_KEEPERS,
            max_active_keepers: 0,
            max_grace_period: MAX_GRACE_PERIOD,
            max_unbonding_epoch: MAX_UNBONDING_EPOCH,
            max_bps: MAX_BPS,
        }
    }

    pub fn get_job(env: Env, job_id: u64) -> Option<Job> {
        storage::get_job(&env, job_id)
    }

    /// Just a job's run state (next run, balance, runs, failures, active):
    /// one small entry, so it is the cheap read for resolvers and keepers.
    pub fn get_job_state(env: Env, job_id: u64) -> Option<JobState> {
        storage::get_state(&env, job_id)
    }

    pub fn get_keeper(env: Env, keeper: Address) -> Option<Keeper> {
        storage::get_keeper(&env, &keeper)
    }

    /// Reputation summary for a keeper: executions, average lateness, missed
    /// windows, and stake lost to slashing before v5 removed it.
    pub fn keeper_stats(env: Env, keeper: Address) -> Option<KeeperStats> {
        let config = storage::load_config(&env);
        let info = storage::get_keeper(&env, &keeper)?;
        let recent = storage::get_keeper_recent(&env, &keeper);
        Some(KeeperStats {
            stake: info.stake,
            executions: info.executions,
            average_lateness: if info.executions == 0 {
                0
            } else {
                info.total_lateness / info.executions as u64
            },
            missed: info.missed,
            slashed: info.slashed,
            eligible: ensure_active_keeper(&config, &info).is_ok(),
            recent_lateness: recent.lateness / 8,
            recent_miss_bps: (recent.misses / 8) as u32,
        })
    }

    /// Keepers taking part in assigned windows, in the order they staked.
    pub fn active_keepers(env: Env) -> Vec<Address> {
        storage::active_keepers(&env)
    }

    /// A page of the assigned-window rotation, `start` entries in, at most
    /// `limit` returned. `limit` is capped at `MAX_GET_JOBS_LIMIT`.
    pub fn active_keepers_page(env: Env, start: u32, limit: u32) -> Vec<Address> {
        storage::active_keepers_page(&env, start, limit.min(MAX_GET_JOBS_LIMIT))
    }

    /// The keeper reserved for this job's next run, while assigned windows
    /// are on and that keeper is eligible. `None` means any keeper may run it.
    pub fn assigned_keeper(env: Env, job_id: u64) -> Option<Address> {
        let config = storage::load_config(&env);
        let (spec, state) = storage::get_job_parts(&env, job_id)?;
        assigned_keeper_for(&env, &config, job_id, &spec, &state)
    }

    pub fn is_target_halted(env: Env, target: Address) -> bool {
        storage::is_target_halted(&env, &target)
    }

    /// Owner proposed with `propose_job_owner` that hasn't accepted yet.
    pub fn pending_job_owner(env: Env, job_id: u64) -> Option<Address> {
        storage::get_pending_owner(&env, job_id)
    }

    /// The upgrade announced with `propose_upgrade`, if any.
    pub fn pending_upgrade(env: Env) -> Option<PendingUpgrade> {
        storage::get_pending_upgrade(&env)
    }

    /// Seconds a proposed upgrade waits before `apply_upgrade` accepts it:
    /// the delay set with `set_upgrade_delay`, and never less than
    /// `unbonding_period + unbonding_epoch`.
    pub fn upgrade_delay(env: Env) -> u64 {
        upgrade_delay_for(&env, &storage::load_config(&env))
    }

    /// Jobs with ids in `[start, start + limit)`, skipping cancelled ids.
    // `limit` is capped at `MAX_GET_JOBS_LIMIT`.
    pub fn get_jobs(env: Env, start: u64, limit: u32) -> Vec<Job> {
        let limit = limit.min(MAX_GET_JOBS_LIMIT);
        let end = start
            .saturating_add(limit as u64)
            .min(storage::next_job_id(&env));

        let mut jobs = Vec::new(&env);
        let mut id = start;
        while id < end {
            if let Some(job) = storage::get_job(&env, id) {
                jobs.push_back(job);
            }
            id += 1;
        }
        jobs
    }

    /// Ids of jobs currently owned by `owner`, in the order they were created
    /// or handed to `owner`.
    // Cancelled jobs are removed from this list.
    pub fn jobs_by_owner(env: Env, owner: Address) -> Vec<u64> {
        storage::owner_jobs(&env, &owner)
    }

    /// A page of the ids currently owned by `owner`, in creation or handover order.
    /// `start` is the index in that owner's list, and `limit` is capped at
    /// `MAX_GET_JOBS_LIMIT`.
    pub fn jobs_by_owner_page(env: Env, owner: Address, start: u32, limit: u32) -> Vec<u64> {
        let ids = storage::owner_jobs(&env, &owner);
        let start = start.min(ids.len());
        let end = start
            .saturating_add(limit.min(MAX_GET_JOBS_LIMIT))
            .min(ids.len());
        let mut page = Vec::new(&env);
        let mut index = start;
        while index < end {
            page.push_back(ids.get(index).unwrap());
            index += 1;
        }
        page
    }

    /// Number of job ids ever issued.
    // Ids run from `0` to `job_count - 1`; cancelled ids are not reused.
    pub fn job_count(env: Env) -> u64 {
        storage::next_job_id(&env)
    }

    /// Whether some eligible keeper could execute this job now (ignoring
    /// which keeper: allowlists and assigned windows aren't checked).
    pub fn is_due(env: Env, job_id: u64) -> bool {
        let config = storage::load_config(&env);
        if config.paused || config.executor.is_none() {
            return false;
        }
        job_is_due(&env, job_id, env.ledger().timestamp())
    }

    /// Ids of jobs in `[start, start + limit)` for which `is_due` is `true`.
    // `limit` is capped at `MAX_GET_JOBS_LIMIT`.
    pub fn due_jobs(env: Env, start: u64, limit: u32) -> Vec<u64> {
        let mut due = Vec::new(&env);
        let config = storage::load_config(&env);
        if config.paused || config.executor.is_none() {
            return due;
        }
        let limit = limit.min(MAX_GET_JOBS_LIMIT);
        let end = start
            .saturating_add(limit as u64)
            .min(storage::next_job_id(&env));
        let now = env.ledger().timestamp();

        let mut id = start;
        while id < end {
            if job_is_due(&env, id, now) {
                due.push_back(id);
            }
            id += 1;
        }
        due
    }

    /// The fee a run would pay if executed now, including any late-run ramp.
    pub fn current_fee(env: Env, job_id: u64) -> Option<i128> {
        let (spec, state) = storage::get_job_parts(&env, job_id)?;
        Some(ramped_fee(&spec, &state, env.ledger().timestamp()))
    }
}

// ----------------------------------------------------------------------
// Job creation and validation
// ----------------------------------------------------------------------

/// Checks a new job's parameters and deposit against the registry's limits.
fn validate_job(
    env: &Env,
    config: &Config,
    params: &JobParams,
    deposit: i128,
) -> Result<(), Error> {
    validate_schedule(
        config,
        params.interval,
        &params.schedule,
        params.args.len(),
        params.fee_per_run,
        params.max_fee_per_run,
        &params.keepers,
    )?;
    if deposit < params.fee_per_run {
        return Err(Error::InvalidAmount);
    }
    if is_forbidden_target(env, config, &params.target) {
        return Err(Error::ForbiddenTarget);
    }
    if let Some(leader) = params.after {
        storage::get_state(env, leader).ok_or(Error::JobNotFound)?;
    }
    Ok(())
}

/// The leader's current run count, for a job that follows `after`. A job
/// can't follow itself.
fn leader_runs(env: &Env, job_id: u64, after: Option<u64>) -> Result<u32, Error> {
    match after {
        None => Ok(0),
        Some(leader) if leader == job_id => Err(Error::AwaitingDependency),
        Some(leader) => Ok(storage::get_state(env, leader)
            .ok_or(Error::JobNotFound)?
            .runs),
    }
}

/// For jobs that follow another job: whether the leader has run again since
/// this job last ran. Returns the leader's run count to record on success.
fn dependency_met(env: &Env, spec: &JobSpec, state: &JobState) -> Result<u32, Error> {
    match spec.after {
        None => Ok(state.leader_runs),
        Some(leader) => match storage::get_state(env, leader) {
            Some(l) if l.runs > state.leader_runs => Ok(l.runs),
            _ => Err(Error::AwaitingDependency),
        },
    }
}

/// Checks the settings shared by `create_job` and `update_job` and returns
/// the effective interval (a calendar's period for calendar schedules).
fn validate_schedule(
    config: &Config,
    interval: u64,
    schedule: &Schedule,
    args_len: u32,
    fee_per_run: i128,
    max_fee_per_run: i128,
    keepers: &Option<Vec<Address>>,
) -> Result<u64, Error> {
    let interval = match schedule::calendar_period(schedule) {
        Some(period) => {
            if interval != 0 || !schedule::schedule_is_valid(schedule) {
                return Err(Error::InvalidCalendar);
            }
            period
        }
        None => {
            if interval == 0 {
                return Err(Error::InvalidInterval);
            }
            interval
        }
    };
    if config.min_interval != 0 && interval < config.min_interval {
        return Err(Error::IntervalTooShort);
    }
    if config.max_args != 0 && args_len > config.max_args {
        return Err(Error::TooManyArgs);
    }
    if fee_per_run <= 0 {
        return Err(Error::InvalidFee);
    }
    if max_fee_per_run != 0 && max_fee_per_run < fee_per_run {
        return Err(Error::InvalidSetting);
    }
    if let Some(list) = keepers {
        if list.len() > MAX_JOB_KEEPERS {
            return Err(Error::TooManyKeepers);
        }
    }
    Ok(interval)
}

/// Stores a validated job whose deposit has already been transferred in.
fn insert_job(env: &Env, owner: &Address, params: JobParams, deposit: i128) -> u64 {
    let id = storage::take_next_job_id(env);
    let earliest = params.start_at.max(env.ledger().timestamp());
    let interval = schedule::calendar_period(&params.schedule).unwrap_or(params.interval);
    let next_run = first_calendar_run(&params.schedule, earliest);
    let spec = JobSpec {
        owner: owner.clone(),
        target: params.target,
        function: params.function,
        args: params.args,
        interval,
        schedule: params.schedule,
        fee_per_run: params.fee_per_run,
        max_fee_per_run: params.max_fee_per_run,
        max_runs: params.max_runs,
        end_at: params.end_at,
        resolver: params.resolver,
        keepers: params.keepers,
        after: params.after,
    };
    let leader_runs = spec
        .after
        .and_then(|leader| storage::get_state(env, leader))
        .map_or(0, |l| l.runs);
    storage::set_spec(env, id, &spec);
    storage::set_state(
        env,
        id,
        &JobState {
            next_run,
            balance: deposit,
            runs: 0,
            failures: 0,
            active: true,
            leader_runs,
        },
    );
    storage::add_owner_job(env, owner, id);

    events::JobCreated {
        job_id: id,
        owner: owner.clone(),
        target: spec.target,
        interval,
        fee_per_run: spec.fee_per_run,
        deposit,
    }
    .publish(env);
    id
}

/// Jobs may not target SoroCron's own contracts or the tokens it custodies.
/// The executor split already stops targets from using the registry's
/// authority; this is defence in depth.
fn is_forbidden_target(env: &Env, config: &Config, target: &Address) -> bool {
    *target == env.current_contract_address()
        || config.executor.as_ref() == Some(target)
        || *target == config.fee_token
        || *target == config.stake_token
}

// ----------------------------------------------------------------------
// Execution
// ----------------------------------------------------------------------

/// What a keeper earned over one `execute` or `execute_batch` call.
#[derive(Default)]
struct Payout {
    /// Fee-token amount for the keeper.
    keeper_fees: i128,
    /// Fee-token amount for the treasury.
    protocol_fees: i128,
}

/// The executing keeper's stored record and recent stats, loaded once per
/// transaction and saved once at the end however many jobs it runs.
struct KeeperRecord {
    info: Keeper,
    recent: KeeperRecent,
}

impl KeeperRecord {
    fn load(env: &Env, keeper: &Address, info: Keeper) -> Self {
        KeeperRecord {
            info,
            recent: storage::get_keeper_recent(env, keeper),
        }
    }

    fn save(&self, env: &Env, keeper: &Address) {
        storage::set_keeper(env, keeper, &self.info);
        storage::set_keeper_recent(env, keeper, &self.recent);
    }
}

/// Checks the registry state and keeper shared by `execute` and
/// `execute_batch`, returning the executor and the keeper's record.
fn authorize_keeper(
    env: &Env,
    config: &Config,
    keeper: &Address,
) -> Result<(Address, Keeper), Error> {
    ensure_not_paused(config)?;
    let executor = config.executor.clone().ok_or(Error::ExecutorNotSet)?;
    keeper.require_auth();
    let info = storage::get_keeper(env, keeper).ok_or(Error::KeeperNotFound)?;
    ensure_active_keeper(config, &info)?;
    Ok((executor, info))
}

/// Tops a job up from its owner's allowance when a run left it short. Only
/// for a job that can run again, and a failed pull never fails the run.
fn auto_fund(env: &Env, config: &Config, job_id: u64, spec: &JobSpec, state: &mut JobState) {
    if !state.active || (spec.max_runs != 0 && state.runs >= spec.max_runs) {
        return;
    }
    let Some(AutoFunding { amount, below_runs }) = storage::get_auto_funding(env, job_id) else {
        return;
    };
    if state.balance >= spec.fee_per_run.saturating_mul(i128::from(below_runs)) {
        return;
    }
    let me = env.current_contract_address();
    let pulled = token::Client::new(env, &config.fee_token).try_transfer_from(
        &me,
        &spec.owner,
        &me,
        &amount,
    );
    let owner = spec.owner.clone();
    if matches!(pulled, Ok(Ok(()))) {
        state.balance += amount;
        events::JobAutoFunded {
            job_id,
            owner,
            amount,
            balance: state.balance,
        }
        .publish(env);
    } else {
        events::JobAutoFundFailed {
            job_id,
            owner,
            amount,
            balance: state.balance,
        }
        .publish(env);
    }
}

/// Runs one job if this keeper may run it now, records the outcome and adds
/// the earnings to `payout`. Nothing is written when it returns an error.
fn run_job(
    env: &Env,
    config: &Config,
    executor: &Address,
    keeper: &Address,
    record: &mut KeeperRecord,
    job_id: u64,
    payout: &mut Payout,
) -> Result<(), Error> {
    let (spec, mut state) = storage::get_job_parts(env, job_id).ok_or(Error::JobNotFound)?;
    let now = env.ledger().timestamp();
    ensure_due(&spec, &state, now)?;
    // Also checked at creation, but a job made before `set_executor` could
    // aim at the executor's address.
    if is_forbidden_target(env, config, &spec.target) {
        return Err(Error::ForbiddenTarget);
    }
    if storage::is_target_halted(env, &spec.target) {
        return Err(Error::TargetHalted);
    }
    if let Some(allowed) = &spec.keepers {
        if !allowed.contains(keeper) {
            return Err(Error::KeeperNotAllowed);
        }
    }
    let assigned = assigned_keeper_for(env, config, job_id, &spec, &state).filter(|a| a != keeper);
    if assigned.is_some() && now < state.next_run.saturating_add(config.grace_period) {
        return Err(Error::NotAssignedKeeper);
    }
    let leader_runs = dependency_met(env, &spec, &state)?;
    if !resolver_allows(env, job_id, &spec) {
        return Err(Error::ResolverRejected);
    }

    // Budget and footprint errors are not recoverable by try_execute, so a
    // keeper can't fake a failure by starving the call of resources.
    let outcome =
        ExecutorClient::new(env, executor).try_execute(&spec.target, &spec.function, &spec.args);
    let (success, result_hash) = match outcome {
        Ok(Ok(value)) => (true, env.crypto().sha256(&value.to_xdr(env)).to_bytes()),
        Ok(Err(_)) => (true, env.crypto().sha256(&Bytes::new(env)).to_bytes()),
        Err(Ok(err)) => (false, env.crypto().sha256(&err.to_xdr(env)).to_bytes()),
        Err(Err(_)) => (false, env.crypto().sha256(&Bytes::new(env)).to_bytes()),
    };

    let fee = ramped_fee(&spec, &state, now);
    let (keeper_fee, protocol_fee) = split_fee(fee, config.protocol_fee_bps);
    let due_at = state.next_run;
    let lateness = now.saturating_sub(due_at);

    state.runs = state.runs.saturating_add(1);
    state.leader_runs = leader_runs;
    state.balance -= fee;
    state.next_run = match &spec.schedule {
        Schedule::Monthly(day, hour, minute) => {
            schedule::next_monthly_run_after(*day, *hour, *minute, state.next_run, now)
        }
        _ => next_run_after(state.next_run, spec.interval, now),
    };

    if success {
        state.failures = 0;
    } else {
        state.failures = state.failures.saturating_add(1);
        if config.max_failures != 0 && state.failures >= config.max_failures {
            state.active = false;
            events::JobDeactivated {
                job_id,
                failures: state.failures,
            }
            .publish(env);
        }
    }
    auto_fund(env, config, job_id, &spec, &mut state);
    storage::set_state(env, job_id, &state);

    if state.balance < spec.fee_per_run {
        events::JobExhausted {
            job_id,
            balance: state.balance,
        }
        .publish(env);
    }

    record.info.executions = record.info.executions.saturating_add(1);
    record.info.total_lateness = record.info.total_lateness.saturating_add(lateness);
    record.recent.lateness = smooth(record.recent.lateness, lateness);
    record.recent.misses = smooth(record.recent.misses, 0);
    if let Some(missed) = assigned {
        if had_whole_window(env, config, job_id, &spec, due_at, now) {
            record_miss(env, &missed, keeper, job_id);
        }
    }
    payout.keeper_fees += keeper_fee;
    payout.protocol_fees += protocol_fee;

    events::JobExecuted {
        job_id,
        keeper: keeper.clone(),
        success,
        fee,
        protocol_fee,
        run: state.runs,
        next_run: state.next_run,
        lateness,
        failures: state.failures,
        result_hash,
    }
    .publish(env);
    Ok(())
}

/// Whether the assigned keeper had its whole window for this run, so a miss
/// really is its own. A resolver or a dependency can block a run without a
/// trace, so those jobs never record misses. Otherwise the window counts
/// from the latest of the run's due time, the last change that could have
/// stopped the run (the owner pausing, funding, withdrawing or updating the
/// job, the admin pausing the registry or halting the target), and the last
/// change in who is assigned (a keeper joining or leaving the rotation or
/// becoming eligible, the admin changing windows or the minimum stake).
fn had_whole_window(
    env: &Env,
    config: &Config,
    job_id: u64,
    spec: &JobSpec,
    due_at: u64,
    now: u64,
) -> bool {
    if spec.resolver.is_some() || spec.after.is_some() {
        return false;
    }
    let opened = due_at
        .max(storage::job_touched(env, job_id))
        .max(storage::windows_reset(env))
        .max(storage::target_resumed(env, &spec.target));
    now >= opened.saturating_add(config.grace_period)
}

/// Records that `missed` let its whole window pass and `ran_by` ran the job.
/// A miss only affects the keeper's stats; it never moves stake.
fn record_miss(env: &Env, missed: &Address, ran_by: &Address, job_id: u64) {
    let Some(mut info) = storage::get_keeper(env, missed) else {
        return;
    };
    info.missed = info.missed.saturating_add(1);
    storage::set_keeper(env, missed, &info);
    let mut recent = storage::get_keeper_recent(env, missed);
    recent.misses = smooth(recent.misses, MAX_BPS_SCALE);
    storage::set_keeper_recent(env, missed, &recent);
    events::KeeperMissedWindow {
        keeper: missed.clone(),
        job_id,
        ran_by: ran_by.clone(),
    }
    .publish(env);
}

/// Notes that something that can stop a job's run just changed, so its
/// assigned keeper's window restarts (see `had_whole_window`).
fn touch(env: &Env, config: &Config, job_id: u64) {
    if config.grace_period > 0 {
        storage::touch_job(env, job_id, env.ledger().timestamp());
    }
}

/// Pays out a keeper's earnings and the treasury's share.
fn settle(env: &Env, config: &Config, keeper: &Address, payout: &Payout) {
    let registry = env.current_contract_address();
    if payout.keeper_fees > 0 {
        token::TokenClient::new(env, &config.fee_token).transfer(
            &registry,
            keeper,
            &payout.keeper_fees,
        );
    }
    if payout.protocol_fees > 0 {
        if let Some(treasury) = &config.treasury {
            token::TokenClient::new(env, &config.fee_token).transfer(
                &registry,
                treasury,
                &payout.protocol_fees,
            );
        }
    }
}

/// The keeper reserved for the job's next run: chosen deterministically from
/// the job's allowlist (or the window rotation) by `sha256(job_id, runs)`.
/// `None` when windows are off or the chosen keeper can't execute, in which
/// case the run is open to everyone and no miss is recorded.
fn assigned_keeper_for(
    env: &Env,
    config: &Config,
    job_id: u64,
    spec: &JobSpec,
    state: &JobState,
) -> Option<Address> {
    if config.grace_period == 0 {
        return None;
    }
    let candidates: Option<Vec<Address>> = spec.keepers.clone();
    let count = match &candidates {
        Some(list) => list.len(),
        None => storage::active_keeper_count(env),
    };
    if count == 0 {
        return None;
    }
    let mut seed = [0u8; 12];
    seed[..8].copy_from_slice(&job_id.to_be_bytes());
    seed[8..].copy_from_slice(&state.runs.to_be_bytes());
    let digest = env
        .crypto()
        .sha256(&Bytes::from_array(env, &seed))
        .to_array();
    let mut head = [0u8; 8];
    head.copy_from_slice(&digest[..8]);
    let index = (u64::from_be_bytes(head) % count as u64) as u32;

    let chosen = match &candidates {
        Some(list) => list.get(index)?,
        None => storage::active_keeper_at(env, index)?,
    };
    let info = storage::get_keeper(env, &chosen)?;
    ensure_active_keeper(config, &info).ok()?;
    Some(chosen)
}

fn release_stake(env: &Env, config: &Config, keeper: &Address) -> Result<i128, Error> {
    let info = storage::get_keeper(env, keeper).ok_or(Error::KeeperNotFound)?;
    let withdrawable_at = info.unbonding_at.ok_or(Error::UnbondingNotStarted)?;
    if env.ledger().timestamp() < withdrawable_at {
        return Err(Error::UnbondingNotFinished);
    }

    storage::remove_keeper(env, keeper);
    if info.stake > 0 {
        token::TokenClient::new(env, &config.stake_token).transfer(
            &env.current_contract_address(),
            keeper,
            &info.stake,
        );
    }
    events::KeeperWithdrawn {
        keeper: keeper.clone(),
        amount: info.stake,
    }
    .publish(env);
    Ok(info.stake)
}

/// The longest a keeper can need to unbond and withdraw, which is the
/// shortest an upgrade may wait.
fn min_upgrade_delay(config: &Config) -> u64 {
    config
        .unbonding_period
        .saturating_add(config.unbonding_epoch)
}

fn upgrade_delay_for(env: &Env, config: &Config) -> u64 {
    storage::get_upgrade_delay(env).max(min_upgrade_delay(config))
}

/// A longer epoch or delay set after an upgrade was announced pushes the
/// upgrade back, and shortening them again doesn't bring it forward.
/// Otherwise an admin could lengthen unbonding after the announcement, then
/// shorten it, and apply the upgrade before keepers who reacted could leave.
fn push_back_pending_upgrade(env: &Env, config: &Config) {
    if let Some(mut pending) = storage::get_pending_upgrade(env) {
        let at = pending
            .proposed_at
            .saturating_add(upgrade_delay_for(env, config));
        if at > pending.available_at {
            pending.available_at = at;
            storage::set_pending_upgrade(env, &pending);
        }
    }
}

fn ensure_not_paused(config: &Config) -> Result<(), Error> {
    if config.paused {
        Err(Error::Paused)
    } else {
        Ok(())
    }
}

fn ensure_active_keeper(config: &Config, keeper: &Keeper) -> Result<(), Error> {
    if keeper.unbonding_at.is_some() {
        return Err(Error::KeeperUnbonding);
    }
    if keeper.stake < config.min_stake {
        return Err(Error::InsufficientStake);
    }
    Ok(())
}

/// Whether the job's own settings allow a run at `now`, in this order:
/// paused, max runs, expiry, funding, schedule.
pub(crate) fn ensure_due(spec: &JobSpec, state: &JobState, now: u64) -> Result<(), Error> {
    if !state.active {
        return Err(Error::JobPaused);
    }
    if spec.max_runs != 0 && state.runs >= spec.max_runs {
        return Err(Error::MaxRunsReached);
    }
    if spec.end_at != 0 && now >= spec.end_at {
        return Err(Error::JobExpired);
    }
    if state.balance < spec.fee_per_run {
        return Err(Error::InsufficientJobBalance);
    }
    if now < state.next_run {
        return Err(Error::JobNotDue);
    }
    Ok(())
}

/// A job without a resolver always passes. A resolver that panics or returns
/// anything other than `true` blocks execution.
fn resolver_allows(env: &Env, job_id: u64, spec: &JobSpec) -> bool {
    match &spec.resolver {
        None => true,
        Some(resolver) => {
            let res = env.try_invoke_contract::<bool, soroban_sdk::Error>(
                resolver,
                &Symbol::new(env, RESOLVER_FN),
                vec![env, job_id.into_val(env)],
            );
            matches!(res, Ok(Ok(true)))
        }
    }
}

/// Checks whether a single job is due at `now`, assuming the registry is
/// unpaused and has an executor configured.
fn job_is_due(env: &Env, job_id: u64, now: u64) -> bool {
    match storage::get_job_parts(env, job_id) {
        Some((spec, state)) => {
            ensure_due(&spec, &state, now).is_ok()
                && !storage::is_target_halted(env, &spec.target)
                && dependency_met(env, &spec, &state).is_ok()
                && resolver_allows(env, job_id, &spec)
        }
        None => false,
    }
}
