/**
 * Reference SoroCron keeper node.
 *
 *   npm run keeper                run until stopped
 *   npm run keeper -- --once      single pass (useful in CI or cron)
 *   npm run keeper -- --dry-run   simulate only: log what would run, send nothing
 *
 * Keeps a local index of jobs from registry events, executes due jobs in
 * batches through one or more channel accounts, bids inclusion fees from
 * recent network fee stats, and alerts a webhook when it needs attention.
 * See docs/guides/keeper-deployment.md for running it in production.
 *
 * Observability: METRICS_PORT serves Prometheus metrics on /metrics and a
 * liveness probe on /healthz; LOG_FORMAT=json gives structured logs.
 *
 * TOPUP_STAKE_TO_XLM makes it stake up to that amount whenever it holds
 * less. With several STELLAR_RPC_URLS it fails over between them.
 */
import type { Keypair, rpc } from "@stellar/stellar-sdk";
import type { SoroCron } from "@sorocron/sdk";
import { Alerter } from "./alerts.js";
import { formatXlm, isBalanceLow } from "./balance.js";
import { ChannelPool } from "./channels.js";
import {
  EXPLORER,
  NATIVE_TOKEN_CONTRACT_ID,
  NETWORK,
  RPC_URLS,
  channelKeypairsFromEnv,
  connect,
  ensureFunded,
  keypairFromEnv,
  registryId,
  rpcServer,
  settings,
} from "./config.js";
import { describeMissingContractError } from "./contractErrors.js";
import { Endpoints, endpointLabel } from "./endpoints.js";
import { FeeStrategy } from "./fees.js";
import { JobIndex } from "./jobIndex.js";
import { createLogger } from "./logger.js";
import { Metrics, startMetricsServer, type HealthState } from "./metrics.js";
import { withRetry } from "./retry.js";
import { Quarantine } from "./quarantine.js";
import { planTopUp } from "./topup.js";
import { tick, tickSummaryLine, type BatchClient, type TickSummary } from "./tick.js";
import { recordStakeMetrics, stakeGauges } from "./stakeMetrics.js";
import { UpgradeWatch } from "./upgrades.js";
import { keeperExitCode } from "./exitCode.js";

const once = process.argv.includes("--once");
/** Simulate only: never fund, stake, restore, sign or send (#113). */
const dryRun = process.argv.includes("--dry-run");
const logger = createLogger();
const log = logger.info;

/** Consecutive failed ticks before the RPC is reported down. */
const RPC_DOWN_AFTER = 3;

/** Ticks a job sits out after failing on its own (see quarantine.ts). */
const QUARANTINE_TICKS = 30;

/** How long an endpoint probe may take before the endpoint counts as down. */
const PROBE_TIMEOUT_MS = 5_000;

