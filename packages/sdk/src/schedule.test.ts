import { describe, expect, it } from "vitest";
import type { Job } from "./types.js";
import {
  currentFee,
  depositFor,
  describeSchedule,
  formatAmount,
  formatDuration,
  jobStatus,
  parseAmount,
  runsRemaining,
  schedule,
} from "./schedule.js";

/** A due, funded interval job: 10 runs' worth of balance, unlimited runs. */
function job(over: Partial<Job> = {}): Job {
  return {
    id: 0n,
    owner: "GOWNER",
    target: "CTARGET",
    function: "run",
    args: [],
    interval: 3_600n,
    schedule: schedule.interval(),
    next_run: 1_000n,
    fee_per_run: 100n,
    max_fee_per_run: 0n,
    balance: 1_000n,
    max_runs: 0,
    runs: 0,
    end_at: 0n,
    active: true,
    failures: 0,
    ...over,
  };
}

describe("jobStatus", () => {
  it("checks in the registry's order", () => {
    // Paused wins over everything else, even a finished, empty job.
    expect(jobStatus(job({ active: false, max_runs: 1, runs: 1, balance: 0n }), 2_000n)).toBe("paused");
    // Completed before expired, expired before underfunded.
    expect(jobStatus(job({ max_runs: 1, runs: 1, end_at: 500n }), 2_000n)).toBe("completed");
    expect(jobStatus(job({ end_at: 500n, balance: 0n }), 2_000n)).toBe("expired");
    expect(jobStatus(job({ balance: 0n, next_run: 5_000n }), 2_000n)).toBe("underfunded");
  });

  it("treats max_runs = 0 as unlimited and end_at = 0 as never", () => {
    expect(jobStatus(job({ max_runs: 0, runs: 1_000_000 }), 2_000n)).toBe("due");
    expect(jobStatus(job({ end_at: 0n }), 2n ** 63n)).toBe("due");
  });

  it("is due exactly at next_run and expired exactly at end_at", () => {
    expect(jobStatus(job(), 999n)).toBe("scheduled");
    expect(jobStatus(job(), 1_000n)).toBe("due");
    expect(jobStatus(job({ end_at: 1_000n }), 999n)).toBe("scheduled");
    expect(jobStatus(job({ end_at: 1_000n }), 1_000n)).toBe("expired");
  });

  it("is funded with exactly one run's fee", () => {
    expect(jobStatus(job({ balance: 100n }), 1_000n)).toBe("due");
    expect(jobStatus(job({ balance: 99n }), 1_000n)).toBe("underfunded");
  });

  it("tells a failing job from one its owner paused", () => {
    expect(jobStatus(job({ active: false }), 1_000n)).toBe("paused");
    expect(jobStatus(job({ active: false, failures: 1 }), 1_000n)).toBe("failing");
  });
});

describe("runsRemaining", () => {
  it("is what the balance pays for when runs are unlimited (max_runs = 0)", () => {
    expect(runsRemaining(job({ max_runs: 0, balance: 1_050n }))).toBe(10n);
  });

  it("is capped by the runs left", () => {
    expect(runsRemaining(job({ max_runs: 4, runs: 1 }))).toBe(3n);
    expect(runsRemaining(job({ max_runs: 4, runs: 4 }))).toBe(0n);
    // More runs than max_runs (after an update lowered it) is zero, not negative.
    expect(runsRemaining(job({ max_runs: 4, runs: 6 }))).toBe(0n);
  });

  it("is zero for a free job rather than dividing by zero", () => {
    expect(runsRemaining(job({ fee_per_run: 0n }))).toBe(0n);
  });
});

describe("depositFor", () => {
  it("multiplies runs by the fee", () => {
    expect(depositFor(3, 100n)).toBe(300n);
    expect(depositFor(3n, 100n)).toBe(300n);
    expect(depositFor(0, 100n)).toBe(0n);
    expect(depositFor(5, 0n)).toBe(0n);
  });

  it("stays exact past Number.MAX_SAFE_INTEGER", () => {
    expect(depositFor(1_000_000n, 10n ** 18n)).toBe(10n ** 24n);
  });
});

describe("formatDuration", () => {
  it("keeps the two largest units", () => {
    expect(formatDuration(0)).toBe("0s");
    expect(formatDuration(-5)).toBe("0s");
    expect(formatDuration(59)).toBe("59s");
    expect(formatDuration(90)).toBe("1m 30s");
    expect(formatDuration(3_600n)).toBe("1h");
    expect(formatDuration(86_400)).toBe("1d");
    expect(formatDuration(90_061)).toBe("1d 1h");
  });
});

