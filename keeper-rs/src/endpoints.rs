//! RPC endpoint failover, as in the TypeScript keeper
//! (`keeper-bot/src/endpoints.ts`).
//!
//! With several endpoints configured (`STELLAR_RPC_URLS`), the keeper probes
//! each one every tick with `getLatestLedger` and reports how its own ticks
//! went. It uses the first endpoint, in configured order, that is healthy:
//! answering probes, not failing ticks, and no more than `max_lag` ledgers
//! behind the furthest-ahead endpoint. So it moves off a failing or lagging
//! endpoint at once, and back to the preferred one after it has answered
//! `recover_after` probes in a row.

use std::time::{Duration, Instant};

use stellar_rpc_client::Client;
use tokio::task::JoinSet;

/// How long a probe may take before the endpoint counts as down.
pub const PROBE_TIMEOUT: Duration = Duration::from_secs(5);

#[derive(Debug, Clone, PartialEq)]
pub struct EndpointStatus {
    pub url: String,
    /// Whether the last probe answered.
    pub up: bool,
    /// Ticks in a row that failed while this endpoint was active.
    pub failures: u32,
    /// Probes in a row that answered.
    pub ok_probes: u32,
    /// Latest ledger from the last probe that answered.
    pub ledger: Option<u32>,
    pub latency: Option<Duration>,
}

#[derive(Debug, Clone, Copy)]
pub struct Options {
    /// Failed ticks before the keeper moves to another endpoint.
    pub max_failures: u32,
    /// Ledgers an endpoint may trail the furthest-ahead one by.
    pub max_lag: u32,
    /// Answered probes in a row before a failed endpoint is used again.
    pub recover_after: u32,
}

impl Default for Options {
    fn default() -> Self {
        Options {
            max_failures: 3,
            max_lag: 10,
            recover_after: 5,
        }
    }
}

#[derive(Debug)]
pub struct Endpoints {
    endpoints: Vec<EndpointStatus>,
    options: Options,
    active: usize,
}

impl Endpoints {
    /// The endpoints in order of preference, without duplicates. `None` when
    /// there are none.
    pub fn new(urls: &[String], options: Options) -> Option<Self> {
        let mut endpoints: Vec<EndpointStatus> = Vec::new();
        for url in urls {
            if !endpoints.iter().any(|e| &e.url == url) {
                endpoints.push(EndpointStatus {
                    url: url.clone(),
                    up: true,
                    failures: 0,
                    ok_probes: 0,
                    ledger: None,
                    latency: None,
                });
            }
        }
        if endpoints.is_empty() {
            return None;
        }
        Some(Endpoints {
            endpoints,
            options,
            active: 0,
        })
    }

    /// Index of the endpoint in use, in configured order.
    pub fn active(&self) -> usize {
        self.active
    }

    pub fn active_url(&self) -> &str {
        &self.endpoints[self.active].url
    }

    pub fn all(&self) -> &[EndpointStatus] {
        &self.endpoints
    }

    /// A probe of endpoint `index` answered at `ledger`, or failed (`None`).
    pub fn record_probe(&mut self, index: usize, ledger: Option<u32>, latency: Option<Duration>) {
        let active = self.active;
        let recover_after = self.options.recover_after;
        let Some(e) = self.endpoints.get_mut(index) else {
            return;
        };
        let Some(ledger) = ledger else {
            e.up = false;
            e.ok_probes = 0;
            return;
        };
        e.up = true;
        e.ledger = Some(ledger);
        e.latency = latency;
        e.ok_probes += 1;
        // Probes are the only signal from endpoints the keeper isn't using, so
        // enough of them in a row clear a failed endpoint's record.
        if index != active && e.ok_probes >= recover_after {
            e.failures = 0;
        }
    }

    /// A tick using endpoint `index` failed.
    pub fn record_failure(&mut self, index: usize) {
        if let Some(e) = self.endpoints.get_mut(index) {
            e.failures += 1;
            e.ok_probes = 0;
        }
    }

