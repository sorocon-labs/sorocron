//! A running keeper indexes the registry's jobs from its events (#137):
//! what a tick costs with 1,000 jobs, that events reach the index, and what
//! happens when the server can't serve them.

mod common;

use common::{simulated, Request, Rpc, Running};
use serde_json::{json, Value};
use stellar_xdr::{Int128Parts, Limits, ScMap, ScMapEntry, ScSymbol, ScVal, WriteXdr};

const JOBS: u64 = 1_000;
const PAGE: u32 = 50;
const NOW: u64 = 1_800_000_000;
/// The ledger the stub is at when the keeper starts; each `getEvents` call
/// after the first closes one more.
const LEDGER: u32 = 5_000;

fn map(entries: Vec<(&str, ScVal)>) -> ScVal {
    let entries: Vec<ScMapEntry> = entries
        .into_iter()
        .map(|(key, val)| ScMapEntry {
            key: ScVal::Symbol(ScSymbol(key.try_into().unwrap())),
            val,
        })
        .collect();
    ScVal::Map(Some(ScMap(entries.try_into().unwrap())))
}

fn i128_val(n: u64) -> ScVal {
    ScVal::I128(Int128Parts { hi: 0, lo: n })
}

fn vec_val(items: Vec<ScVal>) -> ScVal {
    ScVal::Vec(Some(items.try_into().unwrap()))
}

/// Jobs 100, 300, 500, 700 and 900 are due; the rest in an hour.
fn is_due(id: u64) -> bool {
    id % 200 == 100
}

fn job(id: u64, due: bool) -> ScVal {
    map(vec![
        ("active", ScVal::Bool(true)),
        ("balance", i128_val(1_000)),
        ("end_at", ScVal::U64(0)),
        ("fee_per_run", i128_val(10)),
        ("id", ScVal::U64(id)),
        ("max_runs", ScVal::U32(0)),
        ("next_run", ScVal::U64(if due { NOW } else { NOW + 3_600 })),
        ("runs", ScVal::U32(0)),
    ])
}

fn event(ledger: u32, name: &str, job_id: u64, data: Vec<(&str, ScVal)>) -> Value {
    let xdr = |v: ScVal| v.to_xdr_base64(Limits::none()).unwrap();
    json!({
        "type": "contract",
        "ledger": ledger,
        "ledgerClosedAt": "2027-01-15T08:00:00Z",
        "contractId": common::REGISTRY,
        "id": format!("{ledger}-{job_id}"),
        "topic": [xdr(ScVal::Symbol(ScSymbol(name.try_into().unwrap()))), xdr(ScVal::U64(job_id))],
        "value": xdr(map(data)),
    })
}

fn events(ledger: u32, events: Vec<Value>) -> Value {
    json!({
        "events": events,
        "latestLedger": ledger,
        "latestLedgerCloseTime": NOW.to_string(),
        "oldestLedger": 1,
        "oldestLedgerCloseTime": "1",
        "cursor": format!("cursor-{ledger}"),
    })
}

fn args(request: &Request) -> Vec<ScVal> {
    request.call().map(|c| c.args.to_vec()).unwrap_or_default()
}

fn batch(request: &Request) -> Vec<u64> {
    match args(request).get(1) {
        Some(ScVal::Vec(Some(ids))) => ids
            .iter()
            .map(|id| match id {
                ScVal::U64(id) => *id,
                other => panic!("job id {other:?}"),
            })
            .collect(),
        other => panic!("execute_batch ids {other:?}"),
    }
}

/// A registry with `JOBS` jobs, answering the `n`th `getEvents` call with
/// `on_events(n)`. Every job runs except 300, whose resolver says no.
fn registry(mut on_events: impl FnMut(usize) -> Result<Value, String> + Send + 'static) -> Rpc {
    let (mut calls, mut ledger) = (0, LEDGER);
    Rpc::start(move |request| {
        let simulated = |value: &ScVal, ledger: u32| {
            let mut result = simulated(value);
            result["latestLedger"] = json!(ledger);
            Ok(result)
        };
        match request.method.as_str() {
            "getLatestLedger" => {
                Ok(json!({ "id": "ab".repeat(32), "protocolVersion": 25, "sequence": ledger }))
            }
            "getEvents" => {
                calls += 1;
                let reply = on_events(calls);
                if let Ok(page) = &reply {
                    ledger = page["latestLedger"].as_u64().unwrap() as u32;
                }
                reply
            }
            "simulateTransaction" => {
                let args = args(request);
                match (request.function().as_deref(), args.as_slice()) {
                    (Some("job_count"), _) => simulated(&ScVal::U64(JOBS), ledger),
                    (Some("limits"), _) => {
                        simulated(&map(vec![("max_get_jobs_limit", ScVal::U32(PAGE))]), ledger)
                    }
                    (Some("get_jobs"), [ScVal::U64(start), ScVal::U32(limit)]) => {
                        let ids = *start..start + u64::from(*limit.min(&PAGE));
                        // A job created after the keeper started is due.
                        let jobs = ids.map(|id| job(id, is_due(id) || id >= JOBS)).collect();
                        simulated(&vec_val(jobs), ledger)
                    }
                    (Some("due_jobs"), [ScVal::U64(start), ScVal::U32(limit)]) => {
                        let ids = *start..start + u64::from(*limit);
                        let due = ids.filter(|id| is_due(*id)).map(ScVal::U64).collect();
                        simulated(&vec_val(due), ledger)
                    }
                    (Some("execute_batch"), _) => {
                        let flags = batch(request)
                            .into_iter()
                            .map(|id| ScVal::Bool(id != 300))
                            .collect();
                        simulated(&vec_val(flags), ledger)
                    }
                    (Some("current_fee"), _) => simulated(&i128_val(10), ledger),
                    _ => simulated(&ScVal::Void, ledger),
                }
            }
            method => Err(format!("unexpected method {method}")),
        }
    })
}

