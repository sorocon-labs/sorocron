//! Archived-state restores (`MAX_RESTORE_FEE_STROOPS`) and stake top-ups
//! (`TOPUP_STAKE_TO_XLM`), run end to end against a JSON-RPC stub.

mod common;

use common::{applied, pending, run_keeper, simulated, Request, Rpc};
use ed25519_dalek::SigningKey;
use stellar_xdr::{
    AccountId, ContractDataDurability, ContractId, Hash, Int128Parts, LedgerFootprint, LedgerKey,
    LedgerKeyContractData, Limits, OperationBody, PublicKey, ScAddress, ScMap, ScMapEntry,
    ScSymbol, ScVal, SorobanResources, SorobanTransactionData, SorobanTransactionDataExt,
    TransactionExt, Uint256, VecM, WriteXdr,
};

const XLM: i128 = 10_000_000;
const KEY: [u8; 32] = [5u8; 32];

fn secret() -> String {
    stellar_strkey::ed25519::PrivateKey(KEY)
        .as_unredacted()
        .to_string()
        .as_str()
        .to_owned()
}

fn keeper_address() -> ScVal {
    let public = SigningKey::from_bytes(&KEY).verifying_key().to_bytes();
    ScVal::Address(ScAddress::Account(AccountId(
        PublicKey::PublicKeyTypeEd25519(Uint256(public)),
    )))
}

fn i128_val(n: i128) -> ScVal {
    ScVal::I128(Int128Parts {
        hi: (n >> 64) as i64,
        lo: n as u64,
    })
}

fn bools(flags: &[bool]) -> ScVal {
    ScVal::Vec(Some(
        flags
            .iter()
            .map(|f| ScVal::Bool(*f))
            .collect::<Vec<_>>()
            .try_into()
            .unwrap(),
    ))
}

/// The footprint of a job target whose instance was archived.
fn archived() -> SorobanTransactionData {
    SorobanTransactionData {
        ext: SorobanTransactionDataExt::V0,
        resources: SorobanResources {
            footprint: LedgerFootprint {
                read_only: VecM::default(),
                read_write: vec![LedgerKey::ContractData(LedgerKeyContractData {
                    contract: ScAddress::Contract(ContractId(Hash([4u8; 32]))),
                    key: ScVal::LedgerKeyContractInstance,
                    durability: ContractDataDurability::Persistent,
                })]
                .try_into()
                .unwrap(),
            },
            instructions: 0,
            disk_read_bytes: 0,
            write_bytes: 120,
        },
        resource_fee: 5_000,
    }
}

/// One due job (id 0) whose target is archived until a restore is sent:
/// `execute_batch` asks for a 5000-stroop restore, then, once restored,
/// says nothing would run (the job's resolver declines).
fn archived_job_rpc() -> Rpc {
    let mut restored = false;
    Rpc::start(move |request| match request.method.as_str() {
        "simulateTransaction" => match request.function().as_deref() {
            Some("config") => Ok(simulated(&ScVal::Void)),
            Some("job_count") => Ok(simulated(&ScVal::U64(1))),
            Some("limits") => Ok(simulated(&ScVal::Map(Some(ScMap(
                vec![ScMapEntry {
                    key: ScVal::Symbol(ScSymbol("max_get_jobs_limit".try_into().unwrap())),
                    val: ScVal::U32(50),
                }]
                .try_into()
                .unwrap(),
            ))))),
            Some("due_jobs") => Ok(simulated(&ScVal::Vec(Some(
                vec![ScVal::U64(0)].try_into().unwrap(),
            )))),
            Some("execute_batch") if !restored => {
                let mut result = simulated(&bools(&[true]));
                result["restorePreamble"] = serde_json::json!({
                    "transactionData": archived().to_xdr_base64(Limits::none()).unwrap(),
                    "minResourceFee": "5000",
                });
                Ok(result)
            }
            Some("execute_batch") => Ok(simulated(&bools(&[false]))),
            other => Err(format!("unexpected simulation {other:?}")),
        },
        "sendTransaction" => {
            restored = true;
            Ok(pending())
        }
        "getTransaction" => Ok(applied()),
        // getLedgerEntries: no account, so sequence 0, fine for the stub.
        method => Err(format!("unexpected method {method}")),
    })
}

