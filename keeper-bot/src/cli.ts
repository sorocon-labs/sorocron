#!/usr/bin/env node
/**
 * `sorocron`: manage jobs and keeper stake from the terminal (#47, #76).
 *
 *   npm run cli -- jobs list
 *   npm run cli -- jobs create --target C... --function increment --arg u32:1 --every 1h --fee 0.1 --runs 24
 *   npm run cli -- jobs update 7 --fee 0.2 --every 30m
 *   npm run cli -- keeper stake 100
 *   npm run cli -- keeper topup --to 100
 *   npm run cli -- jobs watch 7
 *   npm run cli -- --json jobs list | jq '.[0].id'
 *
 * Reads STELLAR_SECRET_KEY, STELLAR_NETWORK and the registry address from
 * keeper-bot/.env and deployments/<network>.json, like the keeper. Read-only
 * commands work without a key.
 */
import { realpathSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Command } from "commander";
import {
  SoroCron,
  SoroCronError,
  describeSchedule,
  formatAmount,
  formatDuration,
  jobStatus,
  parseAmount,
  runsRemaining,
  schedule,
  type Job,
  type JobParams,
} from "@sorocron/sdk";
import { Alerter } from "./alerts.js";
import { EXPLORER, connect, keypairFromEnv, networkConfig } from "./config.js";
import { details, table } from "./format.js";
import { loadJobsForList } from "./listJobs.js";
import { OwnerWatch } from "./ownerAlerts.js";
import { parseArgSpec, parseDaily, parseDuration, parseMonthly, parseStatus, parseTime, parseWeekly } from "./parse.js";
import { parseAlertFormat } from "./settings.js";
import { settleInChunks } from "./settle.js";
import { planTopUp } from "./topup.js";
import { describeChanges, jobUpdate, parseUpdateOptions, type UpdateOptions } from "./jobUpdate.js";
import { dryRunCreate, dryRunText, dryRunUpdate } from "./dryRun.js";
import { jobDetailView, jobView, keeperView, registryView, toJson } from "./views.js";
import { describeJobEvent, jobEventJson, watchJob } from "./watch.js";

const now = () => BigInt(Math.floor(Date.now() / 1000));
const xlm = (v: bigint) => `${formatAmount(v)} XLM`;
const when = (t: bigint) => {
  const d = t - now();
  return d >= 0n ? `in ${formatDuration(d)}` : `${formatDuration(-d)} ago`;
};

/** A read-only client, or a signing one when a key is configured and needed. */
async function client(sign = false): Promise<SoroCron> {
  if (sign) return connect(keypairFromEnv());
  return SoroCron.connect({ network: networkConfig() });
}

function txLine(hash: string) {
  return hash && EXPLORER ? `\n${EXPLORER}/tx/${hash}` : hash ? `\ntx ${hash}` : "";
}

const program = new Command()
  .name("sorocron")
  .description("Manage SoroCron jobs and keeper stake")
  .option("--json", "print one JSON document instead of text (amounts in stroops, as strings)")
  .showHelpAfterError();

const json = () => Boolean(program.opts().json);

/** Prints `value` as JSON with --json, otherwise the text `text()` builds. */
function out(value: unknown, text: () => string) {
  console.log(json() ? toJson(value) : text());
}

/** Output for a command that sent a transaction. */
function sent(hash: string, value: Record<string, unknown>, text: string) {
  out({ ...value, tx_hash: hash }, () => text + txLine(hash));
}

/** Resolves after `ms`, or as soon as Ctrl+C is pressed. */
function interruptible() {
  let stopped = false;
  let wake = () => {};
  process.once("SIGINT", () => {
    stopped = true;
    wake();
  });
  return {
    stopped: () => stopped,
    sleep: (ms: number) =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(resolve, ms);
        wake = () => {
          clearTimeout(timer);
          resolve();
        };
      }),
  };
}

// ---------------------------------------------------------------- jobs

const jobs = program.command("jobs").description("Create, inspect and manage jobs");

/** What running `job` costs a keeper now, or `undefined` when it can't be estimated. */
async function estimateFee(cron: SoroCron, job: Job) {
  try {
    // `job.args` are decoded; simulate the call exactly as stored.
    const args = await cron.getJobArgs(job.id);
    return args && (await cron.suggestFee({ target: job.target, function: job.function, args }));
  } catch {
    return undefined;
  }
}