    /// A tick using endpoint `index` succeeded.
    pub fn record_success(&mut self, index: usize) {
        if let Some(e) = self.endpoints.get_mut(index) {
            e.failures = 0;
        }
    }

    pub fn healthy(&self, e: &EndpointStatus) -> bool {
        if !e.up || e.failures >= self.options.max_failures {
            return false;
        }
        let ahead = self
            .endpoints
            .iter()
            .filter(|x| x.up)
            .filter_map(|x| x.ledger)
            .max();
        match (e.ledger, ahead) {
            (Some(ledger), Some(ahead)) => ahead.saturating_sub(ledger) <= self.options.max_lag,
            _ => true,
        }
    }

    pub fn any_healthy(&self) -> bool {
        self.endpoints.iter().any(|e| self.healthy(e))
    }

    /// Makes the first healthy endpoint active. Keeps the current one when
    /// none is healthy. Returns true when the active endpoint changed.
    pub fn choose(&mut self) -> bool {
        match self.endpoints.iter().position(|e| self.healthy(e)) {
            Some(index) if index != self.active => {
                self.active = index;
                true
            }
            _ => false,
        }
    }
}

/// Asks every endpoint for its latest ledger, all at once, each within
/// `timeout`, and records the answers. `clients` are in the endpoints' order.
pub async fn probe(endpoints: &mut Endpoints, clients: &[Client], timeout: Duration) {
    let mut probes = JoinSet::new();
    for (index, client) in clients.iter().cloned().enumerate() {
        probes.spawn(async move {
            let started = Instant::now();
            let ledger = match tokio::time::timeout(timeout, client.get_latest_ledger()).await {
                Ok(Ok(latest)) => Some(latest.sequence),
                _ => None,
            };
            (index, ledger, started.elapsed())
        });
    }
    while let Some(done) = probes.join_next().await {
        if let Ok((index, ledger, latency)) = done {
            endpoints.record_probe(index, ledger, ledger.map(|_| latency));
        }
    }
}

