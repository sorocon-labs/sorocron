//! SoroCron keeper in Rust: an alternative to the TypeScript keeper for
//! operators who prefer Rust services. Configured with the same environment
//! variables.
//!
//!   cargo run --release              run until Ctrl+C or SIGTERM
//!   cargo run --release -- --once    one pass
//!   cargo run --release -- --dry-run simulate only, never send
//!
//! It reads every job once and follows the registry's events from there
//! (`job_index`), so each tick picks the due jobs locally. A `--once` pass, or
//! an RPC server without events, pages through `due_jobs` instead (one call
//! per `max_get_jobs_limit` ids; `is_due` per job on registries without it).
//! It runs the due jobs in `execute_batch` transactions of up to `BATCH_SIZE`.
//! Each batch is simulated first and only sent when something in it runs
//! and, for jobs paid in XLM, the fees cover the network cost. With
//! `METRICS_PORT` set it serves Prometheus metrics on `/metrics` and a
//! liveness probe on `/healthz`, with the TypeScript keeper's metric names.
//! The inclusion fee bid follows recent network fees (`fees`), and with
//! several `STELLAR_RPC_URLS` the keeper fails over between them
//! (`endpoints`). With `CHANNEL_SECRET_KEYS`, batches go out in parallel,
//! one per channel account, while the keeper signs only its authorization.
//! Every few ticks it checks the keeper's and channels' XLM balances, and
//! with `ALERT_WEBHOOK_URL` it posts the TypeScript keeper's alerts
//! (`alerts`). It restores archived state a batch needs when that costs at
//! most `MAX_RESTORE_FEE_STROOPS`, and with `TOPUP_STAKE_TO_XLM` it stakes
//! back up to that amount before each tick (`topup`); a dry run does neither.

mod alerts;
mod cli;
mod config;
mod endpoints;
mod fees;
mod job_index;
mod metrics;
mod registry;
mod topup;
mod tx;

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use alerts::{Alert, AlertKind, Alerter, Severity};
use config::{address, Config, LogFormat};
use ed25519_dalek::SigningKey;
use endpoints::{endpoint_label, Endpoints};
use fees::{is_fee_related, FeeStrategy};
use futures_util::stream::{FuturesUnordered, StreamExt};
use metrics::Metrics;
use registry::{batches, halves, BatchOutcome, Registry, RestorePlan, Settings, Standing};
use serde_json::json;
use stellar_rpc_client::Client;
use topup::{format_xlm, plan_top_up, TopUp};

/// Balances (and, with alerts on, the keeper's stake) are checked on the
/// first tick and then every this many ticks.
const ACCOUNT_CHECK_TICKS: u64 = 10;

/// Consecutive failed ticks before the RPC is reported down.
const RPC_DOWN_AFTER: u32 = 3;

/// Consecutive ticks where every send failed before that is reported.
const RUNS_FAILING_AFTER: u32 = 3;

#[derive(Clone, Copy, Debug)]
struct Logger {
    format: LogFormat,
}

impl Logger {
    fn new(format: LogFormat) -> Self {
        Self { format }
    }

    fn info(&self, message: impl AsRef<str>) {
        println!(
            "{}",
            format_log_line(self.format, "info", message.as_ref(), SystemTime::now())
        );
    }

    fn warn(&self, message: impl AsRef<str>) {
        println!(
            "{}",
            format_log_line(self.format, "warn", message.as_ref(), SystemTime::now())
        );
    }

    fn error(&self, message: impl AsRef<str>) {
        eprintln!(
            "{}",
            format_log_line(self.format, "error", message.as_ref(), SystemTime::now())
        );
    }

    /// The tick's one summary line.
    fn tick(&self, s: &TickSummary, duration: Duration) {
        println!("{}", tick_line(self.format, s, duration, SystemTime::now()));
    }
}

/// Formats a `SystemTime` as UTC ISO-8601 (`YYYY-MM-DDTHH:MM:SS.mmmZ`), matching
/// the TypeScript keeper's `Date#toISOString`.
fn format_iso8601_utc(now: SystemTime) -> String {
    let dur = now.duration_since(UNIX_EPOCH).unwrap_or_default();
    let total_secs = dur.as_secs();
    let millis = dur.subsec_millis();
    let days = (total_secs / 86_400) as i64;
    let secs_of_day = total_secs % 86_400;
    let hour = secs_of_day / 3_600;
    let minute = (secs_of_day % 3_600) / 60;
    let second = secs_of_day % 60;

    // Howard Hinnant's civil-from-days algorithm (days since 1970-01-01).
    let z = days + 719_468;
    let era = if z >= 0 { z } else { z - 146_096 } / 146_097;
    let doe = (z - era * 146_097) as u64;
    let yoe = (doe - doe / 1_460 + doe / 36_524 - doe / 146_096) / 365;
    let mut year = yoe as i64 + era * 400;
    let doy = doe - (365 * yoe + yoe / 4 - yoe / 100);
    let mp = (5 * doy + 2) / 153;
    let day = doy - (153 * mp + 2) / 5 + 1;
    let month = if mp < 10 { mp + 3 } else { mp - 9 };
    if month <= 2 {
        year += 1;
    }

    format!("{year:04}-{month:02}-{day:02}T{hour:02}:{minute:02}:{second:02}.{millis:03}Z")
}

fn format_log_line(format: LogFormat, level: &str, message: &str, now: SystemTime) -> String {
    match format {
        LogFormat::Json => serde_json::json!({
            "time": format_iso8601_utc(now),
            "level": level,
            "msg": message,
        })
        .to_string(),
        LogFormat::Text => {
            let secs = now
                .duration_since(UNIX_EPOCH)
                .map(|d| d.as_secs())
                .unwrap_or(0);
            if level == "info" {
                format!("[{secs}] {message}")
            } else {
                format!("[{secs}] {} {message}", level.to_ascii_uppercase())
            }
        }
    }
}

/// The one summary line each tick logs, the same as the TypeScript keeper's:
/// a sentence in text logs, and in JSON `msg: "tick"` with the counts as
/// fields, so log pipelines needn't parse the sentence.
fn tick_line(format: LogFormat, s: &TickSummary, duration: Duration, now: SystemTime) -> String {
    match format {
        LogFormat::Json => json!({
            "time": format_iso8601_utc(now),
            "level": "info",
            "msg": "tick",
            "due": s.due,
            "executed": s.executed,
            "skipped": s.skipped,
            "unprofitable": s.unprofitable,
            "failed": s.failed,
            "durationMs": duration.as_millis() as u64,
        })
        .to_string(),
        LogFormat::Text => format_log_line(
            LogFormat::Text,
            "info",
            &format!(
                "tick: {} due, {} executed, {} skipped, {} unprofitable, {} failed in {:.1}s",
                s.due,
                s.executed,
                s.skipped,
                s.unprofitable,
                s.failed,
                duration.as_secs_f64()
            ),
            now,
        ),
    }
}

