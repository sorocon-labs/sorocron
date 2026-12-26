//! A tiny JSON-RPC server standing in for Stellar RPC, so the compiled
//! keeper runs end to end without a network. Each test answers the requests
//! it cares about; everything is recorded for the test to inspect.

// Each test file uses a different part of this module.
#![allow(dead_code)]

use std::{
    io::{BufRead, BufReader, Read, Write},
    net::{TcpListener, TcpStream},
    process::{Child, Command, Output, Stdio},
    sync::{
        atomic::{AtomicBool, Ordering},
        Arc, Mutex,
    },
    thread,
    time::{Duration, Instant},
};

use serde_json::{json, Value};
use stellar_xdr::{
    HostFunction, InvokeContractArgs, LedgerFootprint, Limits, OperationBody, ReadXdr, ScVal,
    SorobanResources, SorobanTransactionData, SorobanTransactionDataExt, Transaction,
    TransactionEnvelope, VecM, WriteXdr,
};

pub const REGISTRY: &str = "CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4";

/// One JSON-RPC request the keeper made.
#[derive(Clone, Debug)]
pub struct Request {
    pub method: String,
    pub params: Value,
}

impl Request {
    /// The transaction a `simulateTransaction` or `sendTransaction` carries.
    pub fn transaction(&self) -> Option<Transaction> {
        let base64 = self.params.get("transaction")?.as_str()?;
        match TransactionEnvelope::from_xdr_base64(base64, Limits::depth(64)).ok()? {
            TransactionEnvelope::Tx(envelope) => Some(envelope.tx),
            _ => None,
        }
    }

    /// The contract call in that transaction, if it makes one.
    pub fn call(&self) -> Option<InvokeContractArgs> {
        let tx = self.transaction()?;
        match &tx.operations.first()?.body {
            OperationBody::InvokeHostFunction(op) => match &op.host_function {
                HostFunction::InvokeContract(call) => Some(call.clone()),
                _ => None,
            },
            _ => None,
        }
    }

    /// The name of the contract function called, e.g. `execute_batch`.
    pub fn function(&self) -> Option<String> {
        Some(self.call()?.function_name.0.to_utf8_string_lossy())
    }
}

/// A method's `result`, or the `message` of a JSON-RPC error.
pub type Reply = Result<Value, String>;

pub struct Rpc {
    pub url: String,
    stop: Arc<AtomicBool>,
    requests: Arc<Mutex<Vec<Request>>>,
    handle: Option<thread::JoinHandle<()>>,
}

impl Rpc {
    /// Serves requests on a free local port, answering each with `handler`.
    pub fn start(mut handler: impl FnMut(&Request) -> Reply + Send + 'static) -> Rpc {
        let listener = TcpListener::bind("127.0.0.1:0").expect("bind stub");
        let url = format!("http://{}", listener.local_addr().expect("stub addr"));
        listener.set_nonblocking(true).expect("nonblocking stub");
        let stop = Arc::new(AtomicBool::new(false));
        let requests = Arc::new(Mutex::new(Vec::new()));
        let (stop_thread, log) = (Arc::clone(&stop), Arc::clone(&requests));
        let handle = thread::spawn(move || {
            while !stop_thread.load(Ordering::SeqCst) {
                let mut stream = match listener.accept() {
                    Ok((stream, _)) => stream,
                    Err(err) if err.kind() == std::io::ErrorKind::WouldBlock => {
                        thread::sleep(Duration::from_millis(10));
                        continue;
                    }
                    Err(_) => break,
                };
                // On Windows an accepted socket inherits the listener's
                // non-blocking mode, so reads would fail with WouldBlock.
                if stream.set_nonblocking(false).is_err() {
                    continue;
                }
                let Some(body) = read_request(&mut stream) else {
                    continue;
                };
                let request: Value = serde_json::from_slice(&body).unwrap_or(Value::Null);
                let id = request.get("id").cloned().unwrap_or(Value::Null);
                let request = Request {
                    method: request
                        .get("method")
                        .and_then(Value::as_str)
                        .unwrap_or("")
                        .to_owned(),
                    params: request.get("params").cloned().unwrap_or(Value::Null),
                };
                let reply = handler(&request);
                log.lock().unwrap().push(request);
                let response = match reply {
                    Ok(result) => json!({ "jsonrpc": "2.0", "id": id, "result": result }),
                    Err(message) => json!({
                        "jsonrpc": "2.0",
                        "id": id,
                        "error": { "code": -32000, "message": message }
                    }),
                };
                write_response(&mut stream, &response.to_string());
            }
        });
        Rpc {
            url,
            stop,
            requests,
            handle: Some(handle),
        }
    }

