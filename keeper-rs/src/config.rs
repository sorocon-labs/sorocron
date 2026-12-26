//! Configuration from the environment, matching the TypeScript keeper's
//! variables so one `.env` serves both.

use std::{env, fs, path::PathBuf, time::Duration};

use ed25519_dalek::SigningKey;
use stellar_strkey::{ed25519, Contract, Strkey};

use crate::alerts::{self, WebhookFormat};
use crate::fees::{self, MIN_FEE};
use crate::topup::STROOPS_PER_XLM;

pub const TESTNET_PASSPHRASE: &str = "Test SDF Network ; September 2015";
pub const MAINNET_PASSPHRASE: &str = "Public Global Stellar Network ; September 2015";
pub const LOCAL_PASSPHRASE: &str = "Standalone Network ; February 2017";

#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub enum LogFormat {
    Text,
    Json,
}

#[derive(Debug, Clone)]
pub struct Config {
    pub network: String,
    /// RPC endpoints, most preferred first (`STELLAR_RPC_URLS`, or the one
    /// `STELLAR_RPC_URL`). Never empty, no duplicates.
    pub rpc_urls: Vec<String>,
    pub passphrase: String,
    /// Registry contract id (32 bytes).
    pub registry: [u8; 32],
    pub keeper: SigningKey,
    /// No `STELLAR_SECRET_KEY` was set: a dry run with a stand-in key, whose
    /// account doesn't exist.
    pub stand_in_key: bool,
    /// Channel accounts (`CHANNEL_SECRET_KEYS`) that pay for and sequence
    /// batches while the keeper signs its authorization, so several batches
    /// can be in flight. Empty: the keeper sends its own transactions.
    pub channels: Vec<SigningKey>,
    pub poll_interval: Duration,
    /// Fixed inclusion fee bid in stroops (`INCLUSION_FEE`). Unset, the
    /// keeper bids from recent network fees instead.
    pub inclusion_fee: Option<u32>,
    /// Percentile of recent Soroban inclusion fees to bid (`p70` by default).
    pub fee_percentile: &'static str,
    /// Highest inclusion fee the keeper bids, in stroops.
    pub max_inclusion_fee: u32,
    pub once: bool,
    /// Read every job again after this many ticks, as a safety net for the
    /// event index.
    pub resync_every: u64,
    /// Simulate everything but never send.
    pub dry_run: bool,
    /// Jobs per `execute_batch` (1-20).
    pub batch_size: usize,
    /// Skip batches whose XLM fees minus network cost are below this, in stroops.
    pub min_profit: i128,
    /// Serve `/metrics` and `/healthz` on this port; 0 turns the server off.
    pub metrics_port: u16,
    /// When fees aren't paid in XLM, skip batches costing more than this per
    /// job, in stroops. 0 sends any batch.
    pub max_cost_per_job: i128,
    /// Output format for log lines (`text` or `json`).
    pub log_format: LogFormat,
    /// Warn when the keeper or a channel holds less XLM than this, in
    /// stroops (`MIN_BALANCE_XLM`, default 5 XLM).
    pub min_balance: i128,
    /// Webhook for alerts; empty turns alerts off.
    pub alert_webhook_url: String,
    pub alert_format: WebhookFormat,
    /// Each alert repeats at most once per this many milliseconds.
    pub alert_cooldown_ms: u64,
    /// Restore archived state a batch needs when the restore's resource fee
    /// is at most this, in stroops. 0 never restores.
    pub max_restore_fee: i128,
    /// Stake to hold, in stroops: before each tick the keeper stakes up to
    /// this whenever it holds less. 0 turns top-ups off.
    pub top_up_stake_to: i128,
}

#[derive(Debug)]
pub struct ConfigError(pub String);

impl std::fmt::Display for ConfigError {
    fn fmt(&self, f: &mut std::fmt::Formatter<'_>) -> std::fmt::Result {
        f.write_str(&self.0)
    }
}

impl std::error::Error for ConfigError {}

