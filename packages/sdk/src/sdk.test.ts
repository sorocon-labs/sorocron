/// <reference types="node" />
import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { nativeToScVal, scValToNative, xdr } from "@stellar/stellar-sdk";
import {
  ERRORS,
  currentFee,
  describeSchedule,
  fetchEvents,
  leaderboard,
  offersTo,
  schedule,
  toExecution,
  topicFilter,
  SoroCronError,
  arg,
  depositFor,
  formatAmount,
  formatDuration,
  jobArgs,
  jobStatus,
  parseAmount,
  parseArg,
  parseContractError,
  runsRemaining,
  ttlGuardianArgs,
  unwrapResult,
  type Job,
} from "./index.js";

const ADDR = "CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4";

function job(overrides: Partial<Job> = {}): Job {
  return {
    id: 0n,
    owner: "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53",
    target: ADDR,
    function: "increment",
    args: [],
    interval: 60n,
    schedule: schedule.interval(),
    next_run: 1_000n,
    fee_per_run: 10n,
    max_fee_per_run: 0n,
    balance: 100n,
    max_runs: 0,
    runs: 0,
    end_at: 0n,
    active: true,
    failures: 0,
    ...overrides,
  };
}

describe("jobStatus", () => {
  it("follows the registry's check order", () => {
    expect(jobStatus(job(), 1_000n)).toBe("due");
    expect(jobStatus(job(), 999n)).toBe("scheduled");
    expect(jobStatus(job({ balance: 9n }), 1_000n)).toBe("underfunded");
    expect(jobStatus(job({ end_at: 1_000n }), 1_000n)).toBe("expired");
    expect(jobStatus(job({ max_runs: 2, runs: 2 }), 1_000n)).toBe("completed");
    // Paused wins over everything else, as in ensure_due.
    expect(jobStatus(job({ active: false, balance: 0n }), 1_000n)).toBe("paused");
    // A job that paused itself after failures is told apart from an owner pause.
    expect(jobStatus(job({ active: false, failures: 3 }), 1_000n)).toBe("failing");
  });
});

describe("runsRemaining and depositFor", () => {
  it("is limited by balance and by max_runs", () => {
    expect(runsRemaining(job())).toBe(10n);
    expect(runsRemaining(job({ max_runs: 5, runs: 2 }))).toBe(3n);
    expect(runsRemaining(job({ max_runs: 50, runs: 2 }))).toBe(10n);
    expect(runsRemaining(job({ max_runs: 2, runs: 5 }))).toBe(0n);
    expect(depositFor(30, 10n)).toBe(300n);
  });
});

describe("formatting", () => {
  it("formats durations with the two largest units", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(90n)).toBe("1m 30s");
    expect(formatDuration(86_400)).toBe("1d");
    expect(formatDuration(90_061)).toBe("1d 1h");
  });

  it("round-trips amounts with 7 decimals", () => {
    expect(formatAmount(15_000_000n)).toBe("1.5");
    expect(formatAmount(10_000_000n)).toBe("1");
    expect(formatAmount(1n)).toBe("0.0000001");
    expect(formatAmount(-25_000_000n)).toBe("-2.5");
    expect(parseAmount("1.5")).toBe(15_000_000n);
    expect(parseAmount("2")).toBe(20_000_000n);
    expect(parseAmount("0.0000001")).toBe(1n);
    expect(() => parseAmount("1.00000001")).toThrow();
    expect(() => parseAmount("abc")).toThrow();
  });
});

describe("args", () => {
  it("encodes typed values", () => {
    expect(scValToNative(arg.u32(7))).toBe(7);
    expect(scValToNative(arg.i128(5n))).toBe(5n);
    expect(scValToNative(arg.address(ADDR))).toBe(ADDR);
    expect(scValToNative(parseArg("u64", "42"))).toBe(42n);
    expect(scValToNative(parseArg("bool", "true"))).toBe(true);
    expect(scValToNative(parseArg("symbol", "hello"))).toBe("hello");
    expect([...scValToNative(parseArg("bytes", "0aff"))]).toEqual([10, 255]);
  });

  it("rejects malformed input", () => {
    expect(() => parseArg("u32", "1.5")).toThrow(/integer/);
    expect(() => parseArg("bool", "yes")).toThrow(/true or false/);
    expect(() => parseArg("bytes", "xyz")).toThrow(/hex/);
  });

  it("builds TTL Guardian args in ledgers", () => {
    const [target, threshold, extendTo] = ttlGuardianArgs(ADDR, 1, 2).map((v) => scValToNative(v));
    expect(target).toBe(ADDR);
    expect(threshold).toBe(17_280);
    expect(extendTo).toBe(34_560);
  });
});