jobs
  .command("list")
  .description("List live jobs")
  .option("--mine", "only jobs owned by the configured account")
  .option("--owner <address>", "only jobs owned by this account")
  .option("--status <status>", "due, scheduled, underfunded, paused, failing, expired or completed")
  .action(async (opts: { mine?: boolean; owner?: string; status?: string }) => {
    const status = opts.status === undefined ? undefined : parseStatus(opts.status);
    const cron = await client();
    const owner = opts.mine ? keypairFromEnv().publicKey() : opts.owner;
    let list: Job[] = await loadJobsForList(cron, owner);
    const t = now();
    if (status) list = list.filter((j) => jobStatus(j, t) === status);
    if (json()) return out(list.map((j) => jobView(j, t)), () => "");
    if (list.length === 0) return console.log("No jobs.");
    console.log(
      table(
        ["ID", "CALL", "STATUS", "SCHEDULE", "NEXT RUN", "RUNS LEFT", "BALANCE"],
        list.map((j) => [
          j.id,
          `${j.function}()`,
          jobStatus(j, t),
          describeSchedule(j),
          jobStatus(j, t) === "due" || jobStatus(j, t) === "scheduled" ? when(j.next_run) : "-",
          runsRemaining(j),
          xlm(j.balance),
        ]),
      ),
    );
  });

jobs
  .command("show <id>")
  .description("Show one job")
  .action(async (id: string) => {
    const cron = await client();
    const job = await cron.getJob(BigInt(id));
    if (!job) throw new Error(`Job ${id} doesn't exist (it may have been cancelled).`);
    const [due, fee, pendingOwner] = await Promise.all([
      cron.isDue(job.id),
      cron.currentFee(job.id).catch(() => undefined),
      // Registries before v5 can't transfer jobs.
      cron.pendingJobOwner(job.id).catch(() => undefined),
    ]);
    if (json()) return out(jobDetailView(job, now(), { due, feeNow: fee, pendingOwner }), () => "");
    console.log(
      details([
        ["Job", `#${job.id}`],
        ["Status", `${jobStatus(job, now())}${due ? " (a keeper can run it now)" : ""}`],
        ["Owner", pendingOwner ? `${job.owner} (handing over to ${pendingOwner})` : job.owner],
        ["Call", `${job.target}.${job.function}(${job.args.length} args)`],
        ["Schedule", describeSchedule(job)],
        ["Next run", `${new Date(Number(job.next_run) * 1000).toISOString()} (${when(job.next_run)})`],
        ["Runs", job.max_runs ? `${job.runs} of ${job.max_runs}` : `${job.runs}`],
        ["Failures", job.failures],
        ["Fee per run", job.max_fee_per_run ? `${xlm(job.fee_per_run)} rising to ${xlm(job.max_fee_per_run)}` : xlm(job.fee_per_run)],
        ["Fee now", fee === undefined ? "-" : xlm(fee)],
        ["Balance", `${xlm(job.balance)} (${runsRemaining(job)} runs)`],
        ["Ends", job.end_at ? new Date(Number(job.end_at) * 1000).toISOString() : "never"],
        ["Resolver", job.resolver ?? "none"],
        ["Follows job", job.after === undefined || job.after === null ? "none" : `#${job.after}`],
        ["Keepers", job.keepers?.length ? job.keepers.join(", ") : "any staked keeper"],
      ]),
    );
    const suggestion = await estimateFee(cron, job);
    if (suggestion && job.fee_per_run < suggestion.breakEvenStroops) {
      console.log(`Warning: job #${id} is underpriced (${xlm(job.fee_per_run)} per run; keeper break-even is ~${xlm(suggestion.breakEvenStroops)}). Suggested fee: ${xlm(suggestion.suggestedStroops)}.`);
    }
  });