fn err<T>(message: impl Into<String>) -> Result<T, ConfigError> {
    Err(ConfigError(message.into()))
}

/// Network passphrase and default RPC URL for a network name.
pub fn network_defaults(network: &str) -> Result<(&'static str, &'static str), ConfigError> {
    match network {
        "testnet" => Ok((TESTNET_PASSPHRASE, "https://soroban-testnet.stellar.org")),
        "mainnet" => Ok((MAINNET_PASSPHRASE, "")),
        "local" => Ok((LOCAL_PASSPHRASE, "http://localhost:8000/rpc")),
        other => err(format!(
            "STELLAR_NETWORK must be testnet, mainnet or local (got {other})"
        )),
    }
}

pub fn parse_contract(id: &str) -> Result<[u8; 32], ConfigError> {
    match Strkey::from_string(id.trim()) {
        Ok(Strkey::Contract(Contract(bytes))) => Ok(bytes),
        _ => err(format!("{id} is not a contract address (C...)")),
    }
}

pub fn parse_secret(secret: &str) -> Result<SigningKey, ConfigError> {
    match ed25519::PrivateKey::from_string(secret.trim()) {
        Ok(ed25519::PrivateKey(bytes)) => Ok(SigningKey::from_bytes(&bytes)),
        Err(_) => err("STELLAR_SECRET_KEY must be a secret key (S...)"),
    }
}

/// Shortest allowed `POLL_INTERVAL_MS`: anything faster hammers the RPC
/// server, and `0` would poll in a tight loop (#320).
pub const MIN_POLL_INTERVAL_MS: u64 = 1_000;

/// `POLL_INTERVAL_MS`: unset or empty is the 10 s default; anything else must
/// be a whole number of milliseconds, at least [`MIN_POLL_INTERVAL_MS`].
pub fn parse_poll_interval(value: Option<&str>) -> Result<u64, ConfigError> {
    let Some(raw) = value.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(10_000);
    };
    match raw.parse::<u64>() {
        Ok(ms) if ms >= MIN_POLL_INTERVAL_MS => Ok(ms),
        Ok(ms) => err(format!(
            "POLL_INTERVAL_MS must be at least {MIN_POLL_INTERVAL_MS} (got {ms})"
        )),
        Err(_) => err(format!(
            "POLL_INTERVAL_MS must be a whole number of milliseconds (got {raw})"
        )),
    }
}

/// `G...` address of a signing key.
pub fn address(key: &SigningKey) -> String {
    ed25519::PublicKey(key.verifying_key().to_bytes())
        .to_string()
        .as_str()
        .to_owned()
}

/// Reads `deployments/<network>.json` from the repository, searching up from
/// the working directory so the keeper runs from `keeper-rs/` or the root.
fn registry_from_deployments(network: &str) -> Option<String> {
    let mut dir = env::current_dir().ok()?;
    loop {
        let candidate: PathBuf = dir.join("deployments").join(format!("{network}.json"));
        if let Ok(text) = fs::read_to_string(&candidate) {
            let json: serde_json::Value = serde_json::from_str(&text).ok()?;
            return json.get("registry")?.as_str().map(str::to_owned);
        }
        if !dir.pop() {
            return None;
        }
    }
}

/// RPC endpoints from `STELLAR_RPC_URLS` (comma-separated, most preferred
/// first), or `fallback` when that is unset or empty. Without duplicates.
pub fn rpc_urls_from(list: Option<&str>, fallback: &str) -> Vec<String> {
    let mut urls: Vec<String> = Vec::new();
    let listed = list.unwrap_or("").split(',').map(str::trim);
    for url in listed.filter(|u| !u.is_empty()) {
        if !urls.iter().any(|u| u == url) {
            urls.push(url.to_owned());
        }
    }
    if urls.is_empty() && !fallback.trim().is_empty() {
        urls.push(fallback.trim().to_owned());
    }
    urls
}

/// How the keeper bids its inclusion fee.
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
pub struct FeeSettings {
    pub fixed: Option<u32>,
    pub percentile: &'static str,
    pub max: u32,
}

