//! Runs the compiled keeper against a tiny JSON-RPC stub so `--once` exit
//! status is checked end to end without a network.

use std::{
    io::{Read, Write},
    net::{TcpListener, TcpStream},
    process::{Command, Output},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc,
    },
    thread,
    time::Duration,
};

use serde_json::{json, Value};
use stellar_xdr::{Limits, ScVal, WriteXdr};

const REGISTRY: &str = "CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4";

/// Serves the startup `config` simulation, then either fails the next
/// simulation (the tick) or returns `job_count = 0` so the tick succeeds.
fn spawn_rpc_stub(fail_tick: bool) -> (String, Arc<AtomicBool>, thread::JoinHandle<()>) {
    let listener = TcpListener::bind("127.0.0.1:0").expect("bind stub");
    let url = format!("http://{}", listener.local_addr().expect("stub addr"));
    listener.set_nonblocking(true).expect("nonblocking stub");
    let stop = Arc::new(AtomicBool::new(false));
    let stop_thread = Arc::clone(&stop);
    let handle = thread::spawn(move || {
        let mut simulations = 0usize;
        while !stop_thread.load(Ordering::SeqCst) {
            let mut stream = match listener.accept() {
                Ok((stream, _)) => stream,
                Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                    thread::sleep(Duration::from_millis(10));
                    continue;
                }
                Err(_) => break,
            };
            let Some(body) = read_request(&mut stream) else {
                continue;
            };
            let request: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
            let id = request.get("id").cloned().unwrap_or(Value::Null);
            let method = request.get("method").and_then(Value::as_str).unwrap_or("");
            let response = match method {
                "simulateTransaction" => {
                    let call = simulations;
                    simulations += 1;
                    if call == 0 {
                        // `fee_is_native`: any non-map value means fees are
                        // not paid in XLM, which is all startup needs here.
                        simulate_ok(&id, &ScVal::Void)
                    } else if fail_tick {
                        json!({
                            "jsonrpc": "2.0",
                            "id": id,
                            "error": { "code": -32000, "message": "rpc unavailable" }
                        })
                    } else {
                        simulate_ok(&id, &ScVal::U64(0))
                    }
                }
                _ => json!({
                    "jsonrpc": "2.0",
                    "id": id,
                    "error": { "code": -32601, "message": format!("unexpected method {method}") }
                }),
            };
            write_response(&mut stream, &response.to_string());
        }
    });
    (url, stop, handle)
}

fn simulate_ok(id: &Value, value: &ScVal) -> Value {
    json!({
        "jsonrpc": "2.0",
        "id": id,
        "result": {
            "results": [{
                "auth": [],
                "xdr": value.to_xdr_base64(Limits::depth(64)).expect("encode ScVal"),
            }],
            "latestLedger": 1,
            "minResourceFee": "0",
        }
    })
}

fn read_request(stream: &mut TcpStream) -> Option<Vec<u8>> {
    stream.set_read_timeout(Some(Duration::from_secs(5))).ok()?;
    let mut buf = Vec::new();
    let mut chunk = [0u8; 1024];
    let header_end = loop {
        if let Some(pos) = buf.windows(4).position(|window| window == b"\r\n\r\n") {
            break pos + 4;
        }
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..read]);
        if buf.len() > 1_000_000 {
            return None;
        }
    };
    let headers = String::from_utf8_lossy(&buf[..header_end]).to_ascii_lowercase();
    let length = headers
        .lines()
        .find_map(|line| line.strip_prefix("content-length:"))
        .and_then(|value| value.trim().parse::<usize>().ok())
        .unwrap_or(0);
    while buf.len() < header_end + length {
        let read = stream.read(&mut chunk).ok()?;
        if read == 0 {
            return None;
        }
        buf.extend_from_slice(&chunk[..read]);
    }
    Some(buf[header_end..header_end + length].to_vec())
}

fn write_response(stream: &mut TcpStream, body: &str) {
    let response = format!(
        "HTTP/1.1 200 OK\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
        body.len()
    );
    let _ = stream.write_all(response.as_bytes());
    let _ = stream.flush();
}

fn run_once(fail_tick: bool) -> Output {
    let (rpc_url, stop, handle) = spawn_rpc_stub(fail_tick);
    let output = Command::new(env!("CARGO_BIN_EXE_sorocron-keeper"))
        .args(["--dry-run", "--once"])
        .env("STELLAR_NETWORK", "local")
        .env("STELLAR_RPC_URL", &rpc_url)
        .env_remove("STELLAR_RPC_URLS")
        .env_remove("STELLAR_SECRET_KEY")
        .env_remove("METRICS_PORT")
        .env("SOROCRON_CONTRACT_ID", REGISTRY)
        .env("INCLUSION_FEE", "100")
        .env("LOG_FORMAT", "text")
        .output()
        .expect("run sorocron-keeper");
    stop.store(true, Ordering::SeqCst);
    handle.join().expect("join stub");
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