describe("errors", () => {
  it("covers every registry error code without gaps", () => {
    const codes = Object.keys(ERRORS).map(Number);
    expect(codes).toEqual(Array.from({ length: codes.length }, (_, i) => i + 1));
  });

  it("matches the registry's error codes in errors.rs (#218)", () => {
    const src = readFileSync(new URL("../../../contracts/registry/src/errors.rs", import.meta.url), "utf8");
    const body = /pub enum Error \{([\s\S]*?)\}/.exec(src.replace(/\/\/.*$/gm, ""))?.[1];
    expect(body, "pub enum Error not found in errors.rs").toBeDefined();
    const contract = Object.fromEntries([...body!.matchAll(/\b(\w+)\s*=\s*(\d+)/g)].map(([, name, code]) => [Number(code), name]));
    expect(Object.keys(contract).length).toBeGreaterThanOrEqual(35);
    const sdk = Object.fromEntries(Object.entries(ERRORS).map(([code, [name]]) => [Number(code), name]));
    expect(sdk, "ERRORS in packages/sdk/src/errors.ts differs from contracts/registry/src/errors.rs").toEqual(contract);
  });

  it("parses numeric diagnostics and names", () => {
    const fromCode = parseContractError("HostError: Error(Contract, #8)");
    expect(fromCode).toBeInstanceOf(SoroCronError);
    expect(fromCode?.errorName).toBe("InsufficientJobBalance");

    expect(parseContractError({ message: "JobNotDue" })?.code).toBe(7);
    expect(parseContractError(new Error("network timeout"))).toBeUndefined();
  });

  it("unwraps simulation results", () => {
    const ok = { isErr: () => false, unwrap: () => 5n, unwrapErr: () => undefined };
    const err = { isErr: () => true, unwrap: () => undefined, unwrapErr: () => ({ message: "Paused" }) };
    expect(unwrapResult(ok)).toBe(5n);
    expect(unwrapResult(7)).toBe(7);
    expect(() => unwrapResult(err)).toThrow(ERRORS[1][1]);
  });
});

describe("v4 schedules and fees", () => {
  it("builds and describes schedules", () => {
    expect(schedule.daily(12)).toEqual({ tag: "Daily", values: [12, 0] });
    expect(schedule.weekly(0, 9, 30)).toEqual({ tag: "Weekly", values: [0, 9, 30] });
    expect(describeSchedule({ schedule: schedule.interval(), interval: 3_600n })).toBe("every 1h");
    expect(describeSchedule({ schedule: schedule.daily(7, 5), interval: 86_400n })).toBe("daily at 07:05 UTC");
    expect(describeSchedule({ schedule: schedule.weekly(4, 18, 0), interval: 604_800n })).toBe("Fridays at 18:00 UTC");
  });

  it("mirrors the registry's fee ramp", () => {
    const ramped = job({ fee_per_run: 10n, max_fee_per_run: 20n, interval: 60n, next_run: 1_000n, balance: 1_000n });
    expect(currentFee(ramped, 1_000n)).toBe(10n);
    expect(currentFee(ramped, 1_030n)).toBe(15n);
    expect(currentFee(ramped, 5_000n)).toBe(20n);
    expect(currentFee({ ...ramped, balance: 12n }, 5_000n)).toBe(12n);
    expect(currentFee(job(), 9_999n)).toBe(10n);
  });
});