async function main() {
  const keeperKeys = keypairFromEnv();
  const keeper = keeperKeys.publicKey();
  const channelKeys: Keypair[] = channelKeypairsFromEnv();
  if (!dryRun) {
    await ensureFunded(keeperKeys);
    for (const k of channelKeys) await ensureFunded(k);
  }

  const contractId = registryId();
  const endpoints = new Endpoints(RPC_URLS);
  const servers = new Map(endpoints.all.map((e) => [e.url, rpcServer(e.url)]));
  const failover = servers.size > 1;
  if (failover) {
    await probeEndpoints(endpoints, servers);
    endpoints.choose();
  }

  /** SDK clients for the keeper and each channel account, through `url`. */
  const connectAll = async (url: string) => {
    const keeperClient = await connect(keeperKeys, keeperKeys, url);
    const clients = channelKeys.length
      ? await Promise.all(channelKeys.map((k) => connect(keeperKeys, k, url)))
      : [keeperClient];
    return { cron: keeperClient, channels: new ChannelPool<BatchClient>(clients) };
  };

  // The endpoint the clients below talk to. It trails `endpoints.active`
  // when connecting to a newly chosen endpoint fails, until a retry works.
  let connected = endpoints.active;
  let server = servers.get(connected)!;
  let cron: SoroCron;
  let channels: ChannelPool<BatchClient>;
  try {
    ({ cron, channels } = await connectAll(connected));
  } catch (err) {
    throw new Error(describeMissingContractError(err, contractId) ?? String(err));
  }

  await topUpStake(cron, keeper);
  const stats = await cron.keeperStats(keeper);
  if (!stats) throw new Error(`${keeper} is not a registered keeper. Stake first: npm run cli -- keeper stake <amount>`);
  if (!stats.eligible) throw new Error(`${keeper} can't execute (unbonding, or stake below the minimum).`);
  const config = await cron.config();

  const metrics = new Metrics();
  const health: HealthState = { lastSuccessMs: 0 };
  const staleAfterMs = Math.max(3 * settings.pollIntervalMs, 60_000);
  const metricsServer = settings.metricsPort
    ? startMetricsServer(settings.metricsPort, metrics, health, staleAfterMs)
    : undefined;

  const alerts = new Alerter({
    url: settings.alertWebhookUrl,
    format: settings.alertFormat,
    cooldownMs: settings.alertCooldownMs,
    source: `keeper ${keeper.slice(0, 6)}… on ${NETWORK}`,
    log: logger.warn,
  });
  const feeOptions = { percentile: settings.feePercentile, maxFee: settings.maxInclusionFee };
  let fees = new FeeStrategy(server, feeOptions);
  const quarantine = new Quarantine(QUARANTINE_TICKS);
  const upgrades = new UpgradeWatch();
  let watchUpgrades = true;
  const index = new JobIndex(
    {
      // Reads retry with backoff on transient RPC errors.
      jobCount: () => withRetry(() => cron.jobCount()),
      getJobs: (start, limit) => withRetry(() => cron.getJobs(start, limit)),
      getJob: (id) => withRetry(() => cron.getJob(id)),
      events: (options) => withRetry(() => cron.events(options)),
      latestLedger: async () => (await withRetry(() => server.getLatestLedger())).sequence,
    },
    log,
    settings.resyncEveryTicks,
  );
  await index.load();

  log(
    `Keeper ${keeper} watching registry ${contractId} with ${channels.size} channel(s)` +
      (failover ? ` through ${endpointLabel(connected)} (${servers.size} RPC endpoints)` : "") +
      (metricsServer ? `, metrics on :${settings.metricsPort}` : "") +
      (alerts.enabled ? ", alerts on" : "") +
      (dryRun ? " (dry run: nothing will be signed or sent)" : ""),
  );

  let stopping = false;
  const stop = () => {
    log("Shutting down...");
    stopping = true;
  };
  process.on("SIGINT", stop);
  process.on("SIGTERM", stop);

  let failedTicks = 0;
  let failedSends = 0;
  const rentSubsidy = {
    maxStroops: settings.maxRentSubsidyStroops,
    intervalSeconds: settings.rentSubsidyIntervalSeconds,
    lastAt: 0n,
  };
  do {
    try {
      if (failover) {
        await probeEndpoints(endpoints, servers);
        endpoints.choose();
        recordEndpoints(metrics, endpoints, connected);
        if (endpoints.active !== connected) {
          const next = endpoints.active;
          log(`switching RPC endpoint from ${endpointLabel(connected)} to ${endpointLabel(next)}`);
          ({ cron, channels } = await connectAll(next));
          connected = next;
          server = servers.get(next)!;
          fees = new FeeStrategy(server, feeOptions);
          // Endpoints keep different windows of events, so start the index over.
          await index.load();
          recordEndpoints(metrics, endpoints, connected);
        }
      }
      await checkAccounts(server, keeper, channelKeys, metrics, alerts);
      await topUpStake(cron, keeper);
      await recordStake(cron, keeper, metrics);
      await checkStake(cron, keeper, config.min_stake, alerts);
      if (watchUpgrades) {
        try {
          const announced = upgrades.update(await cron.pendingUpgrade());
          if (announced) {
            logger.warn(announced.message);
            await alerts.notify(announced, `upgrade_announced:${announced.details?.wasmHash}`);
          }
          metrics.set(
            "sorocron_keeper_upgrade_available_at_seconds",
            "Unix time an announced registry upgrade can be applied, 0 when none is pending",
            upgrades.availableAt,
          );
        } catch (err) {
          // Registries before v5 have no upgrade announcements to watch.
          if (/no "pending_upgrade" function/.test(String(err))) watchUpgrades = false;
          else throw err;
        }
      }
      await fees.refresh();
      metrics.set("sorocron_keeper_inclusion_fee_stroops", "Current inclusion fee bid", fees.current());
      metrics.set(
        "sorocron_keeper_max_inclusion_fee_stroops",
        "Highest inclusion fee the keeper will bid (MAX_INCLUSION_FEE)",
        settings.maxInclusionFee,
      );

      const started = Date.now();
      const summary = await tick(
        {
          index,
          channels,
          fees,
          keeper,
          log,
          batchSize: settings.batchSize,
          minProfitStroops: settings.minProfitStroops,
          feeIsNative: config.fee_token === NATIVE_TOKEN_CONTRACT_ID,
          explorer: EXPLORER,
          maxRestoreFee: settings.maxRestoreFee,
          rentSubsidy,
          maxCostPerJob: settings.maxCostPerJob,
          quarantine,
          dryRun,
        },
        BigInt(Math.floor(Date.now() / 1000)),
      );
      health.lastSuccessMs = Date.now();
      recordTick(metrics, summary, health.lastSuccessMs - started, index);
      const line = tickSummaryLine(summary, health.lastSuccessMs - started);
      logger.summary("tick", line.text, line.fields);
      endpoints.recordSuccess(connected);
      failedTicks = 0;
      alerts.clear("rpc_down");

      failedSends = summary.failed > 0 && summary.executed === 0 ? failedSends + 1 : 0;
      if (failedSends >= 3) {
        await alerts.notify({
          kind: "runs_failing",
          severity: "warning",
          message: `every send has failed for ${failedSends} ticks in a row`,
          details: { lastFailed: summary.failed, feeBid: fees.current() },
        });
      }
    } catch (err) {
      failedTicks += 1;
      endpoints.recordFailure(connected);
      metrics.inc("sorocron_keeper_tick_errors_total", "Ticks that threw before finishing");
      logger.error(`tick failed: ${err instanceof Error ? err.message : err}`);
      if (failedTicks >= RPC_DOWN_AFTER) {
        await alerts.notify({
          kind: "rpc_down",
          severity: "critical",
          message:
            failover && !endpoints.anyHealthy()
              ? `every RPC endpoint is failing (${failedTicks} ticks in a row)`
              : `${failedTicks} ticks in a row failed`,
          details: {
            rpc: endpointLabel(connected),
            endpoints: endpoints.all.map((e) => `${endpointLabel(e.url)}: ${e.up ? "up" : "down"}`).join(", "),
            error: err instanceof Error ? err.message : String(err),
          },
        });
      }
    }
    if (!once && !stopping) await new Promise((r) => setTimeout(r, settings.pollIntervalMs));
  } while (!once && !stopping);
  metricsServer?.close();
  // A failed --once pass exits 1 so cron and CI notice (#318). `failedTicks`
  // is reset by every good tick, so it's non-zero only if the pass failed.
  process.exitCode = keeperExitCode(once, failedTicks);
}