fn sent(requests: &[Request]) -> Vec<&Request> {
    requests
        .iter()
        .filter(|r| r.method == "sendTransaction")
        .collect()
}

fn simulations_of<'a>(requests: &'a [Request], function: &str) -> Vec<&'a Request> {
    requests
        .iter()
        .filter(|r| r.method == "simulateTransaction" && r.function().as_deref() == Some(function))
        .collect()
}

fn stdout(output: &std::process::Output) -> String {
    String::from_utf8_lossy(&output.stdout).into_owned()
}

#[test]
fn restores_archived_state_then_runs_the_batch_again() {
    let rpc = archived_job_rpc();
    let output = run_keeper(
        &rpc.url,
        &["--once"],
        &[
            ("STELLAR_SECRET_KEY", &secret()),
            ("MAX_RESTORE_FEE_STROOPS", "10000"),
        ],
    );
    let requests = rpc.finish();
    let log = stdout(&output);
    assert_eq!(output.status.code(), Some(0), "{log}");
    assert!(
        log.contains("] jobs 0: restored archived state for ~5000 stroops "),
        "{log}"
    );
    // Simulated again after the restore; this time the resolver declines.
    assert!(
        log.contains("] jobs 0: skipped (nothing would run)"),
        "{log}"
    );
    assert_eq!(simulations_of(&requests, "execute_batch").len(), 2);

    // The one transaction sent is the restore the simulation asked for.
    let sent = sent(&requests);
    assert_eq!(sent.len(), 1, "{requests:?}");
    let restore = sent[0].transaction().unwrap();
    assert!(matches!(
        restore.operations[0].body,
        OperationBody::RestoreFootprint(_)
    ));
    assert_eq!(restore.ext, TransactionExt::V1(archived()));
    assert_eq!(restore.fee, 100 + 5_000, "inclusion fee plus resource fee");
}

#[test]
fn sets_aside_a_job_whose_restore_it_may_not_pay_for() {
    for (max, reason) in [
        (
            None,
            "set aside (archived state needs a restore (~5000 stroops); set MAX_RESTORE_FEE_STROOPS to allow it)",
        ),
        (
            Some("1000"),
            "set aside (archived state needs a restore (~5000 stroops), above MAX_RESTORE_FEE_STROOPS (1000))",
        ),
    ] {
        let rpc = archived_job_rpc();
        let secret = secret();
        let mut env = vec![("STELLAR_SECRET_KEY", secret.as_str())];
        if let Some(max) = max {
            env.push(("MAX_RESTORE_FEE_STROOPS", max));
        }
        let output = run_keeper(&rpc.url, &["--once"], &env);
        let requests = rpc.finish();
        let log = stdout(&output);
        assert_eq!(output.status.code(), Some(0), "{log}");
        assert!(log.contains(&format!("WARN job 0: {reason}")), "{log}");
        assert!(sent(&requests).is_empty(), "{requests:?}");
    }
}

#[test]
fn a_dry_run_never_restores() {
    let rpc = archived_job_rpc();
    let output = run_keeper(
        &rpc.url,
        &["--dry-run", "--once"],
        &[("MAX_RESTORE_FEE_STROOPS", "10000")],
    );
    let requests = rpc.finish();
    let log = stdout(&output);
    assert_eq!(output.status.code(), Some(0), "{log}");
    assert!(
        log.contains("] jobs 0: skipped (would restore archived state first (~5000 stroops))"),
        "{log}"
    );
    assert!(sent(&requests).is_empty(), "{requests:?}");
}