/// What one tick did. Every due job lands in exactly one outcome.
#[derive(Default, Debug, PartialEq)]
struct TickSummary {
    due: u64,
    batches: u64,
    executed: u64,
    skipped: u64,
    unprofitable: u64,
    failed: u64,
    /// Fees earned by executed jobs, in stroops.
    earned: i128,
    /// Due jobs set aside after stopping their batch (counted in `skipped` too).
    quarantined: u64,
    /// Archived-state restores sent, and their resource fees in stroops.
    restores: u64,
    restore_fees: i128,
}

/// Jobs set aside for a while after stopping their batch on their own (a
/// budget-exhausting target, a request for the keeper's authorization), so
/// one bad job can't block every batch it lands in.
#[derive(Default)]
struct Quarantine {
    until: HashMap<u64, u64>,
    tick: u64,
}

impl Quarantine {
    const TICKS: u64 = 30;

    fn next(&mut self) {
        self.tick += 1;
        let tick = self.tick;
        self.until.retain(|_, until| *until > tick);
    }
}

/// Where a tick finds its due jobs: the event index when there is one, or
/// the registry itself.
struct Finder {
    /// `None` for a `--once` pass, which would build the index to use it once.
    index: Option<job_index::Follower>,
}

impl Finder {
    async fn due(
        &mut self,
        registry: &Registry,
        settings: &Settings,
        logger: Logger,
    ) -> Result<Vec<u64>, tx::Error> {
        if let Some(index) = &mut self.index {
            if let Some(due) = index.due(registry, |line| logger.info(line)).await {
                // As `due_jobs` answers while the registry is paused.
                return Ok(if settings.halted { vec![] } else { due });
            }
        }
        let scanned = async { find_due(registry, registry.job_count().await?).await }.await;
        if let (Err(_), Some(index)) = (&scanned, &mut self.index) {
            index.retry_soon();
        }
        scanned
    }
}

/// The due job ids among `0..count`, in id order. Pages through
/// `due_jobs` (one simulation per `max_get_jobs_limit` ids, so 3 for 120
/// jobs) instead of one `is_due` simulation per job; falls back to `is_due`
/// per job when the registry has no `limits`.
async fn find_due(registry: &Registry, count: u64) -> Result<Vec<u64>, tx::Error> {
    let mut due = Vec::new();
    if count == 0 {
        return Ok(due);
    }
    let Some(page) = registry.due_page_size().await? else {
        for job_id in 0..count {
            if registry.is_due(job_id).await? {
                due.push(job_id);
            }
        }
        return Ok(due);
    };
    let mut start = 0;
    while start < count {
        due.extend(registry.due_jobs(start, page).await?);
        start = start.saturating_add(u64::from(page));
    }
    Ok(due)
}

/// One pass: finds the due jobs and runs them in batches. Each source (the
/// keeper, or each channel account) has at most one batch in flight, so
/// with N channels N batches go out at once and no account ever reuses a
/// sequence number.
async fn tick(
    registry: &Registry,
    finder: &mut Finder,
    sources: &[SigningKey],
    settings: &Settings,
    fees: &mut FeeStrategy,
    quarantine: &mut Quarantine,
    logger: Logger,
) -> Result<TickSummary, tx::Error> {
    let mut summary = TickSummary::default();
    quarantine.next();
    let mut due = finder.due(registry, settings, logger).await?;
    summary.due = due.len() as u64;
    let waiting = due.len();
    due.retain(|id| !quarantine.until.contains_key(id));
    summary.quarantined = (waiting - due.len()) as u64;
    summary.skipped = summary.quarantined;

    let mut queue: VecDeque<Vec<u64>> = batches(&due, registry.batch_size()).into();
    // Batches already restored this tick: a second restore request means the
    // restore didn't help, so the batch isn't restored again.
    let mut restored: HashSet<Vec<u64>> = HashSet::new();
    let mut free: Vec<&SigningKey> = sources.iter().rev().collect();
    let mut running = FuturesUnordered::new();
    loop {
        // Hand every free source a batch, then handle whichever finishes
        // first; its outcome may queue more work (halves, single jobs).
        while !free.is_empty() {
            let Some(batch) = queue.pop_front() else {
                break;
            };
            let source = free.pop().expect("checked above");
            let bid = fees.current();
            running.push(async move {
                let outcome = registry
                    .execute_batch(source, &batch, settings.fee_is_native, bid)
                    .await;
                (source, batch, outcome)
            });
        }
        let Some((source, batch, mut outcome)) = running.next().await else {
            break;
        };
        free.push(source);
        let label = format!("jobs {}", join(&batch));
        let size = batch.len() as u64;
        // Archived state: restore it when that's allowed and simulate the
        // batch again, or treat the batch like any other that can't run.
        // The restore goes out from the batch's own source, which gets no
        // other batch until this one is handled.
        if let Ok(BatchOutcome::NeedsRestore(restore)) = &outcome {
            let restore = restore.clone();
            let plan = if restored.contains(&batch) {
                RestorePlan::Refuse(format!(
                    "archived state still needs a restore (~{} stroops) after restoring it",
                    restore.fee
                ))
            } else {
                registry.plan_restore(restore.fee)
            };
            match plan {
                RestorePlan::Refuse(reason) => outcome = Ok(BatchOutcome::JobProblem(reason)),
                RestorePlan::DryRun(reason) => outcome = Ok(BatchOutcome::Skipped(reason)),
                RestorePlan::Send => match registry.restore(source, &restore, fees.current()).await
                {
                    Ok(hash) => {
                        summary.restores += 1;
                        summary.restore_fees += i128::from(restore.fee);
                        logger.info(format!(
                            "{label}: restored archived state for ~{} stroops {hash}",
                            restore.fee
                        ));
                        restored.insert(batch.clone());
                        queue.push_front(batch);
                        continue;
                    }
                    // As in the TypeScript keeper: the jobs never ran, so
                    // they count as skipped, and the next tick tries again.
                    Err(err) => {
                        outcome = Ok(BatchOutcome::Skipped(format!("restore failed: {err}")))
                    }
                },
            }
        }
        match outcome {
            // Find the job: retry the batch's jobs one by one.
            Ok(BatchOutcome::JobProblem(_)) if batch.len() > 1 => {
                queue.extend(batch.iter().map(|id| vec![*id]));
            }
            Ok(BatchOutcome::JobProblem(reason)) => {
                quarantine
                    .until
                    .insert(batch[0], quarantine.tick + Quarantine::TICKS);
                summary.quarantined += 1;
                summary.skipped += 1;
                logger.warn(format!("job {}: set aside ({reason})", batch[0]));
            }
            Ok(BatchOutcome::Executed { ran, earned, hash }) => {
                fees.reset();
                summary.batches += 1;
                summary.executed += ran.len() as u64;
                summary.skipped += size - ran.len() as u64;
                summary.earned += earned;
                logger.info(format!("executed {} {hash}", join(&ran)));
            }
            Ok(BatchOutcome::Simulated(ran)) => {
                summary.executed += ran.len() as u64;
                summary.skipped += size - ran.len() as u64;
                logger.info(format!("would execute {} (dry run)", join(&ran)));
            }
            Ok(BatchOutcome::Skipped(reason)) => {
                summary.skipped += size;
                logger.info(format!("{label}: skipped ({reason})"));
            }
            // One expensive job can sink the batch: try what runs in halves.
            Ok(BatchOutcome::Unprofitable { ran, .. }) if ran.len() > 1 => {
                summary.skipped += size - ran.len() as u64;
                let (first, second) = halves(&ran);
                queue.push_front(second);
                queue.push_front(first);
            }
            Ok(BatchOutcome::Unprofitable { ran, earned, cost }) => {
                summary.unprofitable += ran.len() as u64;
                summary.skipped += size - ran.len() as u64;
                logger.warn(format!(
                    "{label}: unprofitable (earns {earned}, costs ~{cost} stroops)"
                ));
            }
            // Another keeper may have run them first; that's expected. A
            // low bid or a timeout raises the bid for the next batch.
            Ok(BatchOutcome::SendFailed(err)) => {
                let bid = fees.current();
                if is_fee_related(&err) {
                    fees.escalate();
                }
                summary.failed += size;
                let raised = match fees.current() {
                    next if next > bid => format!("; bidding {next} stroops next"),
                    _ => String::new(),
                };
                logger.warn(format!("{label}: send failed ({err}){raised}"));
            }
            // Handled above; only reachable if that changes.
            Ok(BatchOutcome::NeedsRestore(restore)) => {
                summary.skipped += size;
                logger.info(format!(
                    "{label}: skipped (needs a restore, ~{} stroops)",
                    restore.fee
                ));
            }
            Err(err) => {
                summary.failed += size;
                logger.warn(format!("{label}: failed ({err})"));
            }
        }
    }
    Ok(summary)
}

