import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair, nativeToScVal } from "@stellar/stellar-sdk";
import { SoroCron, schedule, type Job } from "@sorocron/sdk";
import { program } from "./cli.js";

const TARGET = "CAS3J7GYLGXMF6TDJBBYYSE3HQ6BBSMLNUQ34T6TZMYMW2EVH34XOWMA";

/** Runs the CLI with a mocked registry and a throwaway key; returns stdout. */
async function runCli(argv: string[], registry: Record<string, unknown>) {
  const connectSpy = vi.spyOn(SoroCron, "connect").mockResolvedValue(registry as never);
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const errSpy = vi.spyOn(console, "error").mockImplementation(() => {});
  const saved = { key: process.env.STELLAR_SECRET_KEY, network: process.env.STELLAR_NETWORK };
  process.env.STELLAR_SECRET_KEY = Keypair.random().secret();
  process.env.STELLAR_NETWORK = "testnet";
  try {
    await program.parseAsync(["node", "sorocron", ...argv]);
    return logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
  } finally {
    connectSpy.mockRestore();
    logSpy.mockRestore();
    errSpy.mockRestore();
    program.setOptionValue("json", undefined);
    if (saved.key === undefined) delete process.env.STELLAR_SECRET_KEY;
    else process.env.STELLAR_SECRET_KEY = saved.key;
    if (saved.network === undefined) delete process.env.STELLAR_NETWORK;
    else process.env.STELLAR_NETWORK = saved.network;
  }
}

/** A registry whose send methods must never be called. */
function registry() {
  return {
    createJob: vi.fn(async () => ({ hash: "nope", result: 1n })),
    updateJob: vi.fn(async () => ({ hash: "nope", result: undefined })),
    prepareCreateJob: vi.fn(async () => ({ result: 12n, resourceFee: 54_321n, send: vi.fn() })),
    prepareUpdateJob: vi.fn(async () => ({ result: undefined, resourceFee: 11_111n, send: vi.fn() })),
    suggestFee: vi.fn(async () => {
      throw new Error("no estimate in tests");
    }),
    getJob: vi.fn(),
    getJobArgs: vi.fn(),
  };
}

describe("jobs create --dry-run (#324)", () => {
  afterEach(() => vi.restoreAllMocks());

  const CREATE = ["jobs", "create", "--target", TARGET, "--function", "increment", "--arg", "u32:1", "--daily", "09:30", "--fee", "0.5", "--runs", "4"];

  it("simulates and prints the schedule in words, the deposit and the simulated fee, sending nothing", async () => {
    const cron = registry();
    const output = await runCli([...CREATE, "--dry-run"], cron);

    expect(cron.createJob).not.toHaveBeenCalled();
    expect(cron.prepareCreateJob).toHaveBeenCalledTimes(1);
    const [params, deposit] = cron.prepareCreateJob.mock.calls[0] as unknown as [{ function: string; schedule: unknown }, bigint];
    expect(params.function).toBe("increment");
    expect(params.schedule).toEqual(schedule.daily(9, 30));
    expect(deposit).toBe(20_000_000n);

    expect(output).toContain("nothing was sent");
    expect(output).toMatch(/Schedule\s+daily at 09:30/i);
    expect(output).toMatch(/Call\s+increment\(1\)/);
    expect(output).toMatch(/Deposit\s+2 XLM/);
    expect(output).toMatch(/Simulated fee\s+0\.0054321 XLM/);
    expect(output).toMatch(/Would create\s+job #12/);
  });

  it("prints the same as JSON with --json", async () => {
    const cron = registry();
    const output = await runCli(["--json", ...CREATE, "--dry-run"], cron);
    expect(cron.createJob).not.toHaveBeenCalled();
    const view = JSON.parse(output);
    expect(view).toMatchObject({
      dry_run: true,
      call: "create_job",
      function: "increment",
      args: [1],
      deposit: "20000000",
      simulated_fee: "54321",
      simulated_job_id: "12",
    });
    expect(view.schedule).toMatch(/09:30/);
  });

  it("still creates the job without --dry-run", async () => {
    const cron = registry();
    await runCli(CREATE, cron);
    expect(cron.createJob).toHaveBeenCalledTimes(1);
    expect(cron.prepareCreateJob).not.toHaveBeenCalled();
  });
});

describe("jobs update --dry-run (#324)", () => {
  afterEach(() => vi.restoreAllMocks());

  const existing = {
    id: 7n,
    owner: "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53",
    target: TARGET,
    function: "increment",
    args: [1],
    interval: 3_600n,
    schedule: schedule.interval(),
    next_run: 0n,
    fee_per_run: 1_000_000n,
    max_fee_per_run: 0n,
    balance: 0n,
    max_runs: 0,
    runs: 0,
    end_at: 0n,
    active: true,
    failures: 0,
  } as unknown as Job;

  it("simulates the update and prints the new settings, sending nothing", async () => {
    const cron = registry();
    cron.getJob.mockResolvedValue(existing);
    cron.getJobArgs.mockResolvedValue([nativeToScVal(1, { type: "u32" })]);
    const output = await runCli(["jobs", "update", "7", "--fee", "0.25", "--every", "2h", "--dry-run"], cron);

    expect(cron.updateJob).not.toHaveBeenCalled();
    expect(cron.prepareUpdateJob).toHaveBeenCalledTimes(1);
    const [jobId, update] = cron.prepareUpdateJob.mock.calls[0] as unknown as [bigint, { fee_per_run: bigint; interval: bigint }];
    expect(jobId).toBe(7n);
    expect(update.fee_per_run).toBe(2_500_000n);
    expect(update.interval).toBe(7_200n);
    expect(output).toMatch(/Job\s+#7/);
    expect(output).toMatch(/Schedule\s+every 2h/);
    expect(output).toMatch(/Fee per run\s+0\.25 XLM/);
    expect(output).toMatch(/Simulated fee\s+0\.0011111 XLM/);
  });
});
