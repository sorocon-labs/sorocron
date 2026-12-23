//! Measures what each SoroCron call costs, using the built WASM so VM
//! instantiation and real storage sizes are included.
//!
//!   stellar contract build
//!   cargo run -p sorocron-bench --release                 # print table
//!   cargo run -p sorocron-bench --release -- --write      # refresh baseline
//!   cargo run -p sorocron-bench --release -- --check      # fail on >10% growth
//!
//! Prints a Markdown table (docs/costs.md is generated from it). Fees use the
//! mainnet fee schedule snapshot built into soroban-sdk; see its
//! `CostEstimate::fee` docs.

mod registry {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/sorocron_registry.wasm"
    );
}
mod executor {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/sorocron_executor.wasm"
    );
}
mod counter {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/sorocron_example_counter.wasm"
    );
}
mod payroll {
    soroban_sdk::contractimport!(
        file = "../../target/wasm32v1-none/release/sorocron_example_payroll.wasm"
    );
}

use serde::{Deserialize, Serialize};
use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token::StellarAssetClient,
    vec, Address, Env, IntoVal, Symbol, Val, Vec,
};

const START: u64 = 1_700_000_000;
const INTERVAL: u64 = 60;
const FEE: i128 = 1_000_000;

/// Baseline format version. Bump when the set of metrics or rows changes in a
/// way that makes an old baseline incomparable.
const BASELINE_VERSION: u32 = 1;

/// Maximum allowed growth for any metric before `--check` fails.
const MAX_GROWTH_PERCENT: f64 = 10.0;

/// Where `--write` saves and `--check` reads the checked-in numbers.
const BASELINE_PATH: &str = concat!(env!("CARGO_MANIFEST_DIR"), "/baseline.json");

#[derive(Serialize, Deserialize, Clone)]
struct Row {
    call: String,
    instructions: i64,
    mem: i64,
    read_entries: u32,
    write_entries: u32,
    write_bytes: u32,
    fee: i64,
}

#[derive(Serialize, Deserialize)]
struct Baseline {
    version: u32,
    // `soroban_sdk::Vec` is in scope for the contract calls below, so the
    // std vector must be named explicitly here and in `run`.
    rows: std::vec::Vec<Row>,
}

fn measure(env: &Env, call: &str, rows: &mut std::vec::Vec<Row>) {
    let r = env.cost_estimate().resources();
    let fee = env.cost_estimate().fee();
    rows.push(Row {
        call: call.into(),
        instructions: r.instructions,
        mem: r.mem_bytes,
        read_entries: r.memory_read_entries + r.disk_read_entries,
        write_entries: r.write_entries,
        write_bytes: r.write_bytes,
        fee: fee.total,
    });
}

fn params(env: &Env, target: &Address) -> registry::JobParams {
    let args: Vec<Val> = vec![env, 1u32.into_val(env)];
    registry::JobParams {
        target: target.clone(),
        function: Symbol::new(env, "increment"),
        args,
        interval: INTERVAL,
        schedule: registry::Schedule::Interval,
        start_at: 0,
        fee_per_run: FEE,
        max_fee_per_run: 0,
        max_runs: 0,
        end_at: 0,
        resolver: None,
        keepers: None,
        after: None,
    }
}