/// Stakes up to `TOPUP_STAKE_TO_XLM` whenever the keeper holds less, as the
/// TypeScript keeper does. A failure is logged and never stops the keeper;
/// while unbonding nothing is staked, since the registry would refuse it.
async fn top_up_stake(registry: &Registry, target: i128, inclusion_fee: u32, logger: Logger) {
    let keeper = match registry.get_keeper().await {
        Ok(keeper) => keeper,
        Err(err) => {
            logger.warn(format!("stake top-up failed: {err}"));
            return;
        }
    };
    let TopUp::Stake(amount) = plan_top_up(keeper.as_ref(), target) else {
        return;
    };
    match registry.stake(amount, inclusion_fee).await {
        Ok(stake) => logger.info(format!(
            "topped up stake by {} XLM to {} XLM",
            format_xlm(amount),
            format_xlm(stake)
        )),
        Err(err) => logger.warn(format!("stake top-up failed: {err}")),
    }
}

fn join(ids: &[u64]) -> String {
    ids.iter().map(u64::to_string).collect::<Vec<_>>().join(",")
}

fn record(metrics: &Metrics, s: &TickSummary, duration: Duration) {
    metrics.inc(
        "sorocron_keeper_ticks_total",
        "Completed polling passes",
        &[],
        1.0,
    );
    metrics.set(
        "sorocron_keeper_tick_duration_seconds",
        "Duration of the last tick",
        duration.as_secs_f64(),
    );
    metrics.set(
        "sorocron_keeper_last_tick_timestamp_seconds",
        "Unix time of the last completed tick",
        metrics::now_ms() as f64 / 1000.0,
    );
    metrics.set(
        "sorocron_keeper_jobs_due",
        "Jobs that looked due in the last tick",
        s.due as f64,
    );
    metrics.set(
        "sorocron_keeper_jobs_quarantined",
        "Due jobs set aside after failing on their own",
        s.quarantined as f64,
    );
    metrics.inc(
        "sorocron_keeper_batches_total",
        "execute_batch transactions sent",
        &[],
        s.batches as f64,
    );
    let help = "Due jobs by outcome";
    for (outcome, n) in [
        ("executed", s.executed),
        ("skipped", s.skipped),
        ("unprofitable", s.unprofitable),
        ("failed", s.failed),
    ] {
        metrics.inc(
            "sorocron_keeper_jobs_total",
            help,
            &[("outcome", outcome)],
            n as f64,
        );
    }
    metrics.inc(
        "sorocron_keeper_fees_earned_stroops_total",
        "Fees earned from executed jobs",
        &[],
        s.earned as f64,
    );
    metrics.inc(
        "sorocron_keeper_restores_total",
        "Archived-state restores sent before executing",
        &[],
        s.restores as f64,
    );
    metrics.inc(
        "sorocron_keeper_restore_fees_stroops_total",
        "Resource fees of archived-state restores",
        &[],
        s.restore_fees as f64,
    );
}

/// The index's size and cost, while it is in use.
fn record_index(metrics: &Metrics, finder: &Finder) {
    let Some((jobs, calls)) = finder.index.as_ref().and_then(|i| i.stats()) else {
        return;
    };
    metrics.set(
        "sorocron_keeper_jobs_indexed",
        "Live jobs in the keeper's index",
        jobs as f64,
    );
    metrics.set(
        "sorocron_keeper_rpc_calls_last_sync",
        "RPC calls the last index sync made",
        calls as f64,
    );
}

