//! Webhook alerts for keeper operators, with the TypeScript keeper's alert
//! names, payloads and cooldown (`keeper-bot/src/alerts.ts`).
//!
//! Posts to a Discord, Slack or generic JSON webhook when something needs a
//! human: the keeper or a channel account is low on XLM, the keeper's stake
//! no longer qualifies it to execute, the RPC server keeps failing, or every
//! send keeps failing. Each alert key fires at most once per cooldown, so a
//! persistent problem doesn't flood the channel, and a webhook failure is
//! logged, never passed back into the keeper loop.

use std::collections::HashMap;
use std::time::{Duration, UNIX_EPOCH};

use bytes::Bytes;
use http_body_util::Full;
use hyper_rustls::HttpsConnector;
use hyper_util::client::legacy::{connect::HttpConnector, Client};
use hyper_util::rt::TokioExecutor;
use serde_json::{json, Map, Value};

use crate::Logger;

/// How long a webhook may take to answer before the alert counts as failed.
const WEBHOOK_TIMEOUT: Duration = Duration::from_secs(10);

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AlertKind {
    LowBalance,
    LowStake,
    KeeperIneligible,
    RpcDown,
    RunsFailing,
}

impl AlertKind {
    pub fn name(self) -> &'static str {
        match self {
            AlertKind::LowBalance => "low_balance",
            AlertKind::LowStake => "low_stake",
            AlertKind::KeeperIneligible => "keeper_ineligible",
            AlertKind::RpcDown => "rpc_down",
            AlertKind::RunsFailing => "runs_failing",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Severity {
    Warning,
    Critical,
}

impl Severity {
    fn name(self) -> &'static str {
        match self {
            Severity::Warning => "warning",
            Severity::Critical => "critical",
        }
    }
}

#[derive(Clone, Debug, PartialEq)]
pub struct Alert {
    pub kind: AlertKind,
    pub severity: Severity,
    pub message: String,
    /// Shown in this order. Amounts go in as strings, as the TypeScript
    /// keeper sends its bigints, since an `i128` may not fit a JSON number.
    pub details: Vec<(&'static str, Value)>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum WebhookFormat {
    Discord,
    Slack,
    Generic,
}

/// `ALERT_FORMAT`: `discord`, `slack` or `generic`, which is also the default
/// when it is unset or empty. `None` for anything else.
pub fn parse_format(raw: Option<&str>) -> Option<WebhookFormat> {
    match raw.unwrap_or("").trim().to_ascii_lowercase().as_str() {
        "discord" => Some(WebhookFormat::Discord),
        "slack" => Some(WebhookFormat::Slack),
        "generic" | "" => Some(WebhookFormat::Generic),
        _ => None,
    }
}

/// A detail value as text: strings without quotes, like `String(v)` in JS.
fn plain(value: &Value) -> String {
    match value {
        Value::String(s) => s.clone(),
        other => other.to_string(),
    }
}

/// The JSON body each webhook flavour expects. `time` is the generic
/// format's ISO-8601 timestamp.
pub fn webhook_body(alert: &Alert, format: WebhookFormat, source: &str, time: &str) -> Value {
    let text = format!("[{}] {source}: {}", alert.severity.name(), alert.message);
    let details = alert
        .details
        .iter()
        .map(|(key, value)| format!("{key}: {}", plain(value)))
        .collect::<Vec<_>>()
        .join("\n");
    match format {
        WebhookFormat::Discord => json!({
            "content": if details.is_empty() { text } else { format!("{text}\n```\n{details}\n```") },
        }),
        WebhookFormat::Slack => json!({
            "text": if details.is_empty() { text } else { format!("{text}\n```{details}```") },
        }),
        WebhookFormat::Generic => json!({
            "source": source,
            "kind": alert.kind.name(),
            "severity": alert.severity.name(),
            "message": alert.message,
            "details": alert
                .details
                .iter()
                .map(|(key, value)| ((*key).to_owned(), value.clone()))
                .collect::<Map<_, _>>(),
            "time": time,
        }),
    }
}

type HttpsClient = Client<HttpsConnector<HttpConnector>, Full<Bytes>>;

fn https_client() -> HttpsClient {
    use rustls_platform_verifier::ConfigVerifierExt;
    // The RPC client installs the same provider; whichever runs first wins.
    // rustls deprecates ring only for lacking post-quantum key exchange. Keep it
    // until the RPC client moves, so one provider serves both.
    #[allow(deprecated)]
    let _ = rustls::crypto::ring::default_provider().install_default();
    let https = hyper_rustls::HttpsConnectorBuilder::new()
        .with_tls_config(rustls::ClientConfig::with_platform_verifier())
        .https_or_http()
        .enable_http1()
        .build();
    Client::builder(TokioExecutor::new()).build(https)
}

pub struct Alerter {
    url: String,
    format: WebhookFormat,
    cooldown_ms: u64,
    /// Prefixed to every message: which keeper, on which network.
    source: String,
    /// Unix milliseconds each key last fired.
    last_sent: HashMap<String, u64>,
    client: Option<HttpsClient>,
    /// Alerts actually posted.
    pub sent: u64,
}

impl Alerter {
    /// Alerts to `url`; an empty URL turns alerts off.
    pub fn new(url: &str, format: WebhookFormat, cooldown_ms: u64, source: String) -> Self {
        let url = url.trim().to_owned();
        Alerter {
            client: (!url.is_empty()).then(https_client),
            url,
            format,
            cooldown_ms,
            source,
            last_sent: HashMap::new(),
            sent: 0,
        }
    }

