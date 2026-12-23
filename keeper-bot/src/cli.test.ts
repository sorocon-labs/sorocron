import { describe, expect, it, vi } from "vitest";
import { Keypair, nativeToScVal, scValToNative } from "@stellar/stellar-sdk";
import { SoroCron, schedule, type Job, type JobUpdate } from "@sorocron/sdk";
import { program } from "./cli.js";
import { details, table } from "./format.js";
import { describeChanges, jobUpdate, parseUpdateOptions } from "./jobUpdate.js";
import { loadJobsForList } from "./listJobs.js";
import { JOB_STATUSES, parseArgSpec, parseDaily, parseDuration, parseMonthly, parseStatus, parseTime, parseWeekly } from "./parse.js";

describe("CLI parsing", () => {
  it("parses durations", () => {
    expect(parseDuration("90")).toBe(90n);
    expect(parseDuration("30s")).toBe(30n);
    expect(parseDuration("15m")).toBe(900n);
    expect(parseDuration("1h30m")).toBe(5_400n);
    expect(parseDuration("1d")).toBe(86_400n);
    expect(() => parseDuration("soon")).toThrow(/duration/);
    expect(() => parseDuration("1h banana")).toThrow();
  });

  it("parses calendar schedules", () => {
    expect(parseDaily("12:00")).toEqual({ tag: "Daily", values: [12, 0] });
    expect(parseWeekly("mon@09:30")).toEqual({ tag: "Weekly", values: [0, 9, 30] });
    expect(parseWeekly("Friday@18:05")).toEqual({ tag: "Weekly", values: [4, 18, 5] });
    expect(parseMonthly("1@09:00")).toEqual({ tag: "Monthly", values: [1, 9, 0] });
    expect(parseMonthly("31@23:59")).toEqual({ tag: "Monthly", values: [31, 23, 59] });
    expect(() => parseMonthly("0@09:00")).toThrow();
    expect(() => parseMonthly("32@09:00")).toThrow();
    expect(() => parseDaily("25:00")).toThrow();
    expect(() => parseWeekly("someday@09:00")).toThrow();
  });

  it("parses typed arguments", () => {
    expect(scValToNative(parseArgSpec("u32:7"))).toBe(7);
    expect(scValToNative(parseArgSpec("i128:-5"))).toBe(-5n);
    expect(scValToNative(parseArgSpec("symbol:hello"))).toBe("hello");
    expect(() => parseArgSpec("7")).toThrow(/type:value/);
    expect(() => parseArgSpec("float:1.5")).toThrow(/type:value/);
  });

  it("parses job statuses and rejects typos", () => {
    for (const status of JOB_STATUSES) expect(parseStatus(status)).toBe(status);
    expect(parseStatus(" Paused ")).toBe("paused");
    expect(() => parseStatus("paues")).toThrow(/Unknown status "paues" \(use one of: due, scheduled/);
  });

  it("parses times", () => {
    expect(parseTime("1700000000")).toBe(1_700_000_000n);
    expect(parseTime("2023-11-14T22:13:20Z")).toBe(1_700_000_000n);
    expect(() => parseTime("tomorrow")).toThrow(/date/);
  });
});

describe("CLI output", () => {
  it("aligns tables, right-aligning numeric columns", () => {
    const out = table(
      ["ID", "CALL", "RUNS LEFT"],
      [
        [3n, "increment()", 10n],
        [12n, "extend()", 9n],
      ],
    );
    expect(out.split("\n")).toEqual([
      "ID  CALL         RUNS LEFT",
      "--  -----------  ---------",
      " 3  increment()         10",
      "12  extend()             9",
    ]);
  });

  it("prints aligned details", () => {
    expect(details([["Job", "#1"], ["Resolver", null]])).toBe("Job       #1\nResolver  -");
  });
});

function makeJob(id: bigint, owner: string): Job {
  const future = BigInt(Math.floor(Date.now() / 1000) + 3600);
  return {
    id,
    owner,
    target: "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4",
    function: "tick",
    args: [],
    interval: 3600n,
    schedule: schedule.interval(),
    next_run: future,
    runs: 0,
    max_runs: 10,
    failures: 0,
    fee_per_run: 1_000_000n,
    max_fee_per_run: 0n,
    balance: 10_000_000n,
    active: true,
    end_at: 0n,
  };
}

describe("jobs list --owner (#206)", () => {
  const OWNER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF";
  const OTHER = "GBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBJ4D";

  it("uses the SDK's jobsOf when owner is set (#328)", async () => {
    const owned = makeJob(7n, OWNER);
    const allJobs = vi.fn(async () => [owned, makeJob(8n, OTHER)]);
    const jobsOf = vi.fn(async () => [owned]);

    const result = await loadJobsForList({ allJobs, jobsOf }, OWNER);

    expect(result).toEqual([owned]);
    expect(jobsOf).toHaveBeenCalledWith(OWNER);
    expect(allJobs).not.toHaveBeenCalled();
  });

  it("falls back to allJobs when no owner filter is given", async () => {
    const jobs = [makeJob(1n, OWNER), makeJob(2n, OTHER)];
    const allJobs = vi.fn(async () => jobs);
    const jobsOf = vi.fn(async () => []);

    const result = await loadJobsForList({ allJobs, jobsOf });

    expect(result).toEqual(jobs);
    expect(allJobs).toHaveBeenCalledTimes(1);
    expect(jobsOf).not.toHaveBeenCalled();
  });

  it("does not call allJobs when `jobs list --owner` runs through the CLI", async () => {
    const owned = makeJob(4n, OWNER);
    const allJobs = vi.fn(async () => [owned, makeJob(5n, OTHER)]);
    // The real jobsOf, over a registry whose owner index also holds a
    // job that no longer exists.
    const client = {
      allJobs,
      jobsByOwner: vi.fn(async () => [99n, 4n]),
      getJob: vi.fn(async (id: bigint) => (id === 4n ? owned : undefined)),
    };
    const jobsOf = vi.fn((owner: string) => SoroCron.prototype.jobsOf.call(client as never, owner));

    const connectSpy = vi.spyOn(SoroCron, "connect").mockResolvedValue({ ...client, jobsOf } as never);
    const logs: string[] = [];
    const logSpy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      logs.push(args.map(String).join(" "));
    });
    const prevNet = process.env.STELLAR_NETWORK;
    const prevReg = process.env.SOROCRON_REGISTRY_ID;
    process.env.STELLAR_NETWORK = "testnet";
    process.env.SOROCRON_REGISTRY_ID = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAFCT4";

    try {
      await program.parseAsync(["node", "sorocron", "jobs", "list", "--owner", OWNER]);
      expect(jobsOf).toHaveBeenCalledWith(OWNER);
      expect(client.jobsByOwner).toHaveBeenCalledWith(OWNER);
      expect(client.getJob).toHaveBeenCalledWith(4n);
      expect(client.getJob).toHaveBeenCalledWith(99n);
      expect(allJobs).not.toHaveBeenCalled();
      const output = logs.join("\n");
      expect(output).toContain("4");
      expect(output).toContain("tick()");
    } finally {
      connectSpy.mockRestore();
      logSpy.mockRestore();
      if (prevNet === undefined) delete process.env.STELLAR_NETWORK;
      else process.env.STELLAR_NETWORK = prevNet;
      if (prevReg === undefined) delete process.env.SOROCRON_REGISTRY_ID;
      else process.env.SOROCRON_REGISTRY_ID = prevReg;
    }
  });
});