/// Runs the benchmark and returns the measured rows.
fn run() -> std::vec::Vec<Row> {
    let env = Env::default();
    env.mock_all_auths();
    env.ledger().set_timestamp(START);

    let admin = Address::generate(&env);
    let token = env
        .register_stellar_asset_contract_v2(admin.clone())
        .address();
    let sac = StellarAssetClient::new(&env, &token);
    let owner = Address::generate(&env);
    let keeper = Address::generate(&env);
    sac.mint(&owner, &1_000_000_000_000);
    sac.mint(&keeper, &1_000_000_000_000);

    let cron_id = env.register(
        registry::WASM,
        (
            admin.clone(),
            token.clone(),
            token.clone(),
            10_000_000_i128,
            3_600_u64,
        ),
    );
    let cron = registry::Client::new(&env, &cron_id);
    let executor_id = env.register(executor::WASM, (cron_id.clone(),));
    cron.set_executor(&executor_id);
    let target = env.register(counter::WASM, ());

    let mut rows = std::vec::Vec::new();

    cron.stake(&keeper, &10_000_000);
    measure(&env, "stake", &mut rows);

    let id = cron.create_job(&owner, &params(&env, &target), &(FEE * 100));
    measure(&env, "create_job", &mut rows);

    cron.fund_job(&owner, &id, &FEE);
    measure(&env, "fund_job", &mut rows);

    cron.is_due(&id);
    measure(&env, "is_due (simulation)", &mut rows);

    cron.execute(&keeper, &id);
    measure(&env, "execute (first run)", &mut rows);

    env.ledger().set_timestamp(START + INTERVAL);
    cron.execute(&keeper, &id);
    measure(&env, "execute (steady state)", &mut rows);

    // Reputation is kept as moving averages, so a run costs the same however
    // long the keeper has been running.
    cron.fund_job(&owner, &id, &(FEE * 200));
    for run in 2..102 {
        env.ledger().set_timestamp(START + run * INTERVAL);
        cron.execute(&keeper, &id);
    }
    env.ledger().set_timestamp(START + 102 * INTERVAL);
    cron.execute(&keeper, &id);
    measure(&env, "execute (after 100 runs)", &mut rows);

    // A job carrying 1 KB of arguments: since v4 a run rewrites only the
    // small state entry, so this costs about the same to execute.
    let mut big = params(&env, &target);
    for _ in 0..4 {
        big.args
            .push_back(soroban_sdk::Bytes::from_array(&env, &[7u8; 256]).into_val(&env));
    }
    let big_id = cron.create_job(&owner, &big, &(FEE * 100));
    measure(&env, "create_job (1 KB of args)", &mut rows);
    cron.execute(&keeper, &big_id);
    measure(&env, "execute (1 KB of args)", &mut rows);

    let update = registry::JobUpdate {
        function: Symbol::new(&env, "increment"),
        args: vec![&env, 2u32.into_val(&env)],
        interval: INTERVAL,
        schedule: registry::Schedule::Interval,
        fee_per_run: FEE,
        max_fee_per_run: 0,
        max_runs: 0,
        end_at: 0,
        resolver: None,
        keepers: None,
        after: None,
    };
    cron.update_job(&id, &update);
    measure(&env, "update_job", &mut rows);

    let withdraw_id = cron.create_job(&owner, &params(&env, &target), &(FEE * 10));
    cron.withdraw_job_balance(&withdraw_id, &FEE);
    measure(&env, "withdraw_job_balance", &mut rows);

    let handover_id = cron.create_job(&owner, &params(&env, &target), &(FEE * 10));
    let replacement_owner = Address::generate(&env);
    cron.propose_job_owner(&handover_id, &replacement_owner);
    cron.accept_job_owner(&handover_id);
    measure(&env, "propose_job_owner + accept_job_owner", &mut rows);

    // A resolver adds a cross-contract call to the execution path. Payroll's
    // empty recipient list makes its resolver return false, so this measures
    // the guarded path without introducing a second transfer workload.
    let payroll_id = env.register(
        payroll::WASM,
        (owner.clone(), token.clone(), INTERVAL),
    );
    let payroll_params = registry::JobParams {
        target: payroll_id.clone(),
        function: Symbol::new(&env, "pay"),
        args: Vec::new(&env),
        interval: INTERVAL,
        schedule: registry::Schedule::Interval,
        start_at: 0,
        fee_per_run: FEE,
        max_fee_per_run: 0,
        max_runs: 0,
        end_at: 0,
        resolver: Some(payroll_id),
        keepers: None,
        after: None,
    };
    let resolver_id = cron.create_job(&owner, &payroll_params, &(FEE * 10));
    cron.execute(&keeper, &resolver_id);
    measure(&env, "execute (resolver)", &mut rows);

    let mut batch = Vec::new(&env);
    for _ in 0..5 {
        batch.push_back(cron.create_job(&owner, &params(&env, &target), &(FEE * 100)));
    }
    cron.execute_batch(&keeper, &batch);
    measure(&env, "execute_batch (5 jobs)", &mut rows);

    let mut twenty = Vec::new(&env);
    let mut deposits = Vec::new(&env);
    for _ in 0..20 {
        twenty.push_back(params(&env, &target));
        deposits.push_back(FEE * 100);
    }
    let twenty_ids = cron.create_jobs(&owner, &twenty, &deposits);
    measure(&env, "create_jobs (20 jobs)", &mut rows);
    cron.execute_batch(&keeper, &twenty_ids);
    measure(&env, "execute_batch (20 jobs)", &mut rows);

    cron.cancel_job(&id);
    measure(&env, "cancel_job", &mut rows);

    let due_start = cron.job_count();
    for _ in 0..50 {
        cron.create_job(&owner, &params(&env, &target), &(FEE * 100));
    }
    cron.due_jobs(&due_start, &50);
    measure(&env, "due_jobs (50 jobs, simulation)", &mut rows);

    rows
}