/// The warning to log and the alert to send for an account holding
/// `balance` stroops, or `None` when it has at least `min`.
fn balance_alert(account: &str, balance: i64, min: i128) -> Option<(String, Alert)> {
    if balance as i128 >= min {
        return None;
    }
    let xlm = format!("{:.2}", balance as f64 / 10_000_000.0);
    Some((
        format!("{account} is low on XLM ({xlm}); fund it or sends will fail"),
        Alert {
            kind: AlertKind::LowBalance,
            severity: Severity::Warning,
            message: format!("{account} has {xlm} XLM, below {}", xlm_amount(min)),
            details: vec![("account", json!(account))],
        },
    ))
}

/// Stroops as a plain amount of XLM: `50000000` is `5`, `25000000` is `2.5`.
fn xlm_amount(stroops: i128) -> String {
    let whole = stroops / 10_000_000;
    let fraction = (stroops % 10_000_000).abs();
    if fraction == 0 {
        return whole.to_string();
    }
    let digits = format!("{fraction:07}");
    format!("{whole}.{}", digits.trim_end_matches('0'))
}

/// The alert for the keeper's standing: ineligible to execute, or within
/// 10% of the minimum stake so raising the minimum would disqualify it.
fn stake_alert(standing: Option<&Standing>, min_stake: i128) -> Option<Alert> {
    match standing {
        Some(s) if s.eligible => (s.stake < min_stake * 11 / 10).then(|| Alert {
            kind: AlertKind::LowStake,
            severity: Severity::Warning,
            message: "stake is within 10% of the minimum; raising the minimum could make the keeper ineligible".into(),
            details: vec![
                ("stake", json!(s.stake.to_string())),
                ("minStake", json!(min_stake.to_string())),
            ],
        }),
        other => Some(Alert {
            kind: AlertKind::KeeperIneligible,
            severity: Severity::Critical,
            message: "the keeper can no longer execute jobs".into(),
            details: vec![
                ("stake", json!(other.map_or(0, |s| s.stake).to_string())),
                ("minStake", json!(min_stake.to_string())),
                ("slashed", json!(other.map_or(0, |s| s.slashed).to_string())),
            ],
        }),
    }
}

/// Ticks in a row where sends failed and nothing executed.
fn next_failed_sends(previous: u32, s: &TickSummary) -> u32 {
    if s.failed > 0 && s.executed == 0 {
        previous + 1
    } else {
        0
    }
}

fn runs_failing_alert(failed_sends: u32, last_failed: u64, fee_bid: u32) -> Alert {
    Alert {
        kind: AlertKind::RunsFailing,
        severity: Severity::Warning,
        message: format!("every send has failed for {failed_sends} ticks in a row"),
        details: vec![
            ("lastFailed", json!(last_failed)),
            ("feeBid", json!(fee_bid)),
        ],
    }
}

/// `connected` is the endpoint the failed tick used.
fn rpc_down_alert(
    failed_ticks: u32,
    endpoints: &Endpoints,
    connected: usize,
    failover: bool,
    error: &str,
) -> Alert {
    Alert {
        kind: AlertKind::RpcDown,
        severity: Severity::Critical,
        message: if failover && !endpoints.any_healthy() {
            format!("every RPC endpoint is failing ({failed_ticks} ticks in a row)")
        } else {
            format!("{failed_ticks} ticks in a row failed")
        },
        details: vec![
            (
                "rpc",
                json!(endpoint_label(&endpoints.all()[connected].url)),
            ),
            (
                "endpoints",
                json!(endpoints
                    .all()
                    .iter()
                    .map(|e| format!(
                        "{}: {}",
                        endpoint_label(&e.url),
                        if e.up { "up" } else { "down" }
                    ))
                    .collect::<Vec<_>>()
                    .join(", ")),
            ),
            ("error", json!(error)),
        ],
    }
}

/// Exports each account's XLM balance, and warns (and alerts) for any below
/// `MIN_BALANCE_XLM`: a keeper that can't pay network fees stops executing
/// without any simulation failing first.
async fn check_accounts(
    registry: &Registry,
    accounts: &[String],
    min_balance: i128,
    metrics: &Metrics,
    alerts: &mut Alerter,
    logger: Logger,
) {
    for account in accounts {
        match registry.native_balance(account).await {
            Ok(balance) => {
                metrics.set_labeled(
                    "sorocron_keeper_balance_stroops",
                    "Native XLM balance of keeper and channel accounts",
                    &[("account", account)],
                    balance as f64,
                );
                let key = format!("low_balance:{account}");
                match balance_alert(account, balance, min_balance) {
                    Some((warning, alert)) => {
                        logger.warn(warning);
                        alerts
                            .notify(&alert, Some(&key), metrics::now_ms(), logger)
                            .await;
                    }
                    None => alerts.clear(&key),
                }
            }
            Err(e) => logger.warn(format!("could not check {account}'s balance: {e}")),
        }
    }
}

/// Alerts when the keeper is close to, or below, the registry minimum.
async fn check_stake(registry: &Registry, min_stake: i128, alerts: &mut Alerter, logger: Logger) {
    match registry.keeper_standing().await {
        Ok(standing) => {
            if let Some(alert) = stake_alert(standing.as_ref(), min_stake) {
                alerts.notify(&alert, None, metrics::now_ms(), logger).await;
            }
        }
        Err(e) => logger.warn(format!("could not check the keeper's stake: {e}")),
    }
}

/// Stake, the registry minimum and unbonding time. A keeper below
/// `min_stake` or unbonding can't execute, but ticks still succeed, so
/// these gauges are what the dashboard and alerts watch.
fn record_stake_gauges(metrics: &Metrics, keeper: Option<&topup::KeeperStake>, min_stake: i128) {
    let stake = keeper.map_or(0, |k| k.stake);
    let unbonding_at = keeper.and_then(|k| k.unbonding_at).unwrap_or(0);
    metrics.set(
        "sorocron_keeper_stake_stroops",
        "Keeper's stake in stroops",
        stake as f64,
    );
    metrics.set(
        "sorocron_keeper_min_stake_stroops",
        "Registry minimum stake in stroops",
        min_stake as f64,
    );
    metrics.set(
        "sorocron_keeper_unbonding_at_seconds",
        "Unix time the keeper's unbonding finishes, 0 when not unbonding",
        unbonding_at as f64,
    );
}