jobs
  .command("create")
  .description("Schedule a contract call")
  .requiredOption("--target <contract>", "contract to call")
  .requiredOption("--function <name>", "function to call")
  .option("--arg <type:value>", "an argument, e.g. u32:1 or address:G... (repeatable)", (v, all: string[]) => [...all, v], [])
  .option("--every <duration>", "run every interval, e.g. 30s, 15m, 1h, 1d")
  .option("--daily <HH:MM>", "run daily at this UTC time")
  .option("--weekly <day@HH:MM>", "run weekly, e.g. mon@09:30 (UTC)")
  .option("--monthly <day@HH:MM>", "run monthly, e.g. 1@09:00 (UTC)")
  .requiredOption("--fee <xlm>", "fee per run, paid to the keeper")
  .option("--max-fee <xlm>", "let the fee rise to this when a run is late")
  .option("--runs <n>", "runs to prepay", "10")
  .option("--max-runs <n>", "stop after this many runs", "0")
  .option("--start <time>", "first run (ISO date or unix seconds)")
  .option("--end <time>", "no runs after this time")
  .option("--resolver <contract>", "only run when this contract's should_run returns true")
  .option("--after <job>", "run once after each new run of this job")
  .option("--keeper <address>", "only this keeper may run it (repeatable)", (v, all: string[]) => [...all, v], [])
  .option("--dry-run", "simulate create_job and print the parameters, schedule, deposit and fee; send nothing")
  .action(async (o) => {
    const kinds = [o.every, o.daily, o.weekly, o.monthly].filter(Boolean).length;
    if (kinds !== 1) throw new Error("Pass exactly one of --every, --daily, --weekly or --monthly.");
    const fee = parseAmount(o.fee);
    const params: JobParams = {
      target: o.target,
      function: o.function,
      args: (o.arg as string[]).map(parseArgSpec),
      interval: o.every ? parseDuration(o.every) : 0n,
      schedule: o.daily ? parseDaily(o.daily) : o.weekly ? parseWeekly(o.weekly) : o.monthly ? parseMonthly(o.monthly) : schedule.interval(),
      start_at: o.start ? parseTime(o.start) : 0n,
      fee_per_run: fee,
      max_fee_per_run: o.maxFee ? parseAmount(o.maxFee) : 0n,
      max_runs: Number(o.maxRuns),
      end_at: o.end ? parseTime(o.end) : 0n,
      resolver: o.resolver,
      keepers: (o.keeper as string[]).length ? o.keeper : undefined,
      after: o.after !== undefined ? BigInt(o.after) : undefined,
    };
    const deposit = fee * BigInt(o.runs);
    const cron = await client(true);
    // What a keeper pays per run (#138): warn before creating a job keepers would skip.
    const suggestion = await cron
      .suggestFee({ target: params.target, function: params.function, args: params.args })
      .catch((err: unknown) => {
        console.error(`Note: ${err instanceof Error ? err.message : err}`);
        return undefined;
      });
    if (suggestion && !json()) {
      console.error(
        `A run costs a keeper about ${xlm(suggestion.breakEvenStroops)}; suggested fee ${xlm(suggestion.suggestedStroops)}.`,
      );
    }
    if (suggestion && fee < suggestion.breakEvenStroops) {
      console.error(`Warning: ${xlm(fee)} is below what a run costs a keeper, so keepers will likely skip this job.`);
    }
    if (o.dryRun) {
      const view = await dryRunCreate(cron, params, deposit);
      return out(view, () => dryRunText(view));
    }
    const { hash, result } = await cron.createJob(params, deposit);
    sent(
      hash,
      { job_id: result, deposit, suggested_fee: suggestion?.suggestedStroops ?? null },
      `Created job #${result}, deposit ${xlm(deposit)}.`,
    );
  });