fn print_table(rows: &[Row]) {
    println!("| Call | CPU instructions | Memory (bytes) | Entries read | Entries written | Bytes written | Est. fee (stroops) |");
    println!("|---|---:|---:|---:|---:|---:|---:|");
    for r in rows {
        println!(
            "| `{}` | {} | {} | {} | {} | {} | {} |",
            r.call, r.instructions, r.mem, r.read_entries, r.write_entries, r.write_bytes, r.fee
        );
    }
}

fn write_baseline(rows: &[Row]) -> std::io::Result<()> {
    let baseline = Baseline {
        version: BASELINE_VERSION,
        rows: rows.to_vec(),
    };
    let json = serde_json::to_string_pretty(&baseline).expect("serialize baseline");
    std::fs::write(BASELINE_PATH, format!("{json}\n"))
}

fn check_baseline(current: &[Row]) -> bool {
    let raw = match std::fs::read_to_string(BASELINE_PATH) {
        Ok(s) => s,
        Err(e) => {
            println!("::error file=contracts/bench/baseline.json::cannot read baseline ({e}).");
            println!(
                "Run `cargo run -p sorocron-bench --release -- --write` and commit baseline.json."
            );
            return false;
        }
    };
    let baseline: Baseline = match serde_json::from_str(&raw) {
        Ok(b) => b,
        Err(e) => {
            println!(
                "::error file=contracts/bench/baseline.json::baseline is not valid JSON ({e})."
            );
            return false;
        }
    };
    if baseline.version != BASELINE_VERSION {
        println!(
            "::error file=contracts/bench/baseline.json::baseline version {} != expected {BASELINE_VERSION}.",
            baseline.version
        );
        return false;
    }

    let mut failed = false;

    // Every baseline row must still be measured, and vice versa.
    for b in &baseline.rows {
        if !current.iter().any(|c| c.call == b.call) {
            println!(
                "::error file=contracts/bench/baseline.json::`{}` is in the baseline but was not measured.",
                b.call
            );
            failed = true;
        }
    }
    for c in current {
        if !baseline.rows.iter().any(|b| b.call == c.call) {
            println!(
                "::error file=contracts/bench/baseline.json::`{}` was measured but is not in the baseline.",
                c.call
            );
            println!("Run `--write` to add it (and explain the new call in the PR).");
            failed = true;
        }
    }

    println!("| Call | Metric | Baseline | Current | Change | Status |");
    println!("|---|---|---:|---:|---:|---|");

    for c in current {
        let Some(b) = baseline.rows.iter().find(|b| b.call == c.call) else {
            continue;
        };
        let metrics: [(&str, f64, f64); 6] = [
            ("instructions", b.instructions as f64, c.instructions as f64),
            ("mem", b.mem as f64, c.mem as f64),
            ("read_entries", b.read_entries as f64, c.read_entries as f64),
            (
                "write_entries",
                b.write_entries as f64,
                c.write_entries as f64,
            ),
            ("write_bytes", b.write_bytes as f64, c.write_bytes as f64),
            ("fee", b.fee as f64, c.fee as f64),
        ];
        for (name, old, new) in metrics {
            let (change, status) = classify(old, new);
            if status == Status::Fail {
                failed = true;
                println!(
                    "::error file=contracts/bench/baseline.json::`{}` {} grew {:.1}% ({} -> {}), over the {:.0}% budget.",
                    c.call,
                    name,
                    pct(old, new),
                    old as i64,
                    new as i64,
                    MAX_GROWTH_PERCENT
                );
            }
            println!(
                "| `{}` | {} | {} | {} | {} | {} |",
                c.call,
                name,
                old as i64,
                new as i64,
                change,
                status.label()
            );
        }
    }

    if failed {
        println!();
        println!("A registry call got more expensive than the checked-in baseline.");
        println!("If the increase is intended, refresh the baseline with");
        println!();
        println!("    stellar contract build && cargo run -p sorocron-bench --release -- --write");
        println!();
        println!("and commit contracts/bench/baseline.json (and update docs/costs.md).");
    } else {
        println!();
        println!(
            "All {} measured calls are within {:.0}% of the baseline.",
            current.len(),
            MAX_GROWTH_PERCENT
        );
    }
    !failed
}

