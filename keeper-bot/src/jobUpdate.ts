/**
 * `sorocron jobs update` (#207): change some of a job's settings and keep the
 * rest. The registry's `update_job` replaces every setting at once, so the
 * update starts from the job as it is and only the options given change it.
 */
import type { xdr } from "@stellar/stellar-sdk";
import { parseAmount, schedule, type Job, type JobUpdate } from "@sorocron/sdk";
import { parseDuration, parseTime } from "./parse.js";

/** `jobs update` options, as commander passes them. */
export interface UpdateOptions {
  fee?: string;
  maxFee?: string;
  every?: string;
  runs?: string;
  end?: string;
  resolver?: string;
  after?: string;
  keepers?: string;
}

/** The `JobUpdate` fields the options set, and nothing else. */
export function parseUpdateOptions(o: UpdateOptions): Partial<JobUpdate> {
  const changes: Partial<JobUpdate> = {};
  if (o.fee !== undefined) changes.fee_per_run = parseAmount(o.fee);
  if (o.maxFee !== undefined) changes.max_fee_per_run = parseAmount(o.maxFee);
  if (o.every !== undefined) {
    changes.interval = parseDuration(o.every);
    changes.schedule = schedule.interval();
  }
  if (o.runs !== undefined) {
    const runs = wholeNumber("--runs", o.runs);
    if (runs > 0xffff_ffffn) throw new Error(`--runs must be at most ${0xffff_ffff} (got ${runs})`);
    changes.max_runs = Number(runs);
  }
  if (o.end !== undefined) changes.end_at = o.end.trim() === "never" ? 0n : parseTime(o.end);
  if (o.resolver !== undefined) changes.resolver = o.resolver.trim() === "none" ? null : o.resolver.trim();
  if (o.after !== undefined) changes.after = o.after.trim() === "none" ? null : wholeNumber("--after", o.after);
  if (o.keepers !== undefined) changes.keepers = o.keepers.trim() === "any" ? null : addressList(o.keepers);
  return changes;
}

/**
 * The full update `update_job` needs: `job`'s current settings with
 * `changes` applied. `args` must be the job's arguments as stored
 * (`SoroCron.getJobArgs`), since `job.args` is decoded and can't be sent back.
 */
export function jobUpdate(job: Job, args: xdr.ScVal[], changes: Partial<JobUpdate>): JobUpdate {
  const current: JobUpdate = {
    function: job.function,
    args,
    // The registry stores a calendar job's period here but expects 0 back.
    interval: job.schedule.tag === "Interval" ? job.interval : 0n,
    schedule: job.schedule,
    fee_per_run: job.fee_per_run,
    max_fee_per_run: job.max_fee_per_run,
    max_runs: job.max_runs,
    end_at: job.end_at,
    resolver: job.resolver ?? null,
    keepers: job.keepers ?? null,
    after: job.after ?? null,
  };
  return { ...current, ...changes };
}

/** How each changed field is named in the CLI's confirmation. */
const LABELS: Record<keyof JobUpdate, string> = {
  function: "function",
  args: "arguments",
  interval: "interval",
  schedule: "schedule",
  fee_per_run: "fee",
  max_fee_per_run: "max fee",
  max_runs: "run limit",
  end_at: "end",
  resolver: "resolver",
  keepers: "keepers",
  after: "dependency",
};

export function describeChanges(changes: Partial<JobUpdate>): string {
  return (Object.keys(changes) as (keyof JobUpdate)[])
    .filter((k) => k !== "schedule" || changes.interval === undefined)
    .map((k) => LABELS[k])
    .join(", ");
}

function wholeNumber(option: string, raw: string): bigint {
  const value = raw.trim();
  if (!/^\d+$/.test(value)) throw new Error(`${option} must be a whole number (got "${raw}")`);
  return BigInt(value);
}

function addressList(raw: string): string[] {
  const list = raw
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  if (list.length === 0) throw new Error('--keepers needs at least one address, or "any" to allow every keeper');
  return list;
}