/// Reads `INCLUSION_FEE`, `FEE_PERCENTILE` and `MAX_INCLUSION_FEE`.
pub fn parse_fee_settings(
    inclusion_fee: Option<&str>,
    percentile: Option<&str>,
    max_inclusion_fee: Option<&str>,
) -> Result<FeeSettings, ConfigError> {
    let stroops = |name: &str, raw: Option<&str>| -> Result<Option<u32>, ConfigError> {
        match raw.map(str::trim).filter(|v| !v.is_empty()) {
            None => Ok(None),
            Some(v) => match v.parse::<u32>() {
                Ok(n) if n >= MIN_FEE => Ok(Some(n)),
                _ => err(format!(
                    "{name} must be a whole number of stroops, at least {MIN_FEE} (got {v})"
                )),
            },
        }
    };
    let fixed = stroops("INCLUSION_FEE", inclusion_fee)?;
    let max = stroops("MAX_INCLUSION_FEE", max_inclusion_fee)?.unwrap_or(fees::DEFAULT_MAX_FEE);
    if let Some(fee) = fixed.filter(|fee| *fee > max) {
        return err(format!(
            "INCLUSION_FEE ({fee}) is above MAX_INCLUSION_FEE ({max})"
        ));
    }
    Ok(FeeSettings {
        fixed,
        percentile: fees::percentile(percentile).ok_or_else(|| {
            ConfigError(format!(
                "FEE_PERCENTILE must be one of {} (got {})",
                fees::PERCENTILES.join(", "),
                percentile.unwrap_or("").trim()
            ))
        })?,
        max,
    })
}

/// Most jobs the registry runs in one `execute_batch`.
pub const MAX_BATCH_SIZE: usize = 20;

/// `BATCH_SIZE`: unset or empty is 10; anything else must be a whole number
/// from 1 to [`MAX_BATCH_SIZE`].
pub fn parse_batch_size(raw: Option<&str>) -> Result<usize, ConfigError> {
    let Some(v) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(10);
    };
    match v.parse::<usize>() {
        Ok(n) if (1..=MAX_BATCH_SIZE).contains(&n) => Ok(n),
        _ => err(format!(
            "BATCH_SIZE must be a whole number from 1 to {MAX_BATCH_SIZE} (got {v})"
        )),
    }
}

/// `RESYNC_EVERY_TICKS`: unset or empty is 360; anything else must be a whole
/// number of at least 1.
pub fn parse_resync_every(raw: Option<&str>) -> Result<u64, ConfigError> {
    let Some(v) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(360);
    };
    match v.parse::<u64>() {
        Ok(n) if n > 0 => Ok(n),
        _ => err(format!(
            "RESYNC_EVERY_TICKS must be a whole number of at least 1 (got {v})"
        )),
    }
}

/// `ALERT_FORMAT`: unset or empty is `generic`; an unknown format is an error,
/// since the webhook would reject every alert.
pub fn parse_alert_format(raw: Option<&str>) -> Result<WebhookFormat, ConfigError> {
    alerts::parse_format(raw).ok_or_else(|| {
        ConfigError(format!(
            "ALERT_FORMAT must be one of discord, slack, generic (got {})",
            raw.unwrap_or("").trim()
        ))
    })
}

/// Channel accounts from `CHANNEL_SECRET_KEYS`: comma-separated secret keys.
/// A key listed twice would have two transactions in flight on one account,
/// so it's refused.
pub fn parse_channels(raw: Option<&str>) -> Result<Vec<SigningKey>, ConfigError> {
    let mut channels: Vec<SigningKey> = Vec::new();
    for (i, secret) in raw
        .unwrap_or("")
        .split(',')
        .map(str::trim)
        .filter(|s| !s.is_empty())
        .enumerate()
    {
        let key = parse_secret(secret).map_err(|_| {
            ConfigError(format!(
                "CHANNEL_SECRET_KEYS entry {} is not a secret key (S...)",
                i + 1
            ))
        })?;
        if channels.iter().any(|c| c.to_bytes() == key.to_bytes()) {
            return err(format!("CHANNEL_SECRET_KEYS lists {} twice", address(&key)));
        }
        channels.push(key);
    }
    Ok(channels)
}