jobs
  .command("update <id>")
  .description("Change your job's fee, schedule, run limit, end, resolver, dependency or keepers, keeping its id, balance and history. Settings you leave out stay as they are")
  .option("--fee <xlm>", "fee per run")
  .option("--max-fee <xlm>", "let the fee rise to this when a run is late (0 for a flat fee)")
  .option("--every <duration>", "run every interval, e.g. 15m, 1h, 1d (also turns a daily or weekly job into an interval job)")
  .option("--runs <n>", "stop after this many runs in total (0 for no limit)")
  .option("--end <time>", 'no runs after this time (ISO date or unix seconds), or "never"')
  .option("--resolver <contract>", 'only run when this contract\'s should_run returns true, or "none"')
  .option("--after <job>", 'run once after each new run of this job, or "none"')
  .option("--keepers <addresses>", 'comma-separated keepers allowed to run it, or "any"')
  .option("--dry-run", "simulate update_job and print the new settings and fee; send nothing")
  .action(async (id: string, o: UpdateOptions & { dryRun?: boolean }) => {
    const changes = parseUpdateOptions(o);
    if (Object.keys(changes).length === 0) {
      throw new Error("Nothing to update. Pass at least one of --fee, --max-fee, --every, --runs, --end, --resolver, --after or --keepers.");
    }
    const cron = await client(true);
    const jobId = BigInt(id);
    const [job, args] = await Promise.all([cron.getJob(jobId), cron.getJobArgs(jobId)]);
    if (!job || !args) throw new Error(`Job ${id} doesn't exist (it may have been cancelled).`);
    if (o.dryRun) {
      const view = await dryRunUpdate(cron, jobId, jobUpdate(job, args, changes));
      return out(view, () => dryRunText(view));
    }
    const { hash } = await cron.updateJob(jobId, jobUpdate(job, args, changes));
    sent(hash, { job_id: jobId, changes }, `Updated job #${id}: ${describeChanges(changes)}.`);
  });

const simple = (
  name: string,
  description: string,
  run: (cron: SoroCron, id: bigint, amount?: string) => Promise<{ hash: string }>,
  done: string,
  withAmount = false,
) =>
  jobs
    .command(withAmount ? `${name} <id> <amount>` : `${name} <id>`)
    .description(description)
    .action(async (id: string, maybeAmount?: unknown) => {
      // Without an <amount> argument commander passes its options object here.
      const amount = withAmount && typeof maybeAmount === "string" ? maybeAmount : undefined;
      const { hash } = await run(await client(true), BigInt(id), amount);
      sent(hash, { job_id: BigInt(id), ...(amount ? { amount: parseAmount(amount) } : {}) }, done.replace("{id}", id));
    });

simple("fund", "Add XLM to a job's balance", (c, id, a) => c.fundJob(id, parseAmount(a!)), "Funded job #{id}.", true);

jobs
  .command("auto-fund <id> <amount>")
  .description("Pull an approved SEP-41 allowance when a job falls below a runway")
  .requiredOption("--below-runs <n>", "trigger when fewer than this many runs remain")
  .option("--clear", "clear the job's auto-funding policy")
  .action(async (id: string, amount: string, o: { belowRuns: string; clear?: boolean }) => {
    const cron = await client(true);
    const value = o.clear ? 0n : parseAmount(amount);
    const below = o.clear ? 0 : Number(o.belowRuns);
    if (!o.clear && (!Number.isSafeInteger(below) || below <= 0)) throw new Error("--below-runs must be a positive integer");
    const { hash } = await cron.setAutoFunding(BigInt(id), value, below);
    sent(hash, { job_id: BigInt(id), amount: value, below_runs: below }, o.clear ? `Cleared auto-funding for job #${id}.` : `Enabled auto-funding for job #${id}.`);
  });
simple("withdraw", "Take XLM back from your job", (c, id, a) => c.withdrawJobBalance(id, parseAmount(a!)), "Withdrew from job #{id}.", true);
simple("pause", "Pause your job", (c, id) => c.setJobActive(id, false), "Paused job #{id}.");
simple("resume", "Resume your job (clears its failure count)", (c, id) => c.setJobActive(id, true), "Resumed job #{id}.");
simple("cancel", "Delete your job and refund its balance", (c, id) => c.cancelJob(id), "Cancelled job #{id} and refunded its balance.");

jobs
  .command("transfer <id> <address>")
  .description("Hand your job to another account, which must then run `jobs accept`. Pass your own address to withdraw the offer")
  .action(async (id: string, address: string) => {
    const cron = await client(true);
    const { hash } = await cron.proposeJobOwner(BigInt(id), address);
    const done =
      address === cron.publicKey
        ? `Withdrew the pending handover of job #${id}.`
        : `Offered job #${id} to ${address}. It becomes theirs when they run \`sorocron jobs accept ${id}\`.`;
    sent(hash, { job_id: BigInt(id), proposed_owner: address }, done);
  });

simple("accept", "Take over a job that was transferred to you", (c, id) => c.acceptJobOwner(id), "Job #{id} is now yours.");