describe("formatAmount and parseAmount", () => {
  it("round-trip with 7 decimals by default", () => {
    expect(formatAmount(15_000_000n)).toBe("1.5");
    expect(formatAmount(10_000_000n)).toBe("1");
    expect(formatAmount(1n)).toBe("0.0000001");
    expect(formatAmount(-25_000_000n)).toBe("-2.5");
    expect(parseAmount("1.5")).toBe(15_000_000n);
    expect(parseAmount(" 2 ")).toBe(20_000_000n);
    expect(parseAmount("3.")).toBe(30_000_000n);
    expect(parseAmount(formatAmount(123_456_789n))).toBe(123_456_789n);
  });

  it("honour other decimals", () => {
    expect(formatAmount(1_500n, 3)).toBe("1.5");
    expect(parseAmount("1.5", 3)).toBe(1_500n);
    expect(formatAmount(42n, 0)).toBe("42");
  });

  it("reject bad input", () => {
    expect(() => parseAmount("abc")).toThrow('Not an amount: "abc"');
    expect(() => parseAmount("-1")).toThrow("Not an amount");
    expect(() => parseAmount("1.12345678")).toThrow("At most 7 decimal places");
  });

  it("accept a fraction with no whole part (#326)", () => {
    expect(parseAmount(".5")).toBe(5_000_000n);
    expect(parseAmount("0.5")).toBe(5_000_000n);
    expect(parseAmount("0.50")).toBe(5_000_000n);
    expect(parseAmount(" .5 ")).toBe(5_000_000n);
    expect(parseAmount(".0000001")).toBe(1n);
    expect(parseAmount(".25", 2)).toBe(25n);
  });

  it("still refuse a bare point, empty input, signs and exponents (#326)", () => {
    for (const bad of [".", " . ", "", "   ", "-1", "+1", "-.5", "1e3", ".5e1", "..5", "1.2.3"]) {
      expect(() => parseAmount(bad), JSON.stringify(bad)).toThrow(`Not an amount: "${bad}"`);
    }
    expect(() => parseAmount(".12345678")).toThrow("At most 7 decimal places");
  });
});

describe("describeSchedule", () => {
  it("describes intervals", () => {
    expect(describeSchedule(job())).toBe("every 1h");
    expect(describeSchedule({ schedule: schedule.interval(), interval: 90n })).toBe("every 1m 30s");
  });

  it("describes daily times in UTC with zero padding", () => {
    expect(describeSchedule({ schedule: schedule.daily(9), interval: 0n })).toBe("daily at 09:00 UTC");
    expect(describeSchedule({ schedule: schedule.daily(23, 5), interval: 0n })).toBe("daily at 23:05 UTC");
  });

  it("numbers weekdays from Monday, so 6 is Sunday", () => {
    expect(describeSchedule({ schedule: schedule.weekly(0, 9, 30), interval: 0n })).toBe("Mondays at 09:30 UTC");
    expect(describeSchedule({ schedule: schedule.weekly(6, 0), interval: 0n })).toBe("Sundays at 00:00 UTC");
  });

  it("falls back to the interval for registries older than v4", () => {
    const old = { interval: 600n } as Pick<Job, "schedule" | "interval">;
    expect(describeSchedule(old)).toBe("every 10m");
  });

  it("builds and describes monthly schedules", () => {
    expect(schedule.monthly(1, 9)).toEqual({ tag: "Monthly", values: [1, 9, 0] });
    expect(describeSchedule({ schedule: schedule.monthly(31, 9, 30), interval: 0n })).toBe("monthly on day 31 at 09:30 UTC");
  });
});

describe("currentFee", () => {
  it("is flat when max_fee_per_run is 0", () => {
    expect(currentFee(job({ max_fee_per_run: 0n }), 1_000n + 10_000n)).toBe(100n);
  });

  it("is flat when max_fee_per_run is not above fee_per_run", () => {
    expect(currentFee(job({ max_fee_per_run: 100n }), 5_000n)).toBe(100n);
    expect(currentFee(job({ max_fee_per_run: 50n }), 5_000n)).toBe(100n);
  });

  it("rises linearly over one interval, then stays at the ceiling", () => {
    const ramp = job({ max_fee_per_run: 200n, balance: 10_000n });
    expect(currentFee(ramp, 500n)).toBe(100n); // early: base fee
    expect(currentFee(ramp, 1_000n)).toBe(100n); // on time
    expect(currentFee(ramp, 1_000n + 1_800n)).toBe(150n); // half an interval late
    expect(currentFee(ramp, 1_000n + 3_600n)).toBe(200n); // one interval late
    expect(currentFee(ramp, 1_000n + 100_000n)).toBe(200n);
  });

  it("stays flat for calendar schedules, whose interval is 0", () => {
    const weekly = job({ schedule: schedule.weekly(6, 12), interval: 0n, max_fee_per_run: 200n });
    expect(currentFee(weekly, 1_000_000n)).toBe(100n);
  });

  it("never exceeds the balance", () => {
    expect(currentFee(job({ balance: 40n }), 1_000n)).toBe(40n);
    expect(currentFee(job({ max_fee_per_run: 200n, balance: 150n }), 1_000n + 3_600n)).toBe(150n);
    expect(currentFee(job({ balance: 0n }), 1_000n)).toBe(0n);
  });
});