/// An amount of XLM such as `100` or `12.5`, in stroops, read exactly (no
/// floating point). Unset or empty is `default` (in stroops).
pub fn parse_xlm(name: &str, raw: Option<&str>, default: i128) -> Result<i128, ConfigError> {
    let Some(v) = raw.map(str::trim).filter(|v| !v.is_empty()) else {
        return Ok(default);
    };
    let bad = || {
        ConfigError(format!(
            "{name} must be an amount of XLM with at most 7 decimals (got {v})"
        ))
    };
    let (whole, fraction) = v.split_once('.').unwrap_or((v, ""));
    let digits = |s: &str| s.bytes().all(|b| b.is_ascii_digit());
    if (whole.is_empty() && fraction.is_empty())
        || !digits(whole)
        || !digits(fraction)
        || fraction.len() > 7
    {
        return Err(bad());
    }
    let whole: i128 = if whole.is_empty() {
        0
    } else {
        whole.parse().map_err(|_| bad())?
    };
    let fraction: i128 = format!("{fraction:0<7}").parse().map_err(|_| bad())?;
    whole
        .checked_mul(STROOPS_PER_XLM)
        .and_then(|stroops| stroops.checked_add(fraction))
        .ok_or_else(bad)
}

pub fn parse_log_format(raw: Option<&str>) -> LogFormat {
    match raw.map(str::trim) {
        Some(v) if v.eq_ignore_ascii_case("json") => LogFormat::Json,
        _ => LogFormat::Text,
    }
}