jobs
  .command("watch <id>")
  .description("Print a line for each run, top-up, pause or change of a job as it happens (Ctrl+C to stop)")
  .option("--from-ledger <ledger>", "replay from this ledger instead of starting now")
  .option("--every <duration>", "how often to check for new events", "5s")
  .action(async (id: string, o: { fromLedger?: string; every: string }) => {
    const cron = await client();
    const jobId = BigInt(id);
    if (!json()) console.error(`Watching job #${id}${o.fromLedger ? ` from ledger ${o.fromLedger}` : ""}. Ctrl+C to stop.`);
    const { stopped, sleep } = interruptible();
    await watchJob(
      { events: (options) => cron.events(options), latestLedger: async () => (await cron.server.getLatestLedger()).sequence },
      jobId,
      {
        fromLedger: o.fromLedger ? Number(o.fromLedger) : undefined,
        pollMs: Number(parseDuration(o.every)) * 1000,
        stopped,
        sleep,
        // One JSON object per line with --json, for piping into jq.
        print: (e) =>
          console.log(
            json()
              ? JSON.stringify(jobEventJson(e), (_, v) => (typeof v === "bigint" ? v.toString() : v))
              : `${e.closedAt}  ${describeJobEvent(e)}${txLine(e.txHash).replace(/\n/g, "  ")}`,
          ),
      },
    );
  });

jobs
  .command("monitor")
  .description("Alert a webhook when your jobs run low on balance, pause after failures or near their end time")
  .option("--owner <address>", "whose jobs to watch (default: the configured account)")
  .option("--webhook <url>", "Discord, Slack or generic JSON webhook (default: ALERT_WEBHOOK_URL)")
  .option("--format <format>", "discord, slack or generic (default: ALERT_FORMAT, else generic)")
  .option("--min-runs <n>", "alert when the balance pays for fewer runs than this", "3")
  .option("--ends-within <duration>", "alert when a job stops running within this", "1d")
  .option("--every <duration>", "how often to check", "5m")
  .option("--once", "check once and exit")
  .action(async (o: { owner?: string; webhook?: string; format?: string; minRuns: string; endsWithin: string; every: string; once?: boolean }) => {
    const cron = await client();
    const owner = o.owner ?? keypairFromEnv().publicKey();
    const url = o.webhook ?? process.env.ALERT_WEBHOOK_URL ?? "";
    const alerts = new Alerter({
      url,
      format: o.format === undefined ? parseAlertFormat(process.env.ALERT_FORMAT) : parseAlertFormat(o.format, "--format"),
      // OwnerWatch already sends each alert once per condition.
      cooldownMs: 0,
      source: `jobs of ${owner.slice(0, 6)}…`,
      log: (m) => console.error(m),
    });
    const watch = new OwnerWatch({ minRuns: BigInt(o.minRuns), endsWithin: parseDuration(o.endsWithin) });
    if (!url) console.error("No --webhook or ALERT_WEBHOOK_URL: alerts are only printed.");
    const { stopped, sleep } = interruptible();
    // Jobs already reported as underpriced, so each is reported once until its fee covers the cost again.
    const underpriced = new Set<bigint>();
    do {
      try {
        const list = await cron.jobsOf(owner);
        for (const { alert } of watch.check(list, now())) {
          out({ ...alert, owner }, () => `${new Date().toISOString()}  [${alert.severity}] ${alert.message}`);
          await alerts.notify(alert, `${alert.kind}:${alert.details?.job}`);
        }
        for (const job of list) {
          const suggestion = await estimateFee(cron, job);
          if (!suggestion) continue;
          if (job.fee_per_run >= suggestion.breakEvenStroops) underpriced.delete(job.id);
          else if (!underpriced.has(job.id)) {
            underpriced.add(job.id);
            const alert = {
              kind: "job_underpriced" as const,
              severity: "warning" as const,
              message: `job #${job.id} pays ${formatAmount(job.fee_per_run)} per run, below keeper break-even ${formatAmount(suggestion.breakEvenStroops)}`,
              details: { job: job.id, feePerRun: job.fee_per_run, breakEven: suggestion.breakEvenStroops, suggested: suggestion.suggestedStroops },
            };
            out({ ...alert, owner }, () => `${new Date().toISOString()}  [warning] ${alert.message}`);
            await alerts.notify(alert, `${alert.kind}:${job.id}`);
          }
        }
      } catch (err) {
        console.error(`check failed: ${err instanceof Error ? err.message : err}`);
      }
      if (!o.once) await sleep(Number(parseDuration(o.every)) * 1000);
    } while (!o.once && !stopped());
  });

