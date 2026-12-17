import { describe, expect, it, vi } from "vitest";
import { scValToNative } from "@stellar/stellar-sdk";
import { SoroCron, schedule, type Job } from "@sorocron/sdk";
import { program } from "./cli.js";
import { details, table } from "./format.js";
import { loadJobsForList } from "./listJobs.js";
import { JOB_STATUSES, parseArgSpec, parseDaily, parseDuration, parseStatus, parseTime, parseWeekly } from "./parse.js";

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

  it("uses jobsByOwner + getJob when owner is set and skips undefined entries", async () => {
    const owned = makeJob(7n, OWNER);
    const allJobs = vi.fn(async () => [owned, makeJob(8n, OTHER)]);
    const jobsByOwner = vi.fn(async () => [7n, 99n]);
    const getJob = vi.fn(async (id: bigint) => (id === 7n ? owned : undefined));

    const result = await loadJobsForList({ allJobs, jobsByOwner, getJob }, OWNER);

    expect(result).toEqual([owned]);
    expect(jobsByOwner).toHaveBeenCalledWith(OWNER);
    expect(getJob).toHaveBeenCalledTimes(2);
    expect(allJobs).not.toHaveBeenCalled();
  });

  it("falls back to allJobs when no owner filter is given", async () => {
    const jobs = [makeJob(1n, OWNER), makeJob(2n, OTHER)];
    const allJobs = vi.fn(async () => jobs);
    const jobsByOwner = vi.fn(async () => []);
    const getJob = vi.fn(async () => undefined);

    const result = await loadJobsForList({ allJobs, jobsByOwner, getJob });

    expect(result).toEqual(jobs);
    expect(allJobs).toHaveBeenCalledTimes(1);
    expect(jobsByOwner).not.toHaveBeenCalled();
  });

  it("does not call allJobs when `jobs list --owner` runs through the CLI", async () => {
    const owned = makeJob(4n, OWNER);
    const allJobs = vi.fn(async () => [owned, makeJob(5n, OTHER)]);
    const jobsByOwner = vi.fn(async () => [4n]);
    const getJob = vi.fn(async (id: bigint) => (id === 4n ? owned : undefined));

    const connectSpy = vi.spyOn(SoroCron, "connect").mockResolvedValue({
      allJobs,
      jobsByOwner,
      getJob,
    } as never);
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
      expect(jobsByOwner).toHaveBeenCalledWith(OWNER);
      expect(getJob).toHaveBeenCalledWith(4n);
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