describe("events", () => {
  const event = (keeper: string, fee: bigint, success: boolean, lateness: bigint) => ({
    name: "job_executed",
    topics: [1n, keeper],
    data: { success, fee, protocol_fee: fee / 10n, run: 1, next_run: 60n, lateness, failures: success ? 0 : 1 },
    ledger: 5,
    closedAt: "2026-10-07T00:00:00Z",
    txHash: "abc",
    id: "1",
  });

  it("decodes execution receipts", () => {
    const x = toExecution(event("GA", 100n, true, 4n))!;
    expect(x).toMatchObject({ jobId: 1n, keeper: "GA", success: true, fee: 100n, protocolFee: 10n, lateness: 4n });
    expect(toExecution({ ...event("GA", 1n, true, 0n), name: "job_created" })).toBeUndefined();
  });

  it("ranks keepers by runs, then earnings", () => {
    const rows = leaderboard(
      [
        event("GA", 100n, true, 2n),
        event("GB", 100n, true, 0n),
        event("GB", 50n, false, 6n),
        event("GC", 1_000n, true, 0n),
      ].map((e) => toExecution(e)!),
    );
    expect(rows.map((r) => r.keeper)).toEqual(["GB", "GC", "GA"]);
    expect(rows[0]).toMatchObject({ runs: 2, failedRuns: 1, earned: 135n, averageLateness: 3n });
  });

  it("finds jobs offered to an account, newest offer per job", () => {
    const offer = (job: bigint, proposed: string, id: string) => ({
      name: "job_owner_proposed",
      topics: [job],
      data: { owner: "GOWNER", proposed },
      ledger: 5,
      closedAt: "2026-10-07T00:00:00Z",
      txHash: "abc",
      id,
    });
    const events = [
      offer(1n, "GNEW", "1"),
      offer(2n, "GNEW", "2"),
      // Job 2's owner withdrew the offer by proposing themselves.
      offer(2n, "GOWNER", "3"),
      offer(3n, "GOTHER", "4"),
      { ...offer(4n, "GNEW", "5"), name: "job_owner_changed" },
    ];
    expect(offersTo(events, "GNEW")).toEqual([1n]);
    expect(offersTo(events, "GOTHER")).toEqual([3n]);
  });

  it("clamps the start to the server's window, with room for it to move", async () => {
    const calls: { startLedger?: number; topics?: unknown }[] = [];
    const server = {
      async getEvents(req: { startLedger?: number; filters: { topics?: unknown }[] }) {
        calls.push({ startLedger: req.startLedger, topics: req.filters[0].topics });
        if (req.startLedger! < 5_214_911) {
          throw { code: -32600, message: "startLedger must be within the ledger range: 5214911 - 5220979" };
        }
        return { events: [], latestLedger: 5_220_979, cursor: "c" };
      },
    };
    const topics = [topicFilter("job_owner_proposed", 1)];
    const page = await fetchEvents(server as never, "CREG", { startLedger: 5_100_000, topics });
    expect(calls).toEqual([
      { startLedger: 5_100_000, topics },
      { startLedger: 5_214_923, topics },
    ]);
    expect(page).toEqual({ events: [], latestLedger: 5_220_979, cursor: "c" });
  });

  it("builds server-side topic filters", () => {
    const [name, ...rest] = topicFilter("job_owner_proposed", 1);
    expect(scValToNative(xdr.ScVal.fromXDR(name, "base64"))).toBe("job_owner_proposed");
    expect(rest).toEqual(["*"]);
  });
});

describe("jobArgs", () => {
  const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });

  it("returns a job's stored arguments without decoding them", () => {
    const args = [nativeToScVal(1, { type: "u32" }), nativeToScVal(1n, { type: "u64" }), xdr.ScVal.scvSymbol("go")];
    const job = xdr.ScVal.scvMap([
      entry("after", xdr.ScVal.scvVoid()),
      entry("args", xdr.ScVal.scvVec(args)),
      entry("function", xdr.ScVal.scvSymbol("bump")),
    ]);
    const found = jobArgs(job)!;
    expect(found.map((v) => v.type)).toEqual(["scvU32", "scvU64", "scvSymbol"]);
    expect(found.map((v) => v.toXDR("base64"))).toEqual(args.map((v) => v.toXDR("base64")));
    expect(jobArgs(xdr.ScVal.scvMap([entry("args", xdr.ScVal.scvVec([]))]))).toEqual([]);
  });

  it("is undefined for a job that doesn't exist", () => {
    expect(jobArgs(xdr.ScVal.scvVoid())).toBeUndefined();
    expect(jobArgs(undefined)).toBeUndefined();
    expect(jobArgs(xdr.ScVal.scvMap([entry("function", xdr.ScVal.scvSymbol("bump"))]))).toBeUndefined();
  });
});