/** Asks every endpoint for its latest ledger, in parallel, each with a timeout. */
async function probeEndpoints(endpoints: Endpoints, servers: Map<string, rpc.Server>) {
  await Promise.all(
    endpoints.all.map(async ({ url }) => {
      const started = Date.now();
      let timer: NodeJS.Timeout | undefined;
      try {
        const timeout = new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error("probe timed out")), PROBE_TIMEOUT_MS);
        });
        const { sequence } = await Promise.race([servers.get(url)!.getLatestLedger(), timeout]);
        endpoints.recordProbe(url, sequence, Date.now() - started);
      } catch {
        endpoints.recordProbe(url, undefined);
      } finally {
        clearTimeout(timer);
      }
    }),
  );
}

function recordEndpoints(metrics: Metrics, endpoints: Endpoints, connected: string) {
  for (const e of endpoints.all) {
    const labels = { endpoint: endpointLabel(e.url) };
    metrics.set("sorocron_keeper_rpc_up", "Whether each RPC endpoint answered its last probe", e.up ? 1 : 0, labels);
    metrics.set("sorocron_keeper_rpc_active", "1 for the RPC endpoint in use, 0 for the others", e.url === connected ? 1 : 0, labels);
    if (e.ledger !== undefined) {
      metrics.set("sorocron_keeper_rpc_latest_ledger", "Latest ledger each RPC endpoint reported", e.ledger, labels);
    }
  }
}

/** Warns when the keeper or a channel can't afford network fees much longer. */
async function checkAccounts(
  server: rpc.Server,
  keeper: string,
  channels: Keypair[],
  metrics: Metrics,
  alerts: Alerter,
) {
  for (const address of [keeper, ...channels.map((c) => c.publicKey())]) {
    try {
      const balance = BigInt((await server.getAccountEntry(address)).balance);
      metrics.set("sorocron_keeper_balance_stroops", "Native XLM balance of keeper and channel accounts", Number(balance), {
        account: address,
      });
      if (isBalanceLow(balance, settings.minBalanceXlm)) {
        logger.warn(`${address} is low on XLM (${formatXlm(balance)}); fund it or sends will fail`);
        await alerts.notify(
          {
            kind: "low_balance",
            severity: "warning",
            message: `${address} has ${formatXlm(balance)} XLM, below ${settings.minBalanceXlm}`,
            details: { account: address },
          },
          `low_balance:${address}`,
        );
      } else {
        alerts.clear(`low_balance:${address}`);
      }
    } catch (err) {
      logger.warn(`could not check ${address}'s balance: ${err instanceof Error ? err.message : err}`);
    }
  }
}