/// Reads `get_keeper` and `config.min_stake` and exports the three gauges.
/// A failed read is logged and leaves the last values in place.
async fn record_stake(
    registry: &Registry,
    metrics: &Metrics,
    settings: &mut Settings,
    logger: Logger,
) {
    match registry.settings().await {
        Ok(latest) => *settings = latest,
        Err(e) => logger.warn(format!("could not read the registry minimum stake: {e}")),
    }
    match registry.get_keeper().await {
        Ok(keeper) => record_stake_gauges(metrics, keeper.as_ref(), settings.min_stake),
        Err(e) => logger.warn(format!("could not read the keeper's stake: {e}")),
    }
}

/// The bid the next tick starts with and its ceiling, which the
/// `SoroCronKeeperFeeBidMaxed` alert compares.
fn record_fees(metrics: &Metrics, fees: &FeeStrategy, max_inclusion_fee: u32) {
    metrics.set(
        "sorocron_keeper_inclusion_fee_stroops",
        "Current inclusion fee bid",
        fees.current() as f64,
    );
    metrics.set(
        "sorocron_keeper_max_inclusion_fee_stroops",
        "Highest inclusion fee the keeper will bid (MAX_INCLUSION_FEE)",
        max_inclusion_fee as f64,
    );
}

/// Each endpoint's state, labelled by host only (URLs can carry API keys).
fn record_endpoints(metrics: &Metrics, endpoints: &Endpoints) {
    for (index, e) in endpoints.all().iter().enumerate() {
        let label = endpoint_label(&e.url);
        let labels = [("endpoint", label.as_str())];
        metrics.set_labeled(
            "sorocron_keeper_rpc_up",
            "Whether each RPC endpoint answered its last probe",
            &labels,
            if e.up { 1.0 } else { 0.0 },
        );
        metrics.set_labeled(
            "sorocron_keeper_rpc_active",
            "1 for the RPC endpoint in use, 0 for the others",
            &labels,
            if index == endpoints.active() {
                1.0
            } else {
                0.0
            },
        );
        if let Some(ledger) = e.ledger {
            metrics.set_labeled(
                "sorocron_keeper_rpc_latest_ledger",
                "Latest ledger each RPC endpoint reported",
                &labels,
                ledger as f64,
            );
        }
    }
}

/// The signals that stop the keeper: Ctrl+C everywhere, and on Unix also
/// SIGTERM, which Docker, systemd and Kubernetes send. The handlers are
/// installed once, before the first tick, so a signal that arrives during a
/// tick is kept and stops the keeper once that tick has finished.
struct Shutdown {
    #[cfg(unix)]
    interrupt: tokio::signal::unix::Signal,
    #[cfg(unix)]
    terminate: tokio::signal::unix::Signal,
    #[cfg(windows)]
    ctrl_c: tokio::signal::windows::CtrlC,
}

impl Shutdown {
    fn listen() -> std::io::Result<Self> {
        #[cfg(unix)]
        {
            use tokio::signal::unix::{signal, SignalKind};
            Ok(Shutdown {
                interrupt: signal(SignalKind::interrupt())?,
                terminate: signal(SignalKind::terminate())?,
            })
        }
        #[cfg(windows)]
        {
            Ok(Shutdown {
                ctrl_c: tokio::signal::windows::ctrl_c()?,
            })
        }
    }

    /// Waits for the next signal and names it.
    async fn recv(&mut self) -> &'static str {
        #[cfg(unix)]
        {
            tokio::select! {
                _ = self.interrupt.recv() => "SIGINT",
                _ = self.terminate.recv() => "SIGTERM",
            }
        }
        #[cfg(windows)]
        {
            self.ctrl_c.recv().await;
            "Ctrl+C"
        }
    }
}