    /// Stops the server and returns every request it received, in order.
    pub fn finish(mut self) -> Vec<Request> {
        self.stop.store(true, Ordering::SeqCst);
        if let Some(handle) = self.handle.take() {
            handle.join().expect("join stub");
        }
        self.requests.lock().unwrap().clone()
    }
}

/// A successful `simulateTransaction` result returning `value`, with an
/// empty footprint and no resource fee, enough to assemble and send.
pub fn simulated(value: &ScVal) -> Value {
    let data = SorobanTransactionData {
        ext: SorobanTransactionDataExt::V0,
        resources: SorobanResources {
            footprint: LedgerFootprint {
                read_only: VecM::default(),
                read_write: VecM::default(),
            },
            instructions: 0,
            disk_read_bytes: 0,
            write_bytes: 0,
        },
        resource_fee: 0,
    };
    json!({
        "results": [{
            "auth": [],
            "xdr": value.to_xdr_base64(Limits::depth(64)).expect("encode ScVal"),
        }],
        "transactionData": data.to_xdr_base64(Limits::none()).expect("encode data"),
        "latestLedger": 1,
        "minResourceFee": "0",
    })
}

/// `sendTransaction` accepting the transaction.
pub fn pending() -> Value {
    json!({
        "hash": "ab".repeat(32),
        "status": "PENDING",
        "latestLedger": 1,
        "latestLedgerCloseTime": "0",
    })
}

/// `getTransaction` for a transaction that applied.
pub fn applied() -> Value {
    json!({ "status": "SUCCESS" })
}

/// Runs the keeper once against `rpc_url` with `args`, a local network, the
/// stub's registry, a fixed 100-stroop bid and text logs. `env` adds or
/// overrides variables; the keeper settings tests change start out unset.
pub fn run_keeper(rpc_url: &str, args: &[&str], env: &[(&str, &str)]) -> Output {
    keeper(rpc_url, args, env)
        .output()
        .expect("run sorocron-keeper")
}

/// A keeper left running, ticking every second; killed when dropped.
pub struct Running {
    child: Child,
    log: Arc<Mutex<String>>,
}

impl Running {
    pub fn start(rpc_url: &str, args: &[&str], env: &[(&str, &str)]) -> Running {
        let mut child = keeper(rpc_url, args, env)
            .env("POLL_INTERVAL_MS", "1000")
            .stdout(Stdio::piped())
            .spawn()
            .expect("start sorocron-keeper");
        let log = Arc::new(Mutex::new(String::new()));
        let (stdout, copy) = (child.stdout.take().expect("stdout"), Arc::clone(&log));
        thread::spawn(move || {
            for line in BufReader::new(stdout).lines().map_while(Result::ok) {
                let mut log = copy.lock().unwrap();
                log.push_str(&line);
                log.push('\n');
            }
        });
        Running { child, log }
    }

    /// Waits until the keeper has logged `ticks` tick lines, stops it and
    /// returns its log.
    pub fn stop_after(mut self, ticks: usize) -> String {
        let deadline = Instant::now() + Duration::from_secs(60);
        loop {
            let log = self.log.lock().unwrap().clone();
            if log.matches("] tick: ").count() >= ticks {
                let _ = self.child.kill();
                return log;
            }
            assert!(Instant::now() < deadline, "no {ticks} ticks yet:\n{log}");
            thread::sleep(Duration::from_millis(20));
        }
    }
}

impl Drop for Running {
    fn drop(&mut self) {
        let _ = self.child.kill();
        let _ = self.child.wait();
    }
}

fn keeper(rpc_url: &str, args: &[&str], env: &[(&str, &str)]) -> Command {
    let mut command = Command::new(env!("CARGO_BIN_EXE_sorocron-keeper"));
    command
        .args(args)
        .env("STELLAR_NETWORK", "local")
        .env("STELLAR_RPC_URL", rpc_url)
        .env("SOROCRON_CONTRACT_ID", REGISTRY)
        .env("INCLUSION_FEE", "100")
        .env("LOG_FORMAT", "text");
    for name in [
        "STELLAR_RPC_URLS",
        "STELLAR_SECRET_KEY",
        "METRICS_PORT",
        "MAX_RESTORE_FEE_STROOPS",
        "TOPUP_STAKE_TO_XLM",
        "MIN_PROFIT_STROOPS",
        "MAX_COST_PER_JOB_STROOPS",
        "RESYNC_EVERY_TICKS",
        "CHANNEL_SECRET_KEYS",
    ] {
        command.env_remove(name);
    }
    for (name, value) in env {
        command.env(name, value);
    }
    command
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