/** Stakes up to TOPUP_STAKE_TO_XLM whenever the keeper holds less (#76). */
async function topUpStake(cron: SoroCron, keeper: string) {
  if (!settings.topUpStakeTo || dryRun) return;
  try {
    // While unbonding the plan is "blocked"; checkStake alerts about that.
    const plan = planTopUp(await cron.getKeeper(keeper), settings.topUpStakeTo);
    if (plan.action !== "stake") return;
    const { result } = await cron.stake(plan.amount);
    log(`topped up stake by ${formatXlm(plan.amount)} XLM to ${formatXlm(result)} XLM`);
  } catch (err) {
    // Don't stop executing: checkStake still alerts if the keeper is short.
    logger.warn(`stake top-up failed: ${err instanceof Error ? err.message : err}`);
  }
}

/**
 * Exports stake, the registry minimum and unbonding time. A keeper below
 * `min_stake` or unbonding can't execute, but ticks still succeed, so these
 * gauges are what the dashboard and alerts watch.
 */
async function recordStake(cron: SoroCron, keeper: string, metrics: Metrics) {
  try {
    const [info, cfg] = await Promise.all([cron.getKeeper(keeper), cron.config()]);
    recordStakeMetrics(metrics, stakeGauges(info, cfg.min_stake));
  } catch (err) {
    logger.warn(`could not read the keeper's stake: ${err instanceof Error ? err.message : err}`);
  }
}

/** Alerts when the keeper is close to, or below, the registry minimum. */
async function checkStake(cron: SoroCron, keeper: string, minStake: bigint, alerts: Alerter) {
  const stats = await cron.keeperStats(keeper);
  if (!stats || !stats.eligible) {
    await alerts.notify({
      kind: "keeper_ineligible",
      severity: "critical",
      message: "the keeper can no longer execute jobs",
      details: { stake: stats?.stake ?? 0n, minStake, slashed: stats?.slashed ?? 0n },
    });
  } else if (stats.stake < (minStake * 11n) / 10n) {
    await alerts.notify({
      kind: "low_stake",
      severity: "warning",
      message: "stake is within 10% of the minimum; raising the minimum could make the keeper ineligible",
      details: { stake: stats.stake, minStake },
    });
  }
}

function recordTick(metrics: Metrics, summary: TickSummary, durationMs: number, index: JobIndex) {
  metrics.inc("sorocron_keeper_ticks_total", "Completed polling passes");
  metrics.set("sorocron_keeper_tick_duration_seconds", "Duration of the last tick", durationMs / 1000);
  metrics.set("sorocron_keeper_last_tick_timestamp_seconds", "Unix time of the last completed tick", Date.now() / 1000);
  metrics.set("sorocron_keeper_jobs_indexed", "Live jobs in the keeper's index", index.size);
  metrics.set("sorocron_keeper_jobs_due", "Jobs that looked due in the last tick", summary.due);
  metrics.set("sorocron_keeper_rpc_calls_last_sync", "RPC calls the last index sync made", index.lastSyncCalls);
  metrics.inc("sorocron_keeper_batches_total", "execute_batch transactions sent", {}, summary.batches);
  const help = "Due jobs by outcome";
  metrics.inc("sorocron_keeper_jobs_total", help, { outcome: "executed" }, summary.executed);
  metrics.inc("sorocron_keeper_jobs_total", help, { outcome: "skipped" }, summary.skipped);
  metrics.inc("sorocron_keeper_jobs_total", help, { outcome: "unprofitable" }, summary.unprofitable);
  metrics.inc("sorocron_keeper_jobs_total", help, { outcome: "failed" }, summary.failed);
  metrics.inc("sorocron_keeper_jobs_total", help, { outcome: "dry_run" }, summary.dryRun);
  metrics.inc("sorocron_keeper_restores_total", "Archived-state restores sent before executing", {}, summary.restores);
  metrics.set("sorocron_keeper_jobs_quarantined", "Due jobs set aside after failing on their own", summary.quarantined);
  metrics.inc(
    "sorocron_keeper_restore_fees_stroops_total",
    "Resource fees of archived-state restores",
    {},
    Number(summary.restoreFeeStroops),
  );
  metrics.inc(
    "sorocron_keeper_fees_earned_stroops_total",
    "Fees earned from executed jobs paid in native XLM",
    {},
    Number(summary.earnedStroops),
  );
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
