/**
 * `jobs create --dry-run` and `jobs update --dry-run` (#324): simulate the
 * call, print what would be sent, and send nothing.
 */
import { describeSchedule, formatAmount, type JobParams, type JobUpdate } from "@sorocron/sdk";
import { scValToNative, type xdr } from "@stellar/stellar-sdk";
import { details } from "./format.js";

/** The client calls a dry run makes: simulations only, never a send. */
export interface DryRunClient {
  prepareCreateJob(params: JobParams, deposit: bigint): Promise<{ result: bigint; resourceFee: bigint }>;
  prepareUpdateJob(jobId: bigint, update: JobUpdate): Promise<{ result: void; resourceFee: bigint }>;
}

export interface DryRunView {
  dry_run: true;
  /** The registry function that would be called. */
  call: "create_job" | "update_job";
  job_id?: bigint;
  target?: string;
  function: string;
  /** Arguments decoded to native values. */
  args: unknown[];
  schedule: string;
  interval: bigint;
  start_at?: bigint;
  fee_per_run: bigint;
  max_fee_per_run: bigint;
  max_runs: number;
  end_at: bigint;
  resolver: string | null;
  after: bigint | null;
  keepers: string[] | null;
  /** XLM that would move into escrow (create only). */
  deposit?: bigint;
  /** Resource fee the simulation reported, in stroops. */
  simulated_fee: bigint;
  /** The id `create_job` would return, from the simulation. */
  simulated_job_id?: bigint;
}

function decodeArgs(args: xdr.ScVal[]): unknown[] {
  return args.map((a) => {
    try {
      return scValToNative(a);
    } catch {
      return a.toXDR("base64");
    }
  });
}

function common(p: JobUpdate) {
  return {
    function: p.function,
    args: decodeArgs(p.args),
    schedule: describeSchedule({ schedule: p.schedule, interval: p.interval }),
    interval: p.interval,
    fee_per_run: p.fee_per_run,
    max_fee_per_run: p.max_fee_per_run,
    max_runs: p.max_runs,
    end_at: p.end_at,
    resolver: p.resolver ?? null,
    after: p.after ?? null,
    keepers: p.keepers?.length ? p.keepers : null,
  };
}

/** Simulates `create_job`; throws the registry's error if it would be rejected. */
export async function dryRunCreate(cron: DryRunClient, params: JobParams, deposit: bigint): Promise<DryRunView> {
  const prepared = await cron.prepareCreateJob(params, deposit);
  return {
    dry_run: true,
    call: "create_job",
    target: params.target,
    ...common(params),
    start_at: params.start_at,
    deposit,
    simulated_fee: prepared.resourceFee,
    simulated_job_id: prepared.result,
  };
}

/** Simulates `update_job`; throws the registry's error if it would be rejected. */
export async function dryRunUpdate(cron: DryRunClient, jobId: bigint, update: JobUpdate): Promise<DryRunView> {
  const prepared = await cron.prepareUpdateJob(jobId, update);
  return { dry_run: true, call: "update_job", job_id: jobId, ...common(update), simulated_fee: prepared.resourceFee };
}

const xlm = (v: bigint) => `${formatAmount(v)} XLM`;
const show = (v: unknown) => (typeof v === "bigint" ? `${v}` : JSON.stringify(v, (_, x) => (typeof x === "bigint" ? `${x}` : x)));

/** The text a dry run prints. */
export function dryRunText(view: DryRunView): string {
  const rows: [string, string][] = [];
  if (view.job_id !== undefined) rows.push(["Job", `#${view.job_id}`]);
  if (view.target) rows.push(["Contract", view.target]);
  rows.push(
    ["Call", `${view.function}(${view.args.map(show).join(", ")})`],
    ["Schedule", view.schedule],
    ["Fee per run", view.max_fee_per_run ? `${xlm(view.fee_per_run)}, up to ${xlm(view.max_fee_per_run)} when late` : xlm(view.fee_per_run)],
    ["Run limit", view.max_runs ? String(view.max_runs) : "none"],
    ["Ends", view.end_at ? new Date(Number(view.end_at) * 1000).toISOString() : "never"],
    ["Resolver", view.resolver ?? "none"],
    ["Follows job", view.after === null ? "none" : `#${view.after}`],
    ["Keepers", view.keepers ? view.keepers.join(", ") : "any staked keeper"],
  );
  if (view.start_at) rows.push(["First run", new Date(Number(view.start_at) * 1000).toISOString()]);
  if (view.deposit !== undefined) rows.push(["Deposit", xlm(view.deposit)]);
  rows.push(["Simulated fee", `${xlm(view.simulated_fee)} (resource fee)`]);
  if (view.simulated_job_id !== undefined) rows.push(["Would create", `job #${view.simulated_job_id}`]);
  return `Dry run of ${view.call}: the registry accepts this; nothing was sent.\n${details(rows)}`;
}
