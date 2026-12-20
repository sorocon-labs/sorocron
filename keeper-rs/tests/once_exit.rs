//! Runs the compiled keeper against a tiny JSON-RPC stub so `--once` exit
//! status is checked end to end without a network.

mod common;

use std::process::Output;

use common::{run_keeper, simulated, Rpc};
use stellar_xdr::ScVal;

/// Serves the startup `config` simulation, then either fails the next
/// simulation (the tick) or returns `job_count = 0` so the tick succeeds.
fn run_once(fail_tick: bool) -> Output {
    let mut simulations = 0usize;
    let rpc = Rpc::start(move |request| match request.method.as_str() {
        "simulateTransaction" => {
            let call = simulations;
            simulations += 1;
            if call == 0 {
                // `fee_is_native`: any non-map value means fees are not
                // paid in XLM, which is all startup needs here.
                Ok(simulated(&ScVal::Void))
            } else if fail_tick {
                Err("rpc unavailable".into())
            } else {
                Ok(simulated(&ScVal::U64(0)))
            }
        }
        method => Err(format!("unexpected method {method}")),
    });
    let output = run_keeper(&rpc.url, &["--dry-run", "--once"], &[]);
    rpc.finish();
    output
}

#[test]
fn once_exits_one_when_the_tick_fails() {
    let output = run_once(true);
    assert_eq!(output.status.code(), Some(1));
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.contains("tick failed:"), "{stderr}");
}

#[test]
fn once_exits_zero_when_the_tick_succeeds() {
    let output = run_once(false);
    assert_eq!(output.status.code(), Some(0));
    let stdout = String::from_utf8_lossy(&output.stdout);
    assert!(stdout.contains("] tick: 0 due, 0 executed"), "{stdout}");
    let stderr = String::from_utf8_lossy(&output.stderr);
    assert!(stderr.is_empty(), "{stderr}");
}