fn run(rpc: Rpc, ticks: usize) -> (String, Vec<Request>) {
    let log = Running::start(&rpc.url, &["--dry-run"], &[]).stop_after(ticks);
    (log, rpc.finish())
}

/// The requests made from each `getEvents` call up to the next one.
fn ticks(requests: &[Request]) -> Vec<&[Request]> {
    let starts: Vec<usize> = requests
        .iter()
        .enumerate()
        .filter(|(_, r)| r.method == "getEvents")
        .map(|(i, _)| i)
        .collect();
    starts
        .iter()
        .enumerate()
        .map(|(n, start)| {
            let end = starts.get(n + 1).copied().unwrap_or(requests.len());
            &requests[*start..end]
        })
        .collect()
}

fn calls_to<'a>(requests: &'a [Request], function: &str) -> Vec<&'a Request> {
    requests
        .iter()
        .filter(|r| r.function().as_deref() == Some(function))
        .collect()
}

#[test]
fn a_tick_with_5_of_1000_jobs_due_only_asks_about_those_5() {
    let (log, requests) = run(registry(|n| Ok(events(LEDGER + n as u32 - 1, vec![]))), 3);
    assert!(log.contains("indexed 1000 jobs"), "{log}");
    assert_eq!(
        log.matches("] tick: 5 due, 4 executed, 1 skipped").count(),
        3,
        "{log}"
    );
    // Every job is read once, by the first tick, and never scanned.
    assert_eq!(calls_to(&requests, "get_jobs").len(), 20);
    assert!(calls_to(&requests, "due_jobs").is_empty());
    let second = ticks(&requests)[1];
    let batches = calls_to(second, "execute_batch");
    assert_eq!(batch(batches[0]), vec![100, 300, 500, 700, 900]);
    // Job 300 can't run yet, so the transaction leaves it out.
    assert_eq!(batch(batches[1]), vec![100, 500, 700, 900]);
    assert_eq!(batches.len(), 2);
    let simulations = second
        .iter()
        .filter(|r| r.method == "simulateTransaction")
        .count();
    // Two batches, a fee per job that runs, and the keeper's own stake and
    // the registry settings, read before every tick.
    assert!(simulations <= 2 + 4 + 2, "{simulations} simulations");
}

#[test]
fn events_update_the_index() {
    let rpc = registry(|n| {
        let ledger = LEDGER + n as u32 - 1;
        Ok(events(
            ledger,
            match n {
                // Already part of the jobs read at this ledger.
                1 => vec![event(
                    ledger,
                    "job_active_set",
                    100,
                    vec![("active", ScVal::Bool(false))],
                )],
                2 => vec![
                    event(
                        ledger,
                        "job_executed",
                        100,
                        vec![
                            ("fee", i128_val(10)),
                            ("next_run", ScVal::U64(NOW + 60)),
                            ("run", ScVal::U32(1)),
                        ],
                    ),
                    event(ledger, "job_cancelled", 300, vec![("refund", i128_val(5))]),
                    event(
                        ledger,
                        "job_active_set",
                        500,
                        vec![("active", ScVal::Bool(false))],
                    ),
                    event(ledger, "job_created", JOBS, vec![]),
                ],
                _ => vec![],
            },
        ))
    });
    let (log, requests) = run(rpc, 3);
    assert_eq!(log.matches("] tick: 5 due").count(), 1, "{log}");
    assert_eq!(log.matches("] tick: 3 due, 3 executed").count(), 2, "{log}");
    let ticks = ticks(&requests);
    // Only the new job is read, and only by the tick that saw it.
    let read = calls_to(ticks[1], "get_jobs");
    assert_eq!(read.len(), 1);
    assert_eq!(args(read[0]), vec![ScVal::U64(JOBS), ScVal::U32(1)]);
    assert!(calls_to(ticks[2], "get_jobs").is_empty());
    assert_eq!(
        batch(calls_to(ticks[2], "execute_batch")[0]),
        vec![700, 900, JOBS]
    );
}

#[test]
fn a_cursor_outside_the_event_window_reads_every_job_again() {
    let (log, requests) = run(
        registry(|n| match n {
            2 => Err("cursor must be within the ledger range".into()),
            n => Ok(events(LEDGER + n as u32, vec![])),
        }),
        3,
    );
    assert!(log.contains("reading all jobs again"), "{log}");
    assert_eq!(log.matches("indexed 1000 jobs").count(), 2, "{log}");
    assert_eq!(calls_to(&requests, "get_jobs").len(), 40);
    assert_eq!(log.matches("] tick: 5 due").count(), 3, "{log}");
}

#[test]
fn without_events_the_keeper_asks_the_registry_what_is_due() {
    let (log, requests) = run(registry(|_| Err("method not found".into())), 3);
    assert!(log.contains("can't index jobs from events"), "{log}");
    assert_eq!(log.matches("] tick: 5 due").count(), 3, "{log}");
    // It doesn't try to build the index again on every tick.
    assert_eq!(ticks(&requests).len(), 1);
    assert_eq!(calls_to(&requests, "due_jobs").len(), 60);
}