// ---------------------------------------------------------------- keeper

const keeper = program.command("keeper").description("Stake, unbond and check keeper status");

keeper
  .command("status [address]")
  .description("Stake, eligibility and reputation (defaults to the configured account)")
  .action(async (address?: string) => {
    const cron = await client();
    const who = address ?? keypairFromEnv().publicKey();
    const [info, stats, config] = await Promise.all([cron.getKeeper(who), cron.keeperStats(who), cron.config()]);
    if (json()) return out(keeperView(who, info, stats, config.min_stake), () => "");
    if (!info || !stats) return console.log(`${who} is not a keeper. Stake at least ${xlm(config.min_stake)} to become one.`);
    const unbonding = info.unbonding_at ?? undefined;
    console.log(
      details([
        ["Keeper", who],
        ["Status", unbonding !== undefined ? `unbonding, withdrawable ${when(unbonding)}` : stats.eligible ? "active" : "below minimum stake"],
        ["Stake", `${xlm(stats.stake)} (minimum ${xlm(config.min_stake)})`],
        ["Executions", stats.executions],
        ["Average lateness", formatDuration(stats.average_lateness)],
        ["Missed windows", stats.missed],
        // Only keepers slashed before v5 removed slashing.
        ...(stats.slashed ? ([["Slashed before v5", xlm(stats.slashed)]] as [string, string][]) : []),
        // Recent figures need a v5 registry.
        ...(stats.recent_lateness === undefined
          ? []
          : ([
              ["Recent lateness", `${formatDuration(stats.recent_lateness)} (last ~8 runs)`],
              ["Recent misses", `${(stats.recent_miss_bps ?? 0) / 100}% of recent runs`],
            ] as [string, string][])),
      ]),
    );
  });

keeper
  .command("stake <amount>")
  .description("Stake XLM (registers you as a keeper the first time)")
  .action(async (amount: string) => {
    const { hash, result } = await (await client(true)).stake(parseAmount(amount));
    sent(hash, { staked: parseAmount(amount), total_stake: result }, `Staked. Total stake: ${xlm(result)}.`);
  });

keeper
  .command("topup")
  .description("Stake up to a target, e.g. after the minimum rises. Does nothing when already there, so it's safe to run from cron")
  .option("--to <xlm>", "stake to hold (default: the registry minimum)")
  .option("--max <xlm>", "fail instead of staking more than this")
  .option("--dry-run", "only show what would be staked")
  .action(async (o: { to?: string; max?: string; dryRun?: boolean }) => {
    const cron = await client(true);
    const who = cron.publicKey!;
    const [info, config] = await Promise.all([cron.getKeeper(who), cron.config()]);
    const plan = planTopUp(info, o.to ? parseAmount(o.to) : config.min_stake, o.max ? parseAmount(o.max) : undefined);
    if (plan.target < config.min_stake) {
      console.warn(`Note: ${xlm(plan.target)} is below the registry minimum of ${xlm(config.min_stake)}, so the keeper can't execute.`);
    }
    if (plan.action === "blocked") {
      throw new Error(
        plan.reason === "unbonding"
          ? "Can't top up while unbonding. Withdraw first, then stake again."
          : `Reaching ${xlm(plan.target)} needs ${xlm(plan.amount)}, more than --max ${xlm(parseAmount(o.max!))}.`,
      );
    }
    if (plan.action === "none") {
      return out({ action: "none", stake: plan.stake, target: plan.target }, () => `Stake is ${xlm(plan.stake)}, already at least ${xlm(plan.target)}. Nothing to do.`);
    }
    if (o.dryRun) {
      return out(
        { action: "stake", amount: plan.amount, stake: plan.stake, target: plan.target, dry_run: true },
        () => `Would stake ${xlm(plan.amount)} to bring ${xlm(plan.stake)} up to ${xlm(plan.target)}.`,
      );
    }
    const { hash, result } = await cron.stake(plan.amount);
    sent(hash, { action: "stake", amount: plan.amount, total_stake: result }, `Topped up ${xlm(plan.amount)}. Total stake: ${xlm(result)}.`);
  });