/// How an endpoint appears in logs and metrics: its host (and port) only,
/// since providers often put an API key in the URL's path or query.
pub fn endpoint_label(url: &str) -> String {
    let Some((_, rest)) = url.trim().split_once("://") else {
        return "invalid-url".into();
    };
    let authority = rest.split(['/', '?', '#']).next().unwrap_or("");
    // Drop any `user:password@`.
    let host = authority.rsplit('@').next().unwrap_or("");
    if host.is_empty() || host.contains(char::is_whitespace) {
        return "invalid-url".into();
    }
    host.to_ascii_lowercase()
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const A: &str = "https://a.example/rpc";
    const B: &str = "https://b.example/rpc";
    const C: &str = "https://c.example/rpc";

    fn endpoints(urls: &[&str], options: Options) -> Endpoints {
        let urls: Vec<String> = urls.iter().map(|u| u.to_string()).collect();
        Endpoints::new(&urls, options).unwrap()
    }

    /// Every endpoint answers at the given ledger (`None`: down), then the
    /// keeper chooses.
    fn probe_all(e: &mut Endpoints, ledgers: &[Option<u32>]) -> bool {
        for (index, ledger) in ledgers.iter().enumerate() {
            e.record_probe(index, *ledger, Some(Duration::from_millis(50)));
        }
        e.choose()
    }

    #[test]
    fn starts_on_the_first_endpoint_and_drops_duplicates() {
        let e = endpoints(&[A, B, A], Options::default());
        assert_eq!(e.active_url(), A);
        let urls: Vec<&str> = e.all().iter().map(|x| x.url.as_str()).collect();
        assert_eq!(urls, [A, B]);
        assert!(Endpoints::new(&[], Options::default()).is_none());
    }

    #[test]
    fn moves_to_the_next_endpoint_as_soon_as_the_active_one_stops_answering() {
        let mut e = endpoints(&[A, B, C], Options::default());
        assert!(probe_all(&mut e, &[None, Some(100), Some(100)]));
        assert_eq!(e.active_url(), B);
    }

    #[test]
    fn moves_after_repeated_failed_ticks_even_if_probes_still_answer() {
        let mut e = endpoints(&[A, B], Options::default());
        for _ in 0..2 {
            e.record_failure(0);
            assert!(!probe_all(&mut e, &[Some(100), Some(100)]));
        }
        e.record_failure(0);
        assert!(probe_all(&mut e, &[Some(100), Some(100)]));
        assert_eq!(e.active_url(), B);
    }

    #[test]
    fn a_successful_tick_clears_the_failure_count() {
        let mut e = endpoints(&[A, B], Options::default());
        e.record_failure(0);
        e.record_failure(0);
        e.record_success(0);
        e.record_failure(0);
        assert!(!probe_all(&mut e, &[Some(100), Some(100)]));
    }

    #[test]
    fn moves_off_an_endpoint_that_falls_too_far_behind() {
        let mut e = endpoints(&[A, B], Options::default());
        assert!(!probe_all(&mut e, &[Some(90), Some(100)]));
        assert!(probe_all(&mut e, &[Some(89), Some(100)]));
        assert_eq!(e.active_url(), B);
    }

    #[test]
    fn goes_back_to_the_preferred_endpoint_once_it_has_recovered() {
        let mut e = endpoints(
            &[A, B],
            Options {
                max_failures: 1,
                recover_after: 3,
                ..Options::default()
            },
        );
        e.record_failure(0);
        // Probe 1 since the failure: A still answers, but it failed a tick.
        assert!(probe_all(&mut e, &[Some(100), Some(100)]));
        assert_eq!(e.active_url(), B);
        // Probe 2 isn't enough...
        assert!(!probe_all(&mut e, &[Some(101), Some(101)]));
        // ...but after `recover_after` answers in a row it is preferred again.
        assert!(probe_all(&mut e, &[Some(102), Some(102)]));
        assert_eq!(e.active_url(), A);
    }

    #[test]
    fn a_probe_that_comes_back_after_an_outage_is_used_again_right_away() {
        let mut e = endpoints(&[A, B], Options::default());
        probe_all(&mut e, &[None, Some(100)]);
        assert_eq!(e.active_url(), B);
        // A only went down (no failed ticks), so the next answer restores it.
        assert!(probe_all(&mut e, &[Some(100), Some(100)]));
        assert_eq!(e.active_url(), A);
    }

    #[test]
    fn stays_put_when_nothing_is_healthy() {
        let mut e = endpoints(&[A, B], Options::default());
        assert!(!probe_all(&mut e, &[None, None]));
        assert_eq!(e.active_url(), A);
        assert!(!e.any_healthy());
    }

    #[test]
    fn labels_show_only_the_host() {
        assert_eq!(
            endpoint_label("https://rpc.example.com/v1/SECRETKEY?token=abc"),
            "rpc.example.com"
        );
        assert_eq!(
            endpoint_label("http://localhost:8000/rpc"),
            "localhost:8000"
        );
        assert_eq!(
            endpoint_label("https://user:pw@Rpc.Example.com"),
            "rpc.example.com"
        );
        assert_eq!(endpoint_label("not a url"), "invalid-url");
        assert_eq!(endpoint_label("https:///path"), "invalid-url");
    }

    /// What a fake RPC endpoint does: answer `getLatestLedger` at a ledger,
    /// or fail every request with HTTP 503 (`None`).
    type Behaviour = Arc<Mutex<Option<u32>>>;

    /// Serves JSON-RPC `getLatestLedger` on a local port; returns its URL.
    async fn fake_rpc(behaviour: Behaviour) -> String {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}", listener.local_addr().unwrap());
        tokio::spawn(async move {
            while let Ok((mut socket, _)) = listener.accept().await {
                let behaviour = behaviour.clone();
                tokio::spawn(async move {
                    let Some(body) = read_request_body(&mut socket).await else {
                        return;
                    };
                    let id = serde_json::from_slice::<serde_json::Value>(&body)
                        .map(|request| request["id"].clone())
                        .unwrap_or_default();
                    let ledger = *behaviour.lock().unwrap();
                    let (status, body) = match ledger {
                        Some(sequence) => (
                            "200 OK",
                            serde_json::json!({
                                "jsonrpc": "2.0",
                                "id": id,
                                "result": { "id": "fake", "protocolVersion": 23, "sequence": sequence },
                            })
                            .to_string(),
                        ),
                        None => ("503 Service Unavailable", "down".to_string()),
                    };
                    let response = format!(
                        "HTTP/1.1 {status}\r\ncontent-type: application/json\r\ncontent-length: {}\r\nconnection: close\r\n\r\n{body}",
                        body.len()
                    );
                    let _ = socket.write_all(response.as_bytes()).await;
                });
            }
        });
        url
    }

    async fn read_request_body(socket: &mut tokio::net::TcpStream) -> Option<Vec<u8>> {
        let mut buf = Vec::new();
        let mut chunk = [0u8; 4096];
        loop {
            let n = socket.read(&mut chunk).await.ok()?;
            if n == 0 {
                return None;
            }
            buf.extend_from_slice(&chunk[..n]);
            let Some(end) = buf.windows(4).position(|w| w == b"\r\n\r\n") else {
                continue;
            };
            let headers = String::from_utf8_lossy(&buf[..end]).to_ascii_lowercase();
            let length = headers
                .lines()
                .find_map(|line| line.strip_prefix("content-length:"))
                .and_then(|v| v.trim().parse::<usize>().ok())
                .unwrap_or(0);
            if buf.len() >= end + 4 + length {
                return Some(buf[end + 4..end + 4 + length].to_vec());
            }
        }
    }

    #[tokio::test]
    async fn fails_over_from_a_failing_endpoint_and_back() {
        let primary: Behaviour = Arc::new(Mutex::new(Some(100)));
        let backup: Behaviour = Arc::new(Mutex::new(Some(100)));
        let urls = vec![
            fake_rpc(primary.clone()).await,
            fake_rpc(backup.clone()).await,
        ];
        let clients: Vec<Client> = urls.iter().map(|u| Client::new(u).unwrap()).collect();
        let mut e = Endpoints::new(&urls, Options::default()).unwrap();
        let timeout = Duration::from_secs(2);

        probe(&mut e, &clients, timeout).await;
        assert!(!e.choose());
        assert_eq!(e.active(), 0);
        assert_eq!(e.all()[0].ledger, Some(100));
        assert!(e.all()[0].latency.is_some());

        // The primary starts failing: the next probe moves the keeper off it.
        *primary.lock().unwrap() = None;
        probe(&mut e, &clients, timeout).await;
        assert!(!e.all()[0].up);
        assert!(e.choose());
        assert_eq!(e.active(), 1);

        // It answers again, but falls behind: the keeper stays on the backup.
        *primary.lock().unwrap() = Some(100);
        *backup.lock().unwrap() = Some(150);
        probe(&mut e, &clients, timeout).await;
        assert!(!e.choose());
        assert_eq!(e.active(), 1);

        // Caught up, it is preferred again.
        *primary.lock().unwrap() = Some(150);
        probe(&mut e, &clients, timeout).await;
        assert!(e.choose());
        assert_eq!(e.active(), 0);
    }

    #[tokio::test]
    async fn an_endpoint_that_does_not_answer_in_time_counts_as_down() {
        // Accepts connections but never replies.
        let silent = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let silent_url = format!("http://{}", silent.local_addr().unwrap());
        tokio::spawn(async move {
            let mut held = Vec::new();
            while let Ok((socket, _)) = silent.accept().await {
                held.push(socket);
            }
        });
        let urls = vec![silent_url, fake_rpc(Arc::new(Mutex::new(Some(7)))).await];
        let clients: Vec<Client> = urls.iter().map(|u| Client::new(u).unwrap()).collect();
        let mut e = Endpoints::new(&urls, Options::default()).unwrap();

        probe(&mut e, &clients, Duration::from_millis(300)).await;
        assert!(!e.all()[0].up);
        assert_eq!(e.all()[0].latency, None);
        assert!(e.choose());
        assert_eq!(e.active_url(), urls[1]);
    }
}