describe("jobs update (#207)", () => {
  const RESOLVER = "CBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBV6Y";
  const KEEPER_A = Keypair.random().publicKey();
  const KEEPER_B = Keypair.random().publicKey();

  it("maps each option to its JobUpdate field", () => {
    const cases: [Parameters<typeof parseUpdateOptions>[0], Partial<JobUpdate>][] = [
      [{ fee: "0.5" }, { fee_per_run: 5_000_000n }],
      [{ maxFee: "1" }, { max_fee_per_run: 10_000_000n }],
      [{ every: "30m" }, { interval: 1_800n, schedule: schedule.interval() }],
      [{ runs: "48" }, { max_runs: 48 }],
      [{ end: "1700000000" }, { end_at: 1_700_000_000n }],
      [{ end: "2023-11-14T22:13:20Z" }, { end_at: 1_700_000_000n }],
      [{ resolver: RESOLVER }, { resolver: RESOLVER }],
      [{ after: "3" }, { after: 3n }],
      [{ keepers: `${KEEPER_A}, ${KEEPER_B}` }, { keepers: [KEEPER_A, KEEPER_B] }],
      [{}, {}],
    ];
    for (const [options, fields] of cases) expect(parseUpdateOptions(options)).toEqual(fields);
  });

  it("clears optional settings and limits", () => {
    expect(parseUpdateOptions({ maxFee: "0", runs: "0", end: "never", resolver: "none", after: "none", keepers: "any" })).toEqual({
      max_fee_per_run: 0n,
      max_runs: 0,
      end_at: 0n,
      resolver: null,
      after: null,
      keepers: null,
    });
  });

  it("rejects malformed values", () => {
    expect(() => parseUpdateOptions({ runs: "-1" })).toThrow(/--runs must be a whole number/);
    expect(() => parseUpdateOptions({ runs: "4294967296" })).toThrow(/--runs must be at most/);
    expect(() => parseUpdateOptions({ after: "seven" })).toThrow(/--after must be a whole number/);
    expect(() => parseUpdateOptions({ keepers: " , " })).toThrow(/--keepers needs at least one address/);
    expect(() => parseUpdateOptions({ every: "soon" })).toThrow(/duration/);
    expect(() => parseUpdateOptions({ end: "tomorrow" })).toThrow(/date/);
  });

  // Stored arguments keep their types; a decoded copy would not (u32 vs u64).
  const storedArgs = [nativeToScVal(1, { type: "u32" }), nativeToScVal(2n, { type: "u64" })];
  const existing: Job = {
    ...makeJob(7n, KEEPER_A),
    function: "harvest",
    args: [1, 2n],
    max_fee_per_run: 2_000_000n,
    end_at: 1_900_000_000n,
    resolver: RESOLVER,
    keepers: [KEEPER_A],
    after: 3n,
  };

  it("keeps every setting the options leave out, and the stored arguments", () => {
    expect(jobUpdate(existing, storedArgs, { fee_per_run: 5_000_000n })).toEqual({
      function: "harvest",
      args: storedArgs,
      interval: 3_600n,
      schedule: schedule.interval(),
      fee_per_run: 5_000_000n,
      max_fee_per_run: 2_000_000n,
      max_runs: 10,
      end_at: 1_900_000_000n,
      resolver: RESOLVER,
      keepers: [KEEPER_A],
      after: 3n,
    });
    expect(jobUpdate(existing, storedArgs, {}).args[1]).toBe(storedArgs[1]);
  });

  it("sends a calendar job's interval as 0 unless --every switches it to an interval", () => {
    const daily: Job = { ...existing, schedule: schedule.daily(12, 0), interval: 86_400n };
    const kept = jobUpdate(daily, storedArgs, parseUpdateOptions({ runs: "5" }));
    expect(kept.schedule).toEqual(schedule.daily(12, 0));
    expect(kept.interval).toBe(0n);

    const switched = jobUpdate(daily, storedArgs, parseUpdateOptions({ every: "1h" }));
    expect(switched.schedule).toEqual(schedule.interval());
    expect(switched.interval).toBe(3_600n);
  });

  it("names the changed settings", () => {
    expect(describeChanges(parseUpdateOptions({ fee: "1", every: "1h", keepers: "any" }))).toBe("fee, interval, keepers");
  });

  /** Runs the CLI with a mocked registry and a throwaway key. */
  async function runCli(argv: string[], registry: Record<string, unknown>) {
    const connectSpy = vi.spyOn(SoroCron, "connect").mockResolvedValue(registry as never);
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
    const saved = { key: process.env.STELLAR_SECRET_KEY, network: process.env.STELLAR_NETWORK };
    process.env.STELLAR_SECRET_KEY = Keypair.random().secret();
    process.env.STELLAR_NETWORK = "testnet";
    try {
      await program.parseAsync(["node", "sorocron", ...argv]);
      return logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
    } finally {
      connectSpy.mockRestore();
      logSpy.mockRestore();
      if (saved.key === undefined) delete process.env.STELLAR_SECRET_KEY;
      else process.env.STELLAR_SECRET_KEY = saved.key;
      if (saved.network === undefined) delete process.env.STELLAR_NETWORK;
      else process.env.STELLAR_NETWORK = saved.network;
    }
  }

  it("sends the job's own settings with only the given fields changed", async () => {
    const getJob = vi.fn(async () => existing);
    const getJobArgs = vi.fn(async () => storedArgs);
    const updateJob = vi.fn(async () => ({ hash: "abc", result: undefined }));
    const output = await runCli(["jobs", "update", "7", "--fee", "0.5", "--keepers", "any", "--after", "none"], {
      getJob,
      getJobArgs,
      updateJob,
    });

    expect(getJob).toHaveBeenCalledWith(7n);
    expect(getJobArgs).toHaveBeenCalledWith(7n);
    expect(updateJob).toHaveBeenCalledTimes(1);
    expect(updateJob).toHaveBeenCalledWith(7n, {
      ...jobUpdate(existing, storedArgs, {}),
      fee_per_run: 5_000_000n,
      keepers: null,
      after: null,
    });
    expect(output).toContain("Updated job #7: fee, dependency, keepers.");
  });

  it("refuses an update with no options, and a job that doesn't exist", async () => {
    const updateJob = vi.fn();
    await expect(runCli(["jobs", "update", "7"], { updateJob })).rejects.toThrow(/Nothing to update/);
    await expect(
      runCli(["jobs", "update", "9", "--fee", "1"], {
        getJob: async () => undefined,
        getJobArgs: async () => undefined,
        updateJob,
      }),
    ).rejects.toThrow(/Job 9 doesn't exist/);
    expect(updateJob).not.toHaveBeenCalled();
  });
});