keeper
  .command("unbond")
  .description("Stop executing and start the unbonding timer")
  .action(async () => {
    const { hash, result } = await (await client(true)).beginUnbonding();
    sent(hash, { withdrawable_at: result }, `Unbonding. Withdrawable at ${new Date(Number(result) * 1000).toISOString()}.`);
  });

keeper
  .command("withdraw")
  .description("Withdraw your stake once unbonding has finished")
  .action(async () => {
    const { hash, result } = await (await client(true)).withdrawStake();
    sent(hash, { withdrawn: result }, `Withdrew ${xlm(result)}.`);
  });

keeper
  .command("settle <addresses...>")
  .description("Pay out every listed keeper whose unbonding has finished (anyone can do this)")
  .action(async (addresses: string[]) => {
    // Duplicates dropped, then at most SETTLE_CHUNK keepers per transaction (#322).
    const cron = await client(true);
    const { hashes, released } = await settleInChunks(addresses, (keepers) => cron.withdrawStakes(keepers));
    out(
      { released, tx_hashes: hashes, tx_hash: hashes.at(-1) },
      () => table(["KEEPER", "RELEASED"], released.map((r) => [r.keeper, xlm(r.amount)])) + hashes.map(txLine).join(""),
    );
  });

// ---------------------------------------------------------------- registry

program
  .command("registry")
  .description("Registry configuration")
  .action(async () => {
    const cron = await client();
    const [c, version, count] = await Promise.all([cron.config(), cron.version(), cron.jobCount()]);
    // Upgrades wait for a delay from v5 on; older registries upgrade immediately.
    const [delay, upgrade] =
      version >= 5 ? await Promise.all([cron.upgradeDelay(), cron.pendingUpgrade()]) : [undefined, undefined];
    // `limits()` exists from interface v6 on.
    const limits = version >= 6 ? await cron.limits() : undefined;
    if (json()) return out(registryView(cron.contractId, version, count, c, delay, upgrade ?? undefined, limits), () => "");
    console.log(
      details([
        ["Registry", `${cron.contractId} (interface v${version})`],
        ["Status", c.paused ? "paused" : "running"],
        ["Jobs created", count],
        ["Executor", c.executor ?? "not set"],
        ["Fee token", c.fee_token],
        ["Stake token", c.stake_token],
        [
          "Limits",
          limits
            ? `batch ${limits.max_batch}, ${limits.max_job_keepers} keepers per job, page size ${limits.max_get_jobs_limit}`
            : "not reported (registry before interface v6)",
        ],
        ["Minimum stake", xlm(c.min_stake)],
        ["Unbonding", formatDuration(c.unbonding_period) + (c.unbonding_epoch ? `, in epochs of ${formatDuration(c.unbonding_epoch)}` : "")],
        ["Protocol fee", c.protocol_fee_bps ? `${c.protocol_fee_bps / 100}% to ${c.treasury}` : "none"],
        ["Assigned windows", c.grace_period ? `${formatDuration(c.grace_period)} (misses are recorded, never slashed)` : "off"],
        ["Pause after failures", c.max_failures || "never"],
        ["Upgrade delay", delay === undefined ? "none (upgrades apply immediately)" : formatDuration(delay)],
        [
          "Pending upgrade",
          upgrade
            ? `${Buffer.from(upgrade.wasm_hash).toString("hex").slice(0, 16)}..., installable ${when(upgrade.available_at)}`
            : "none",
        ],
      ]),
    );
  });

export { program };

const isDirectRun =
  Boolean(process.argv[1]) &&
  realpathSync(resolve(process.argv[1])) === realpathSync(fileURLToPath(import.meta.url));

if (isDirectRun) {
  program.parseAsync().catch((err: unknown) => {
    if (json()) {
      // Contract errors keep their code and name so scripts can branch on them.
      const error =
        err instanceof SoroCronError
          ? { code: err.code, name: err.errorName, message: err.message }
          : { code: null, name: null, message: err instanceof Error ? err.message : String(err) };
      console.error(toJson({ error }));
    } else if (err instanceof SoroCronError) {
      console.error(`Error ${err.code} (${err.errorName}): ${err.message}`);
    } else {
      console.error(err instanceof Error ? err.message : String(err));
    }
    process.exit(1);
  });
}