    pub fn enabled(&self) -> bool {
        self.client.is_some()
    }

    /// Whether `key` may fire at `now_ms`, recording it if so.
    fn take_turn(&mut self, key: &str, now_ms: u64) -> bool {
        if let Some(last) = self.last_sent.get(key) {
            if now_ms.saturating_sub(*last) < self.cooldown_ms {
                return false;
            }
        }
        self.last_sent.insert(key.to_owned(), now_ms);
        true
    }

    /// Posts `alert` unless the same `key` (default: its kind) fired within
    /// the cooldown. Returns whether it was posted. A webhook that fails or
    /// answers with an error is logged as a warning.
    pub async fn notify(
        &mut self,
        alert: &Alert,
        key: Option<&str>,
        now_ms: u64,
        logger: Logger,
    ) -> bool {
        if !self.enabled() {
            return false;
        }
        if !self.take_turn(key.unwrap_or(alert.kind.name()), now_ms) {
            return false;
        }
        let time = crate::format_iso8601_utc(UNIX_EPOCH + Duration::from_millis(now_ms));
        let body = webhook_body(alert, self.format, &self.source, &time);
        match self.post(&body).await {
            Ok(()) => {
                self.sent += 1;
                true
            }
            Err(err) => {
                logger.warn(format!("alert webhook failed: {err}"));
                false
            }
        }
    }

    /// Lets an alert fire again right away once its problem is resolved.
    pub fn clear(&mut self, key: &str) {
        self.last_sent.remove(key);
    }

