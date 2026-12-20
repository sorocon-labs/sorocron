//! SoroCron keeper in Rust: an alternative to the TypeScript keeper for
//! operators who prefer Rust services. Configured with the same environment
//! variables.
//!
//!   cargo run --release              run until Ctrl+C or SIGTERM
//!   cargo run --release -- --once    one pass
//!   cargo run --release -- --dry-run simulate only, never send
//!
//! Each tick it reads `job_count` and checks `is_due` for every job, then
//! runs the due jobs in `execute_batch` transactions of up to `BATCH_SIZE`.
//! Each batch is simulated first and only sent when something in it runs
//! and, for jobs paid in XLM, the fees cover the network cost. With
//! `METRICS_PORT` set it serves Prometheus metrics on `/metrics` and a
//! liveness probe on `/healthz`, with the TypeScript keeper's metric names.
//! The inclusion fee bid follows recent network fees (`fees`), and with
//! several `STELLAR_RPC_URLS` the keeper fails over between them
//! (`endpoints`). It restores archived state a batch needs when that costs
//! at most `MAX_RESTORE_FEE_STROOPS`, and with `TOPUP_STAKE_TO_XLM` it stakes
//! back up to that amount before each tick (`topup`); a dry run does neither.

mod config;
mod endpoints;
mod fees;
mod metrics;
mod registry;
mod topup;
mod tx;

use std::collections::{HashMap, HashSet, VecDeque};
use std::sync::Arc;
use std::time::{Duration, Instant, SystemTime, UNIX_EPOCH};

use config::{Config, LogFormat};
use endpoints::{endpoint_label, Endpoints};
use fees::{is_fee_related, FeeStrategy};
use metrics::Metrics;
use registry::{batches, halves, BatchOutcome, Registry, RestorePlan};
use stellar_rpc_client::Client;
use topup::{format_xlm, plan_top_up, TopUp};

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

/// What one tick did. Every due job lands in exactly one outcome.
#[derive(Default, Debug, PartialEq)]
struct TickSummary {
    checked: u64,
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

async fn tick(
    registry: &Registry,
    batch_size: usize,
    fee_is_native: bool,
    fees: &mut FeeStrategy,
    quarantine: &mut Quarantine,
    logger: Logger,
) -> Result<TickSummary, tx::Error> {
    let mut summary = TickSummary::default();
    quarantine.next();
    let count = registry.job_count().await?;
    let mut due = Vec::new();
    for job_id in 0..count {
        summary.checked += 1;
        if registry.is_due(job_id).await? {
            due.push(job_id);
        }
    }
    summary.due = due.len() as u64;
    let waiting = due.len();
    due.retain(|id| !quarantine.until.contains_key(id));
    summary.quarantined = (waiting - due.len()) as u64;
    summary.skipped = summary.quarantined;

    let mut queue: VecDeque<Vec<u64>> = batches(&due, batch_size).into();
    // Batches already restored this tick: a second restore request means the
    // restore didn't help, so the batch isn't restored again.
    let mut restored: HashSet<Vec<u64>> = HashSet::new();
    while let Some(batch) = queue.pop_front() {
        let label = format!("jobs {}", join(&batch));
        let size = batch.len() as u64;
        let mut outcome = registry
            .execute_batch(&batch, fee_is_native, fees.current())
            .await;
        // Archived state: restore it when that's allowed and simulate the
        // batch again, or treat the batch like any other that can't run.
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
                RestorePlan::Send => match registry.restore(&restore, fees.current()).await {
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
    let top_up_stake_to = config.top_up_stake_to;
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

    let fee_is_native = match registry.fee_is_native().await {
        Ok(native) => native,
        Err(e) => {
            eprintln!("can't read the registry config: {e}");
            std::process::exit(1);
        }
    };
    logger.info(format!(
        "keeper {} on {network}, batches of {batch_size}{}{}{}",
        registry.keeper_address(),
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
    let mut quarantine = Quarantine::default();
    let mut fees = new_fees();
    // The endpoint `registry` talks to; probes may choose another.
    let mut connected = endpoints.active();
    let mut tick_failed = false;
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
        if top_up_stake_to > 0 && !dry_run {
            top_up_stake(&registry, top_up_stake_to, fees.current(), logger).await;
        }

        let started = Instant::now();
        match tick(
            &registry,
            batch_size,
            fee_is_native,
            &mut fees,
            &mut quarantine,
            logger,
        )
        .await
        {
            Ok(s) => {
                endpoints.record_success(connected);
                record(&metrics, &s, started.elapsed());
                metrics.record_success(metrics::now_ms());
                logger.info(format!(
                    "tick: {} jobs, {} due, {} executed, {} skipped, {} unprofitable, {} failed in {:.1}s",
                    s.checked,
                    s.due,
                    s.executed,
                    s.skipped,
                    s.unprofitable,
                    s.failed,
                    started.elapsed().as_secs_f64()
                ));
            }
            Err(e) => {
                tick_failed = true;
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