impl Config {
    pub fn from_env(args: &[String]) -> Result<Self, ConfigError> {
        let network = env::var("STELLAR_NETWORK").unwrap_or_else(|_| "testnet".into());
        let (passphrase, default_rpc) = network_defaults(&network)?;
        let rpc_url = env::var("STELLAR_RPC_URL")
            .ok()
            .filter(|s| !s.is_empty())
            .unwrap_or_else(|| default_rpc.to_owned());
        let rpc_urls = rpc_urls_from(env::var("STELLAR_RPC_URLS").ok().as_deref(), &rpc_url);
        if rpc_urls.is_empty() {
            return err("Set STELLAR_RPC_URL (or STELLAR_RPC_URLS) for mainnet");
        }
        let registry = match env::var("SOROCRON_CONTRACT_ID")
            .ok()
            .filter(|s| !s.is_empty())
        {
            Some(id) => id,
            None => registry_from_deployments(&network).ok_or_else(|| {
                ConfigError("Set SOROCRON_CONTRACT_ID or add deployments/<network>.json".into())
            })?,
        };
        let dry_run = args.iter().any(|a| a == "--dry-run");
        let secret = env::var("STELLAR_SECRET_KEY")
            .ok()
            .filter(|s| !s.is_empty());
        let stand_in_key = secret.is_none();
        let keeper = match secret {
            Some(secret) => parse_secret(&secret)?,
            // A dry run only simulates, so any key works for reading.
            None if dry_run => SigningKey::from_bytes(&[7u8; 32]),
            None => return err("Set STELLAR_SECRET_KEY (or pass --dry-run to only simulate)"),
        };
        let channels = parse_channels(env::var("CHANNEL_SECRET_KEYS").ok().as_deref())?;
        let poll_ms = parse_poll_interval(env::var("POLL_INTERVAL_MS").ok().as_deref())?;
        let fee = parse_fee_settings(
            env::var("INCLUSION_FEE").ok().as_deref(),
            env::var("FEE_PERCENTILE").ok().as_deref(),
            env::var("MAX_INCLUSION_FEE").ok().as_deref(),
        )?;
        let number = |name: &str, default: i128| -> Result<i128, ConfigError> {
            match env::var(name).ok().filter(|v| !v.is_empty()) {
                None => Ok(default),
                Some(v) => v
                    .parse()
                    .map_err(|_| ConfigError(format!("{name} must be a number (got {v})"))),
            }
        };
        let log_format = parse_log_format(env::var("LOG_FORMAT").ok().as_deref());
        let alert_cooldown_ms = number("ALERT_COOLDOWN_MS", 3_600_000)?;
        let max_restore_fee = number("MAX_RESTORE_FEE_STROOPS", 0)?;
        if max_restore_fee < 0 {
            return err(format!(
                "MAX_RESTORE_FEE_STROOPS can't be negative (got {max_restore_fee})"
            ));
        }
        Ok(Config {
            network,
            rpc_urls,
            passphrase: passphrase.to_owned(),
            registry: parse_contract(&registry)?,
            keeper,
            stand_in_key,
            channels,
            poll_interval: Duration::from_millis(poll_ms),
            inclusion_fee: fee.fixed,
            fee_percentile: fee.percentile,
            max_inclusion_fee: fee.max,
            once: args.iter().any(|a| a == "--once"),
            resync_every: parse_resync_every(env::var("RESYNC_EVERY_TICKS").ok().as_deref())?,
            dry_run,
            batch_size: parse_batch_size(env::var("BATCH_SIZE").ok().as_deref())?,
            min_profit: number("MIN_PROFIT_STROOPS", 0)?,
            metrics_port: u16::try_from(number("METRICS_PORT", 0)?)
                .map_err(|_| ConfigError("METRICS_PORT must be a port number".into()))?,
            max_cost_per_job: number("MAX_COST_PER_JOB_STROOPS", 10_000_000)?,
            log_format,
            min_balance: parse_xlm(
                "MIN_BALANCE_XLM",
                env::var("MIN_BALANCE_XLM").ok().as_deref(),
                5 * STROOPS_PER_XLM,
            )?,
            alert_webhook_url: env::var("ALERT_WEBHOOK_URL").unwrap_or_default(),
            alert_format: parse_alert_format(env::var("ALERT_FORMAT").ok().as_deref())?,
            alert_cooldown_ms: u64::try_from(alert_cooldown_ms)
                .map_err(|_| ConfigError("ALERT_COOLDOWN_MS must be a positive number".into()))?,
            max_restore_fee,
            top_up_stake_to: parse_xlm(
                "TOPUP_STAKE_TO_XLM",
                env::var("TOPUP_STAKE_TO_XLM").ok().as_deref(),
                0,
            )?,
        })
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn parses_strkeys_both_ways() {
        let key = SigningKey::from_bytes(&[1u8; 32]);
        let private = ed25519::PrivateKey([1u8; 32]);
        let secret = private.as_unredacted().to_string();
        assert_eq!(
            parse_secret(secret.as_str()).unwrap().to_bytes(),
            key.to_bytes()
        );
        assert!(address(&key).starts_with('G'));
        assert!(parse_secret(&address(&key)).is_err());

        let contract = Contract([9u8; 32]).to_string();
        assert_eq!(parse_contract(contract.as_str()).unwrap(), [9u8; 32]);
        assert!(parse_contract(&address(&key)).is_err());
    }

    #[test]
    fn knows_each_network() {
        assert_eq!(network_defaults("testnet").unwrap().0, TESTNET_PASSPHRASE);
        assert_eq!(
            network_defaults("local").unwrap().1,
            "http://localhost:8000/rpc"
        );
        assert!(network_defaults("moon").is_err());
    }

    #[test]
    fn reads_several_rpc_endpoints() {
        let (a, b, c) = (
            "https://a.example/rpc",
            "https://b.example/rpc",
            "https://c.example/rpc",
        );
        assert_eq!(rpc_urls_from(Some(&format!(" {a}, {b} ,{a},")), c), [a, b]);
        assert_eq!(rpc_urls_from(None, c), [c]);
        assert_eq!(rpc_urls_from(Some(" , "), c), [c]);
        assert!(rpc_urls_from(Some(""), "").is_empty());
    }

    #[test]
    fn reads_fee_settings() {
        let defaults = parse_fee_settings(None, None, None).unwrap();
        assert_eq!(
            defaults,
            FeeSettings {
                fixed: None,
                percentile: "p70",
                max: 100_000
            }
        );
        let set = parse_fee_settings(Some("2000"), Some("p95"), Some("50000")).unwrap();
        assert_eq!(
            set,
            FeeSettings {
                fixed: Some(2_000),
                percentile: "p95",
                max: 50_000
            }
        );
        let unknown = parse_fee_settings(None, Some("p75"), None).unwrap_err();
        assert_eq!(
            unknown.0,
            "FEE_PERCENTILE must be one of p10, p20, p30, p40, p50, p60, p70, p80, p90, p95, p99 \
             (got p75)"
        );
        assert_eq!(
            parse_fee_settings(Some(""), Some(" "), Some(" ")).unwrap(),
            defaults
        );

        for bad in ["abc", "-1", "99", "1.5"] {
            assert!(parse_fee_settings(Some(bad), None, None).is_err(), "{bad}");
            assert!(parse_fee_settings(None, None, Some(bad)).is_err(), "{bad}");
        }
        // A fixed bid can't exceed the ceiling the fee alert compares it with.
        let above = parse_fee_settings(Some("200000"), None, None).unwrap_err();
        assert!(above.0.contains("above MAX_INCLUSION_FEE"), "{above}");
    }

    #[test]
    fn reads_batch_size() {
        for default in [None, Some(""), Some("  ")] {
            assert_eq!(parse_batch_size(default).unwrap(), 10);
        }
        assert_eq!(parse_batch_size(Some("1")).unwrap(), 1);
        assert_eq!(parse_batch_size(Some(" 20 ")).unwrap(), 20);
        for bad in ["0", "21", "50", "-1", "1.5", "ten"] {
            assert_eq!(
                parse_batch_size(Some(bad)).unwrap_err().0,
                format!("BATCH_SIZE must be a whole number from 1 to 20 (got {bad})")
            );
        }
    }

    #[test]
    fn reads_alert_format() {
        assert_eq!(parse_alert_format(None).unwrap(), WebhookFormat::Generic);
        assert_eq!(
            parse_alert_format(Some("discord")).unwrap(),
            WebhookFormat::Discord
        );
        assert_eq!(
            parse_alert_format(Some("dicord")).unwrap_err().0,
            "ALERT_FORMAT must be one of discord, slack, generic (got dicord)"
        );
    }

    #[test]
    fn reads_channel_accounts() {
        let secret = |byte: u8| {
            ed25519::PrivateKey([byte; 32])
                .as_unredacted()
                .to_string()
                .as_str()
                .to_owned()
        };
        assert!(parse_channels(None).unwrap().is_empty());
        assert!(parse_channels(Some(" , ")).unwrap().is_empty());
        let two = parse_channels(Some(&format!(" {}, {} ,", secret(1), secret(2)))).unwrap();
        assert_eq!(
            two.iter().map(|k| k.to_bytes()[0]).collect::<Vec<_>>(),
            [1, 2]
        );

        let bad = parse_channels(Some(&format!("{},GABC", secret(1)))).unwrap_err();
        assert!(bad.0.contains("entry 2"), "{bad}");
        let twice = parse_channels(Some(&format!("{},{}", secret(1), secret(1)))).unwrap_err();
        assert!(twice.0.contains("twice"), "{twice}");
    }

    #[test]
    fn reads_min_balance_xlm() {
        let five = 5 * STROOPS_PER_XLM;
        assert_eq!(
            parse_xlm("MIN_BALANCE_XLM", None, five).unwrap(),
            50_000_000
        );
        assert_eq!(
            parse_xlm("MIN_BALANCE_XLM", Some(" "), five).unwrap(),
            50_000_000
        );
        assert_eq!(
            parse_xlm("MIN_BALANCE_XLM", Some("2.5"), five).unwrap(),
            25_000_000
        );
        assert_eq!(parse_xlm("MIN_BALANCE_XLM", Some("0"), five).unwrap(), 0);
        for bad in ["-1", "abc", "inf"] {
            assert!(
                parse_xlm("MIN_BALANCE_XLM", Some(bad), five).is_err(),
                "{bad}"
            );
        }
    }

    #[test]
    fn reads_xlm_amounts_exactly() {
        let xlm = |raw| parse_xlm("TOPUP_STAKE_TO_XLM", raw, 0);
        assert_eq!(xlm(None).unwrap(), 0);
        assert_eq!(xlm(Some(" ")).unwrap(), 0);
        assert_eq!(xlm(Some("100")).unwrap(), 1_000_000_000);
        assert_eq!(xlm(Some("12.5")).unwrap(), 125_000_000);
        assert_eq!(xlm(Some("0.0000001")).unwrap(), 1);
        assert_eq!(xlm(Some(".5")).unwrap(), 5_000_000);
        assert_eq!(xlm(Some("7.")).unwrap(), 70_000_000);
        for bad in ["-1", "1.00000001", "abc", ".", "1e3", "1,5"] {
            let e = xlm(Some(bad)).unwrap_err();
            assert!(e.0.contains("TOPUP_STAKE_TO_XLM"), "{bad}: {e}");
        }
    }

    #[test]
    fn parses_log_format() {
        assert_eq!(parse_log_format(None), LogFormat::Text);
        assert_eq!(parse_log_format(Some("")), LogFormat::Text);
        assert_eq!(parse_log_format(Some("text")), LogFormat::Text);
        assert_eq!(parse_log_format(Some("other")), LogFormat::Text);
        assert_eq!(parse_log_format(Some("json")), LogFormat::Json);
        assert_eq!(parse_log_format(Some(" JSON ")), LogFormat::Json);
    }
}

#[cfg(test)]
mod poll_interval_tests {
    use super::{parse_poll_interval, parse_resync_every, MIN_POLL_INTERVAL_MS};