#[derive(PartialEq)]
enum Status {
    Pass,
    Fail,
}

impl Status {
    fn label(&self) -> &'static str {
        match self {
            Status::Pass => "ok",
            Status::Fail => "FAIL",
        }
    }
}

fn pct(old: f64, new: f64) -> f64 {
    if old == 0.0 {
        if new == 0.0 {
            0.0
        } else {
            f64::INFINITY
        }
    } else {
        (new - old) / old * 100.0
    }
}

fn classify(old: f64, new: f64) -> (String, Status) {
    if old == 0.0 {
        // Growing from zero is always a regression: there is no ratio to budget.
        return if new == 0.0 {
            ("0.0%".into(), Status::Pass)
        } else {
            ("new".into(), Status::Fail)
        };
    }
    let p = (new - old) / old * 100.0;
    let status = if p > MAX_GROWTH_PERCENT {
        Status::Fail
    } else {
        Status::Pass
    };
    let change = if p.is_finite() {
        format!("{:+.1}%", p)
    } else {
        "new".into()
    };
    (change, status)
}

fn usage() {
    println!("usage: sorocron-bench [--write | --check]");
    println!();
    println!("  (no args)   measure and print the Markdown table");
    println!("  --write     measure and write contracts/bench/baseline.json");
    println!(
        "  --check     measure and fail if any metric grew more than {MAX_GROWTH_PERCENT:.0}%"
    );
}

fn main() {
    let arg = std::env::args().nth(1);
    match arg.as_deref() {
        None => {
            let rows = run();
            print_table(&rows);
        }
        Some("--write") => {
            let rows = run();
            print_table(&rows);
            if let Err(e) = write_baseline(&rows) {
                eprintln!("failed to write {BASELINE_PATH}: {e}");
                std::process::exit(1);
            }
            eprintln!("Wrote {} rows to {BASELINE_PATH}.", rows.len());
        }
        Some("--check") => {
            let rows = run();
            if !check_baseline(&rows) {
                std::process::exit(1);
            }
        }
        Some("--help") | Some("-h") => usage(),
        Some(other) => {
            eprintln!("unknown argument: {other}");
            usage();
            std::process::exit(2);
        }
    }
}