    async fn post(&self, body: &Value) -> Result<(), String> {
        let client = self.client.as_ref().ok_or("alerts are off")?;
        let request = hyper::Request::post(&self.url)
            .header("content-type", "application/json")
            .body(Full::new(Bytes::from(body.to_string())))
            .map_err(|e| e.to_string())?;
        let response = tokio::time::timeout(WEBHOOK_TIMEOUT, client.request(request))
            .await
            .map_err(|_| format!("no answer within {}s", WEBHOOK_TIMEOUT.as_secs()))?
            .map_err(|e| e.to_string())?;
        if !response.status().is_success() {
            return Err(format!("HTTP {}", response.status().as_u16()));
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::config::LogFormat;
    use std::sync::{Arc, Mutex};
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    use tokio::net::TcpListener;

    const TIME: &str = "2026-10-07T12:00:00.000Z";

    fn low_balance() -> Alert {
        Alert {
            kind: AlertKind::LowBalance,
            severity: Severity::Warning,
            message: "GABC has 1.50 XLM, below 5".into(),
            details: vec![("account", json!("GABC")), ("stake", json!("1000"))],
        }
    }

    #[test]
    fn formats_discord_messages() {
        assert_eq!(
            webhook_body(
                &low_balance(),
                WebhookFormat::Discord,
                "keeper GABCDE… on testnet",
                TIME
            ),
            json!({ "content": "[warning] keeper GABCDE… on testnet: GABC has 1.50 XLM, below 5\n```\naccount: GABC\nstake: 1000\n```" })
        );
        let bare = Alert {
            details: vec![],
            ..low_balance()
        };
        assert_eq!(
            webhook_body(&bare, WebhookFormat::Discord, "k", TIME),
            json!({ "content": "[warning] k: GABC has 1.50 XLM, below 5" })
        );
    }

    #[test]
    fn formats_slack_messages() {
        let critical = Alert {
            kind: AlertKind::RpcDown,
            severity: Severity::Critical,
            message: "3 ticks in a row failed".into(),
            details: vec![("rpc", json!("rpc.example")), ("failures", json!(3))],
        };
        assert_eq!(
            webhook_body(&critical, WebhookFormat::Slack, "k", TIME),
            json!({ "text": "[critical] k: 3 ticks in a row failed\n```rpc: rpc.example\nfailures: 3```" })
        );
    }

    #[test]
    fn formats_generic_json() {
        assert_eq!(
            webhook_body(&low_balance(), WebhookFormat::Generic, "k", TIME),
            json!({
                "source": "k",
                "kind": "low_balance",
                "severity": "warning",
                "message": "GABC has 1.50 XLM, below 5",
                "details": { "account": "GABC", "stake": "1000" },
                "time": TIME,
            })
        );
    }

    #[test]
    fn reads_the_format() {
        assert_eq!(parse_format(Some("discord")), Some(WebhookFormat::Discord));
        assert_eq!(parse_format(Some(" Slack ")), Some(WebhookFormat::Slack));
        assert_eq!(parse_format(Some("generic")), Some(WebhookFormat::Generic));
        for default in [None, Some(""), Some("  ")] {
            assert_eq!(parse_format(default), Some(WebhookFormat::Generic));
        }
        assert_eq!(parse_format(Some("teams")), None);
        assert_eq!(parse_format(Some("dicord")), None);
    }

    /// A webhook on localhost that records each body and answers `status`.
    async fn webhook(status: u16) -> (String, Arc<Mutex<Vec<Value>>>) {
        let listener = TcpListener::bind("127.0.0.1:0").await.unwrap();
        let url = format!("http://{}/hook", listener.local_addr().unwrap());
        let bodies = Arc::new(Mutex::new(Vec::new()));
        let seen = bodies.clone();
        tokio::spawn(async move {
            loop {
                let Ok((mut stream, _)) = listener.accept().await else {
                    return;
                };
                let mut request = Vec::new();
                let mut chunk = [0u8; 4096];
                // Read the headers, then the body its content-length gives.
                let body = loop {
                    let n = stream.read(&mut chunk).await.unwrap_or(0);
                    if n == 0 {
                        break None;
                    }
                    request.extend_from_slice(&chunk[..n]);
                    let text = String::from_utf8_lossy(&request).to_string();
                    let Some(end) = text.find("\r\n\r\n") else {
                        continue;
                    };
                    let length = text[..end]
                        .lines()
                        .find_map(|l| {
                            l.to_ascii_lowercase()
                                .strip_prefix("content-length:")
                                .map(|v| v.trim().parse::<usize>().unwrap_or(0))
                        })
                        .unwrap_or(0);
                    if request.len() >= end + 4 + length {
                        break Some(request[end + 4..end + 4 + length].to_vec());
                    }
                };
                if let Some(body) = body {
                    seen.lock()
                        .unwrap()
                        .push(serde_json::from_slice(&body).unwrap());
                }
                let reply = format!(
                    "HTTP/1.1 {status} X\r\ncontent-length: 0\r\nconnection: close\r\n\r\n"
                );
                let _ = stream.write_all(reply.as_bytes()).await;
            }
        });
        (url, bodies)
    }

    #[tokio::test]
    async fn fires_once_per_cooldown_per_key() {
        let (url, bodies) = webhook(204).await;
        let logger = Logger::new(LogFormat::Text);
        let mut alerts = Alerter::new(&url, WebhookFormat::Generic, 60_000, "k".into());
        let alert = low_balance();

        assert!(
            alerts
                .notify(&alert, Some("low_balance:GABC"), 1_000, logger)
                .await
        );
        // Within the cooldown: held back.
        assert!(
            !alerts
                .notify(&alert, Some("low_balance:GABC"), 60_999, logger)
                .await
        );
        // Another key has its own cooldown.
        assert!(
            alerts
                .notify(&alert, Some("low_balance:GDEF"), 2_000, logger)
                .await
        );
        // Once the cooldown is over it fires again.
        assert!(
            alerts
                .notify(&alert, Some("low_balance:GABC"), 61_000, logger)
                .await
        );
        // Cleared once the problem is fixed, it can fire right away.
        alerts.clear("low_balance:GABC");
        assert!(
            alerts
                .notify(&alert, Some("low_balance:GABC"), 61_001, logger)
                .await
        );
        // Without a key, the kind is the key.
        assert!(alerts.notify(&alert, None, 61_002, logger).await);
        assert!(!alerts.notify(&alert, None, 61_003, logger).await);

        assert_eq!(alerts.sent, 5);
        let bodies = bodies.lock().unwrap();
        assert_eq!(bodies.len(), 5);
        assert_eq!(bodies[0]["kind"], "low_balance");
        assert_eq!(bodies[0]["time"], "1970-01-01T00:00:01.000Z");
    }

    #[tokio::test]
    async fn a_failing_webhook_is_not_an_error() {
        let (url, bodies) = webhook(500).await;
        let logger = Logger::new(LogFormat::Text);
        let mut alerts = Alerter::new(&url, WebhookFormat::Slack, 60_000, "k".into());
        assert!(!alerts.notify(&low_balance(), None, 1_000, logger).await);
        assert_eq!(alerts.sent, 0);
        assert_eq!(bodies.lock().unwrap().len(), 1);
    }

    #[tokio::test]
    async fn does_nothing_without_a_url() {
        let logger = Logger::new(LogFormat::Text);
        let mut alerts = Alerter::new(" ", WebhookFormat::Generic, 0, "k".into());
        assert!(!alerts.enabled());
        assert!(!alerts.notify(&low_balance(), None, 1_000, logger).await);
    }
}