    #[test]
    fn unset_or_empty_is_the_default() {
        assert_eq!(parse_poll_interval(None).unwrap(), 10_000);
        assert_eq!(parse_poll_interval(Some("")).unwrap(), 10_000);
        assert_eq!(parse_poll_interval(Some("  ")).unwrap(), 10_000);
    }

    #[test]
    fn valid_values() {
        assert_eq!(parse_poll_interval(Some("30000")).unwrap(), 30_000);
        assert_eq!(parse_poll_interval(Some(" 5000 ")).unwrap(), 5_000);
        assert_eq!(
            parse_poll_interval(Some("1000")).unwrap(),
            MIN_POLL_INTERVAL_MS
        );
    }

    #[test]
    fn unparsable_values_name_the_variable_and_value() {
        for raw in ["30s", "1e4", "-5", "10.5", "ten"] {
            let msg = parse_poll_interval(Some(raw)).unwrap_err().to_string();
            assert!(msg.starts_with("POLL_INTERVAL_MS"), "{msg}");
            assert!(msg.contains(&format!("(got {raw})")), "{msg}");
        }
    }

    #[test]
    fn zero_and_values_below_the_floor_are_refused() {
        for raw in ["0", "1", "999"] {
            let msg = parse_poll_interval(Some(raw)).unwrap_err().to_string();
            assert!(msg.contains("at least 1000"), "{msg}");
        }
    }

    #[test]
    fn reads_how_often_to_resync() {
        for default in [None, Some(""), Some(" ")] {
            assert_eq!(parse_resync_every(default).unwrap(), 360);
        }
        assert_eq!(parse_resync_every(Some("720")).unwrap(), 720);
        for bad in ["0", "-1", "1.5", "often"] {
            assert_eq!(
                parse_resync_every(Some(bad)).unwrap_err().0,
                format!("RESYNC_EVERY_TICKS must be a whole number of at least 1 (got {bad})")
            );
        }
    }
}