/// A registry where the keeper holds `stake` stroops and has no jobs, and
/// where staking returns the new total.
fn staked_keeper_rpc(stake: i128) -> Rpc {
    Rpc::start(move |request| match request.method.as_str() {
        "simulateTransaction" => match request.function().as_deref() {
            Some("config") => Ok(simulated(&ScVal::Void)),
            Some("job_count") => Ok(simulated(&ScVal::U64(0))),
            Some("get_keeper") => {
                let entry = |key: &str, val: ScVal| ScMapEntry {
                    key: ScVal::Symbol(ScSymbol(key.try_into().unwrap())),
                    val,
                };
                Ok(simulated(&ScVal::Map(Some(ScMap(
                    vec![
                        entry("executions", ScVal::U32(0)),
                        entry("stake", i128_val(stake)),
                        entry("unbonding_at", ScVal::Void),
                    ]
                    .try_into()
                    .unwrap(),
                )))))
            }
            Some("stake") => {
                let call = request.call().unwrap();
                let ScVal::I128(parts) = &call.args[1] else {
                    return Err("stake amount is not an i128".into());
                };
                let amount = ((parts.hi as i128) << 64) | parts.lo as i128;
                Ok(simulated(&i128_val(stake + amount)))
            }
            other => Err(format!("unexpected simulation {other:?}")),
        },
        "sendTransaction" => Ok(pending()),
        "getTransaction" => Ok(applied()),
        method => Err(format!("unexpected method {method}")),
    })
}

#[test]
fn tops_up_stake_below_the_target() {
    let rpc = staked_keeper_rpc(40 * XLM);
    let output = run_keeper(
        &rpc.url,
        &["--once"],
        &[
            ("STELLAR_SECRET_KEY", &secret()),
            ("TOPUP_STAKE_TO_XLM", "100"),
        ],
    );
    let requests = rpc.finish();
    let log = stdout(&output);
    assert_eq!(output.status.code(), Some(0), "{log}");
    assert!(
        log.contains("] topped up stake by 60 XLM to 100 XLM"),
        "{log}"
    );

    let get_keeper = simulations_of(&requests, "get_keeper");
    assert_eq!(
        get_keeper[0].call().unwrap().args.to_vec(),
        vec![keeper_address()]
    );
    let sent = sent(&requests);
    assert_eq!(sent.len(), 1, "{requests:?}");
    let stake = sent[0].call().unwrap();
    assert_eq!(stake.function_name.0.to_utf8_string_lossy(), "stake");
    assert_eq!(
        stake.args.to_vec(),
        vec![keeper_address(), i128_val(60 * XLM)]
    );
}

#[test]
fn leaves_stake_alone_at_or_above_the_target_and_in_a_dry_run() {
    let secret = secret();
    for stake in [100 * XLM, 250 * XLM] {
        let rpc = staked_keeper_rpc(stake);
        let output = run_keeper(
            &rpc.url,
            &["--once"],
            &[
                ("STELLAR_SECRET_KEY", &secret),
                ("TOPUP_STAKE_TO_XLM", "100"),
            ],
        );
        let requests = rpc.finish();
        assert_eq!(output.status.code(), Some(0), "{}", stdout(&output));
        // Top-up and the stake gauges each read `get_keeper`.
        assert_eq!(simulations_of(&requests, "get_keeper").len(), 2);
        assert!(simulations_of(&requests, "stake").is_empty());
        assert!(sent(&requests).is_empty(), "{requests:?}");
    }

    // A dry run doesn't top up, but still reads the keeper for the gauges.
    let rpc = staked_keeper_rpc(0);
    let output = run_keeper(
        &rpc.url,
        &["--dry-run", "--once"],
        &[("TOPUP_STAKE_TO_XLM", "100")],
    );
    let requests = rpc.finish();
    assert_eq!(output.status.code(), Some(0), "{}", stdout(&output));
    assert_eq!(simulations_of(&requests, "get_keeper").len(), 1);
    assert!(simulations_of(&requests, "stake").is_empty());
    assert!(sent(&requests).is_empty(), "{requests:?}");
}
