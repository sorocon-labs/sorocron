//! The tick finds due jobs with `due_jobs` pages (#382), run end to end
//! against a JSON-RPC stub: how many simulations a tick costs, and that the
//! due count matches the old one-`is_due`-per-job scan.

mod common;

use common::{run_keeper, simulated, Request, Rpc};
use serde_json::json;
use stellar_xdr::{ScMap, ScMapEntry, ScSymbol, ScVal};

const JOBS: u64 = 120;
const PAGE: u32 = 50;

/// Every 7th job is due: 0, 7, 14, ... 119, so 18 of the 120.
fn is_due(id: u64) -> bool {
    id.is_multiple_of(7)
}

fn limits(page: u32) -> ScVal {
    ScVal::Map(Some(ScMap(
        vec![
            ScMapEntry {
                key: ScVal::Symbol(ScSymbol("max_batch".try_into().unwrap())),
                val: ScVal::U32(64),
            },
            ScMapEntry {
                key: ScVal::Symbol(ScSymbol("max_get_jobs_limit".try_into().unwrap())),
                val: ScVal::U32(page),
            },
        ]
        .try_into()
        .unwrap(),
    )))
}

fn args(request: &Request) -> Vec<ScVal> {
    request.call().map(|c| c.args.to_vec()).unwrap_or_default()
}

/// A registry with `JOBS` jobs. `due_jobs` behaves like the contract: it
/// checks `[start, start + min(limit, PAGE))`, capped at the job count.
/// Without `with_limits`, `limits` and `due_jobs` fail like an older
/// registry that doesn't have them.
fn registry(with_limits: bool) -> Rpc {
    Rpc::start(move |request| match request.method.as_str() {
        "simulateTransaction" => match request.function().as_deref() {
            Some("config") => Ok(simulated(&ScVal::Void)),
            Some("job_count") => Ok(simulated(&ScVal::U64(JOBS))),
            Some("limits") if with_limits => Ok(simulated(&limits(PAGE))),
            Some("due_jobs") if with_limits => {
                let (start, limit) = match args(request).as_slice() {
                    [ScVal::U64(start), ScVal::U32(limit)] => (*start, *limit),
                    other => return Err(format!("due_jobs args {other:?}")),
                };
                let end = (start + u64::from(limit.min(PAGE))).min(JOBS);
                let ids: Vec<ScVal> = (start..end)
                    .filter(|id| is_due(*id))
                    .map(ScVal::U64)
                    .collect();
                Ok(simulated(&ScVal::Vec(Some(ids.try_into().unwrap()))))
            }
            Some("is_due") => match args(request).as_slice() {
                [ScVal::U64(id)] => Ok(simulated(&ScVal::Bool(is_due(*id)))),
                other => Err(format!("is_due args {other:?}")),
            },
            // Nothing would run, so a dry run sends nothing.
            Some("execute_batch") => {
                let n = match args(request).first() {
                    Some(ScVal::Vec(Some(ids))) => ids.len(),
                    _ => 0,
                };
                let flags: Vec<ScVal> = (0..n).map(|_| ScVal::Bool(false)).collect();
                Ok(simulated(&ScVal::Vec(Some(flags.try_into().unwrap()))))
            }
            // What simulating a function the contract doesn't export returns.
            _ => Ok(json!({
                "error": "HostError: Error(WasmVm, MissingValue)",
                "latestLedger": 1
            })),
        },
        method => Err(format!("unexpected method {method}")),
    })
}

fn simulations_of(requests: &[Request], function: &str) -> usize {
    requests
        .iter()
        .filter(|r| r.method == "simulateTransaction" && r.function().as_deref() == Some(function))
        .count()
}

fn run(with_limits: bool) -> (String, Vec<Request>) {
    let rpc = registry(with_limits);
    let output = run_keeper(&rpc.url, &["--dry-run", "--once"], &[]);
    let requests = rpc.finish();
    let stdout = String::from_utf8_lossy(&output.stdout).into_owned();
    let stderr = String::from_utf8_lossy(&output.stderr).into_owned();
    assert_eq!(output.status.code(), Some(0), "{stdout}\n{stderr}");
    (stdout, requests)
}

#[test]
fn a_tick_over_120_jobs_makes_three_due_jobs_calls_and_no_is_due() {
    let (log, requests) = run(true);
    assert_eq!(simulations_of(&requests, "due_jobs"), 3, "{requests:?}");
    assert_eq!(simulations_of(&requests, "is_due"), 0);
    assert_eq!(simulations_of(&requests, "limits"), 1);
    // The pages are [0,50), [50,100), [100,120): each starts where the last
    // one ended, so no id is skipped or checked twice.
    let starts: Vec<u64> = requests
        .iter()
        .filter(|r| r.function().as_deref() == Some("due_jobs"))
        .map(|r| match args(r).first() {
            Some(ScVal::U64(start)) => *start,
            other => panic!("due_jobs start {other:?}"),
        })
        .collect();
    assert_eq!(starts, vec![0, 50, 100]);
    assert!(log.contains("] tick: 18 due, 0 executed"), "{log}");
}

#[test]
fn the_due_count_is_the_same_as_the_is_due_scan() {
    let (paged, _) = run(true);
    let (scanned, requests) = run(false);
    // An older registry without `limits` still gets one `is_due` per job.
    assert_eq!(simulations_of(&requests, "is_due"), JOBS as usize);
    assert_eq!(simulations_of(&requests, "due_jobs"), 0);
    for log in [&paged, &scanned] {
        assert!(log.contains("] tick: 18 due, 0 executed"), "{log}");
    }
}