#[tokio::main]
async fn main() -> std::process::ExitCode {
    let args: Vec<String> = std::env::args().collect();
    // Unknown flags stop here, before any RPC call or signing (#319).
    match cli::parse_args(args.get(1..).unwrap_or_default()) {
        Ok(cli::Command::Help) => {
            print!("{}", cli::usage());
            return std::process::ExitCode::SUCCESS;
        }
        Ok(cli::Command::Run { .. }) => {}
        Err(message) => {
            eprintln!(
                "{message}
Run sorocron-keeper --help for usage."
            );
            return std::process::ExitCode::from(2);
        }
    }
    let config = match Config::from_env(&args) {
        Ok(c) => c,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    let (once, interval, network, dry_run) = (
        config.once,
        config.poll_interval,
        config.network.clone(),
        config.dry_run,
    );
    let (batch_size, metrics_port, log_format) =
        (config.batch_size, config.metrics_port, config.log_format);
    let keeper = address(&config.keeper);
    // Batches go out from each channel account, or from the keeper itself.
    let sources: Vec<SigningKey> = if config.channels.is_empty() {
        vec![config.keeper.clone()]
    } else {
        config.channels.clone()
    };
    // Balances worth checking: a stand-in dry-run key has no account.
    let accounts: Vec<String> = (!config.stand_in_key)
        .then(|| keeper.clone())
        .into_iter()
        .chain(config.channels.iter().map(address))
        .collect();
    let min_balance = config.min_balance;
    let channel_count = config.channels.len();
    let mut alerts = Alerter::new(
        &config.alert_webhook_url,
        config.alert_format,
        config.alert_cooldown_ms,
        format!("keeper {}… on {network}", &keeper[..6]),
    );
    let (top_up_stake_to, resync_every) = (config.top_up_stake_to, config.resync_every);
    let (fixed_fee, fee_percentile, max_inclusion_fee) = (
        config.inclusion_fee,
        config.fee_percentile,
        config.max_inclusion_fee,
    );
    let new_fees = || FeeStrategy::new(fee_percentile, max_inclusion_fee, fixed_fee);
    let logger = Logger::new(log_format);

    let Some(mut endpoints) = Endpoints::new(&config.rpc_urls, endpoints::Options::default())
    else {
        eprintln!("Set STELLAR_RPC_URL (or STELLAR_RPC_URLS)");
        std::process::exit(1);
    };
    let clients: Vec<Client> = match endpoints
        .all()
        .iter()
        .map(|e| Client::new(&e.url).map_err(|err| err.to_string()))
        .collect::<Result<_, _>>()
    {
        Ok(clients) => clients,
        Err(e) => {
            eprintln!("{e}");
            std::process::exit(1);
        }
    };
    let failover = clients.len() > 1;
    if failover {
        endpoints::probe(&mut endpoints, &clients, endpoints::PROBE_TIMEOUT).await;
        endpoints.choose();
    }
    let mut registry = Registry::new(config, clients[endpoints.active()].clone());

    let metrics = Arc::new(Metrics::default());
    if metrics_port != 0 {
        let stale_after = Duration::max(3 * interval, Duration::from_secs(60));
        match tokio::net::TcpListener::bind(("0.0.0.0", metrics_port)).await {
            Ok(listener) => {
                tokio::spawn(metrics::serve(listener, metrics.clone(), stale_after));
            }
            Err(e) => {
                eprintln!("can't serve metrics on port {metrics_port}: {e}");
                std::process::exit(1);
            }
        }
    }

    let mut settings = match registry.settings().await {
        Ok(settings) => settings,
        Err(e) => {
            eprintln!("can't read the registry config: {e}");
            std::process::exit(1);
        }
    };
    logger.info(format!(
        "keeper {} on {network}, batches of {batch_size}{}{}{}{}{}",
        registry.keeper_address(),
        match channel_count {
            0 => String::new(),
            1 => " through 1 channel account".to_owned(),
            n => format!(" through {n} channel accounts"),
        },
        if failover {
            format!(
                " through {} ({} RPC endpoints)",
                endpoint_label(endpoints.active_url()),
                clients.len()
            )
        } else {
            String::new()
        },
        if metrics_port != 0 {
            format!(", metrics on :{metrics_port}")
        } else {
            String::new()
        },
        if alerts.enabled() { ", alerts on" } else { "" },
        if dry_run {
            " (dry run: nothing is sent)"
        } else {
            ""
        }
    ));

    let mut shutdown = match Shutdown::listen() {
        Ok(s) => s,
        Err(e) => {
            eprintln!("can't listen for shutdown signals: {e}");
            std::process::exit(1);
        }
    };
    let mut finder = Finder {
        index: (!once).then(|| job_index::Follower::new(resync_every)),
    };
    let mut quarantine = Quarantine::default();
    let mut fees = new_fees();
    // The endpoint `registry` talks to; probes may choose another.
    let mut connected = endpoints.active();
    let mut tick_failed = false;
    let mut ticks: u64 = 0;
    let mut failed_ticks: u32 = 0;
    let mut failed_sends: u32 = 0;
    loop {
        if failover {
            endpoints::probe(&mut endpoints, &clients, endpoints::PROBE_TIMEOUT).await;
            endpoints.choose();
            if endpoints.active() != connected {
                logger.warn(format!(
                    "switching RPC endpoint from {} to {}",
                    endpoint_label(&endpoints.all()[connected].url),
                    endpoint_label(endpoints.active_url())
                ));
                connected = endpoints.active();
                registry.use_rpc(clients[connected].clone());
                if let Some(index) = &mut finder.index {
                    index.reset();
                }
                // Bid from the new endpoint's view of the network.
                fees = new_fees();
            }
            record_endpoints(&metrics, &endpoints);
        }
        if !fees.is_fixed() {
            // Keep bidding from the last stats when this call fails.
            if let Ok(stats) = registry.fee_stats().await {
                fees.update(stats);
            }
        }
        record_fees(&metrics, &fees, max_inclusion_fee);
        if ticks.is_multiple_of(ACCOUNT_CHECK_TICKS) {
            check_accounts(
                &registry,
                &accounts,
                min_balance,
                &metrics,
                &mut alerts,
                logger,
            )
            .await;
            if alerts.enabled() && !accounts.is_empty() && accounts[0] == keeper {
                check_stake(&registry, settings.min_stake, &mut alerts, logger).await;
            }
        }
        ticks += 1;
        if top_up_stake_to > 0 && !dry_run {
            top_up_stake(&registry, top_up_stake_to, fees.current(), logger).await;
        }
        // After a top-up, so the gauges show the stake the tick runs with.
        record_stake(&registry, &metrics, &mut settings, logger).await;

        let started = Instant::now();
        match tick(
            &registry,
            &mut finder,
            &sources,
            &settings,
            &mut fees,
            &mut quarantine,
            logger,
        )
        .await
        {
            Ok(s) => {
                endpoints.record_success(connected);
                record(&metrics, &s, started.elapsed());
                record_index(&metrics, &finder);
                metrics.record_success(metrics::now_ms());
                logger.tick(&s, started.elapsed());
                failed_ticks = 0;
                alerts.clear(AlertKind::RpcDown.name());
                failed_sends = next_failed_sends(failed_sends, &s);
                if failed_sends >= RUNS_FAILING_AFTER {
                    let alert = runs_failing_alert(failed_sends, s.failed, fees.current());
                    alerts.notify(&alert, None, metrics::now_ms(), logger).await;
                }
            }
            Err(e) => {
                tick_failed = true;
                failed_ticks += 1;
                endpoints.record_failure(connected);
                metrics.inc(
                    "sorocron_keeper_tick_errors_total",
                    "Ticks that threw before finishing",
                    &[],
                    1.0,
                );
                logger.error(format!("tick failed: {e}"));
                if failover && !endpoints.any_healthy() {
                    logger.error("every RPC endpoint is failing");
                }
                if failed_ticks >= RPC_DOWN_AFTER {
                    let alert = rpc_down_alert(
                        failed_ticks,
                        &endpoints,
                        connected,
                        failover,
                        &e.to_string(),
                    );
                    alerts.notify(&alert, None, metrics::now_ms(), logger).await;
                }
            }
        }
        if once {
            break;
        }
        tokio::select! {
            _ = tokio::time::sleep(interval) => {}
            signal = shutdown.recv() => {
                logger.info(format!("shutting down ({signal})"));
                break;
            }
        }
    }
    once_exit_code(once, tick_failed)
}

/// A `--once` pass reports whether its tick failed; long-running mode exits 0
/// after a normal stop. Returning from `main` lets the standard streams flush
/// before the status is reported.
fn once_exit_code(once: bool, tick_failed: bool) -> std::process::ExitCode {
    if once && tick_failed {
        std::process::ExitCode::FAILURE
    } else {
        std::process::ExitCode::SUCCESS
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn exports_the_fee_bid_and_its_ceiling() {
        let metrics = Metrics::default();
        let mut fees = FeeStrategy::new("p70", 1_500, None);
        fees.update(
            serde_json::from_value(serde_json::json!({
                "max": "9000", "min": "100", "mode": "100",
                "p10": "100", "p20": "100", "p30": "100", "p40": "100", "p50": "100",
                "p60": "100", "p70": "700", "p80": "800", "p90": "900", "p95": "950",
                "p99": "990", "transactionCount": "10", "ledgerCount": "50",
            }))
            .unwrap(),
        );
        record_fees(&metrics, &fees, 1_500);
        let text = metrics.render();
        assert!(
            text.contains("sorocron_keeper_inclusion_fee_stroops 700\n"),
            "{text}"
        );
        assert!(
            text.contains("sorocron_keeper_max_inclusion_fee_stroops 1500\n"),
            "{text}"
        );

        // Stepped up to the highest fee seen, the bid meets its ceiling,
        // which is what the SoroCronKeeperFeeBidMaxed alert looks for.
        for _ in 0..4 {
            fees.escalate();
        }
        record_fees(&metrics, &fees, 1_500);
        assert!(metrics
            .render()
            .contains("sorocron_keeper_inclusion_fee_stroops 1500\n"));
    }

    fn stake_keeper(stake: i128, unbonding_at: Option<u64>) -> topup::KeeperStake {
        topup::KeeperStake {
            stake,
            unbonding_at,
        }
    }

    #[test]
    fn exports_stake_against_the_minimum_when_staked() {
        let metrics = Metrics::default();
        record_stake_gauges(
            &metrics,
            Some(&stake_keeper(150_000_000, None)),
            100_000_000,
        );
        let text = metrics.render();
        assert!(
            text.contains("sorocron_keeper_stake_stroops 150000000\n"),
            "{text}"
        );
        assert!(
            text.contains("sorocron_keeper_min_stake_stroops 100000000\n"),
            "{text}"
        );
        assert!(
            text.contains("sorocron_keeper_unbonding_at_seconds 0\n"),
            "{text}"
        );
    }

    #[test]
    fn exports_stake_below_the_minimum() {
        let metrics = Metrics::default();
        record_stake_gauges(&metrics, Some(&stake_keeper(40_000_000, None)), 100_000_000);
        let text = metrics.render();
        assert!(
            text.contains("sorocron_keeper_stake_stroops 40000000\n"),
            "{text}"
        );
        assert!(
            text.contains("sorocron_keeper_min_stake_stroops 100000000\n"),
            "{text}"
        );
        assert!(
            text.contains("sorocron_keeper_unbonding_at_seconds 0\n"),
            "{text}"
        );
    }

    #[test]
    fn exports_unbonding_at_and_zero_when_not_unbonding() {
        let metrics = Metrics::default();
        record_stake_gauges(
            &metrics,
            Some(&stake_keeper(150_000_000, Some(1_800_000_000))),
            100_000_000,
        );
        assert!(metrics
            .render()
            .contains("sorocron_keeper_unbonding_at_seconds 1800000000\n"));

        record_stake_gauges(
            &metrics,
            Some(&stake_keeper(150_000_000, None)),
            100_000_000,
        );
        assert!(metrics
            .render()
            .contains("sorocron_keeper_unbonding_at_seconds 0\n"));
    }

    #[test]
    fn missing_keeper_exports_zero_stake_and_not_unbonding() {
        let metrics = Metrics::default();
        record_stake_gauges(&metrics, None, 100_000_000);
        let text = metrics.render();
        assert!(text.contains("sorocron_keeper_stake_stroops 0\n"), "{text}");
        assert!(
            text.contains("sorocron_keeper_unbonding_at_seconds 0\n"),
            "{text}"
        );
    }

    #[test]
    fn exports_each_endpoint_by_host() {
        let urls = vec![
            "https://a.example/rpc/SECRET".to_string(),
            "https://b.example/rpc".to_string(),
        ];
        let mut endpoints = Endpoints::new(&urls, endpoints::Options::default()).unwrap();
        endpoints.record_probe(0, None, None);
        endpoints.record_probe(1, Some(42), Some(Duration::from_millis(30)));
        endpoints.choose();
        let metrics = Metrics::default();
        record_endpoints(&metrics, &endpoints);
        let text = metrics.render();
        for line in [
            "sorocron_keeper_rpc_up{endpoint=\"a.example\"} 0",
            "sorocron_keeper_rpc_up{endpoint=\"b.example\"} 1",
            "sorocron_keeper_rpc_active{endpoint=\"a.example\"} 0",
            "sorocron_keeper_rpc_active{endpoint=\"b.example\"} 1",
            "sorocron_keeper_rpc_latest_ledger{endpoint=\"b.example\"} 42",
        ] {
            assert!(text.contains(line), "{line} missing from\n{text}");
        }
        assert!(!text.contains("SECRET"));
        assert!(!text.contains("rpc_latest_ledger{endpoint=\"a.example\"}"));
    }

    #[test]
    fn formats_iso8601_utc_timestamps() {
        assert_eq!(format_iso8601_utc(UNIX_EPOCH), "1970-01-01T00:00:00.000Z");
        // 2024-02-29T12:34:56.789Z (leap day)
        let ts = UNIX_EPOCH + Duration::from_millis(1_709_210_096_789);
        assert_eq!(format_iso8601_utc(ts), "2024-02-29T12:34:56.789Z");
    }

    #[test]
    fn formats_text_log_lines() {
        let ts = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        assert_eq!(
            format_log_line(LogFormat::Text, "info", "tick ok", ts),
            "[1700000000] tick ok"
        );
        assert_eq!(
            format_log_line(LogFormat::Text, "warn", "low balance", ts),
            "[1700000000] WARN low balance"
        );
        assert_eq!(
            format_log_line(LogFormat::Text, "error", "tick failed", ts),
            "[1700000000] ERROR tick failed"
        );
    }

    #[test]
    fn formats_json_log_lines() {
        let ts = UNIX_EPOCH + Duration::from_millis(1_709_210_096_789);
        let line = format_log_line(LogFormat::Json, "error", "failed: \"rpc\"\nretry", ts);
        assert!(!line.contains('\n'), "JSON log must stay on a single line");
        let parsed: serde_json::Value = serde_json::from_str(&line).expect("valid JSON");
        assert_eq!(parsed["time"], "2024-02-29T12:34:56.789Z");
        assert_eq!(parsed["level"], "error");
        assert_eq!(parsed["msg"], "failed: \"rpc\"\nretry");
    }

    fn summary() -> TickSummary {
        TickSummary {
            due: 5,
            batches: 2,
            executed: 3,
            skipped: 1,
            unprofitable: 0,
            failed: 1,
            earned: 30,
            quarantined: 0,
            restores: 0,
            restore_fees: 0,
        }
    }

    #[test]
    fn logs_one_tick_line_in_text() {
        let ts = UNIX_EPOCH + Duration::from_secs(1_700_000_000);
        assert_eq!(
            tick_line(
                LogFormat::Text,
                &summary(),
                Duration::from_millis(1_740),
                ts
            ),
            "[1700000000] tick: 5 due, 3 executed, 1 skipped, 0 unprofitable, 1 failed in 1.7s"
        );
    }

    #[test]
    fn logs_one_tick_line_in_json() {
        let ts = UNIX_EPOCH + Duration::from_millis(1_709_210_096_789);
        let line = tick_line(
            LogFormat::Json,
            &summary(),
            Duration::from_millis(1_740),
            ts,
        );
        assert!(!line.contains('\n'));
        let parsed: serde_json::Value = serde_json::from_str(&line).unwrap();
        assert_eq!(
            parsed,
            json!({
                "time": "2024-02-29T12:34:56.789Z",
                "level": "info",
                "msg": "tick",
                "due": 5,
                "executed": 3,
                "skipped": 1,
                "unprofitable": 0,
                "failed": 1,
                "durationMs": 1740,
            })
        );
    }

    #[test]
    fn warns_below_the_minimum_balance() {
        let min = 50_000_000; // MIN_BALANCE_XLM=5
        assert!(balance_alert("GKEEPER", 50_000_000, min).is_none());
        assert!(balance_alert("GKEEPER", 120_000_000, min).is_none());

        let (warning, alert) = balance_alert("GKEEPER", 49_999_999, min).unwrap();
        assert_eq!(
            warning,
            "GKEEPER is low on XLM (5.00); fund it or sends will fail"
        );
        assert_eq!(alert.kind, AlertKind::LowBalance);
        assert_eq!(alert.severity, Severity::Warning);
        let (_, alert) = balance_alert("GKEEPER", 15_000_000, 25_000_000).unwrap();
        assert_eq!(alert.message, "GKEEPER has 1.50 XLM, below 2.5");
        assert_eq!(alert.details, vec![("account", json!("GKEEPER"))]);
    }

    #[test]
    fn writes_amounts_of_xlm() {
        assert_eq!(xlm_amount(50_000_000), "5");
        assert_eq!(xlm_amount(25_000_000), "2.5");
        assert_eq!(xlm_amount(1), "0.0000001");
        assert_eq!(xlm_amount(0), "0");
    }

    #[test]
    fn alerts_on_the_keepers_stake() {
        let min = 1_000;
        let standing = |stake, eligible| Standing {
            stake,
            slashed: 5,
            eligible,
        };
        assert!(stake_alert(Some(&standing(1_100, true)), min).is_none());

        let low = stake_alert(Some(&standing(1_099, true)), min).unwrap();
        assert_eq!(low.kind, AlertKind::LowStake);
        assert_eq!(low.severity, Severity::Warning);
        assert_eq!(
            low.details,
            vec![("stake", json!("1099")), ("minStake", json!("1000"))]
        );

        let out = stake_alert(Some(&standing(900, false)), min).unwrap();
        assert_eq!(out.kind, AlertKind::KeeperIneligible);
        assert_eq!(out.severity, Severity::Critical);
        assert_eq!(out.message, "the keeper can no longer execute jobs");
        assert_eq!(out.details[2], ("slashed", json!("5")));

        // A keeper that never staked can't execute either.
        let never = stake_alert(None, min).unwrap();
        assert_eq!(never.kind, AlertKind::KeeperIneligible);
        assert_eq!(never.details[0], ("stake", json!("0")));
    }

    #[test]
    fn counts_ticks_where_every_send_failed() {
        let failing = TickSummary {
            failed: 2,
            ..TickSummary::default()
        };
        let mixed = TickSummary {
            failed: 2,
            executed: 1,
            ..TickSummary::default()
        };
        let quiet = TickSummary::default();
        assert_eq!(next_failed_sends(0, &failing), 1);
        assert_eq!(next_failed_sends(2, &failing), 3);
        assert_eq!(next_failed_sends(2, &mixed), 0);
        assert_eq!(next_failed_sends(2, &quiet), 0);

        let alert = runs_failing_alert(3, 2, 700);
        assert_eq!(alert.message, "every send has failed for 3 ticks in a row");
        assert_eq!(
            alert.details,
            vec![("lastFailed", json!(2)), ("feeBid", json!(700))]
        );
    }

    #[test]
    fn reports_the_rpc_down() {
        let urls = vec![
            "https://a.example/rpc/SECRET".to_string(),
            "https://b.example/rpc".to_string(),
        ];
        let mut endpoints = Endpoints::new(&urls, endpoints::Options::default()).unwrap();
        endpoints.record_probe(0, None, None);
        endpoints.record_probe(1, Some(42), Some(Duration::from_millis(30)));
        endpoints.choose();
        let one = rpc_down_alert(
            3,
            &endpoints,
            endpoints.active(),
            false,
            "connection refused",
        );
        assert_eq!(one.kind, AlertKind::RpcDown);
        assert_eq!(one.severity, Severity::Critical);
        assert_eq!(one.message, "3 ticks in a row failed");
        assert_eq!(
            one.details,
            vec![
                ("rpc", json!("b.example")),
                ("endpoints", json!("a.example: down, b.example: up")),
                ("error", json!("connection refused")),
            ]
        );

        endpoints.record_probe(1, None, None);
        let all = rpc_down_alert(4, &endpoints, 1, true, "timeout");
        assert_eq!(
            all.message,
            "every RPC endpoint is failing (4 ticks in a row)"
        );
    }

    #[test]
    fn exports_restores_with_the_typescript_names() {
        let metrics = Metrics::default();
        let summary = TickSummary {
            restores: 2,
            restore_fees: 9_000,
            ..TickSummary::default()
        };
        record(&metrics, &summary, Duration::from_millis(5));
        let text = metrics.render();
        for line in [
            "sorocron_keeper_restores_total 2\n",
            "sorocron_keeper_restore_fees_stroops_total 9000\n",
        ] {
            assert!(text.contains(line), "{line} missing from\n{text}");
        }
    }

    #[test]
    fn once_reports_a_failed_tick() {
        assert_eq!(once_exit_code(true, true), std::process::ExitCode::FAILURE);
        assert_eq!(once_exit_code(true, false), std::process::ExitCode::SUCCESS);
        // Long-running mode exits normally even after a failed tick.
        assert_eq!(once_exit_code(false, true), std::process::ExitCode::SUCCESS);
        assert_eq!(
            once_exit_code(false, false),
            std::process::ExitCode::SUCCESS
        );
    }
}
