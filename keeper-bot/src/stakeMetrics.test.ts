import { describe, expect, it } from "vitest";
import { Metrics } from "./metrics.js";
import { recordStakeMetrics, stakeGauges } from "./stakeMetrics.js";

const MIN = 100_000_000n;

describe("stakeGauges", () => {
  it("reports a staked keeper above the minimum, not unbonding", () => {
    expect(stakeGauges({ stake: 150_000_000n, unbonding_at: null }, MIN)).toEqual({
      stake: 150_000_000,
      minStake: 100_000_000,
      unbondingAt: 0,
    });
  });

  it("reports stake below the registry minimum", () => {
    expect(stakeGauges({ stake: 40_000_000n }, MIN)).toEqual({
      stake: 40_000_000,
      minStake: 100_000_000,
      unbondingAt: 0,
    });
  });

  it("reports the withdrawable time while unbonding, and 0 when not", () => {
    expect(stakeGauges({ stake: 150_000_000n, unbonding_at: 1_800_000_000n }, MIN).unbondingAt).toBe(
      1_800_000_000,
    );
    expect(stakeGauges({ stake: 150_000_000n, unbonding_at: null }, MIN).unbondingAt).toBe(0);
    expect(stakeGauges({ stake: 150_000_000n }, MIN).unbondingAt).toBe(0);
  });

  it("treats a missing keeper as stake 0 and not unbonding", () => {
    expect(stakeGauges(undefined, MIN)).toEqual({
      stake: 0,
      minStake: 100_000_000,
      unbondingAt: 0,
    });
  });
});

describe("recordStakeMetrics", () => {
  it("exports the three gauges under the shared names", () => {
    const metrics = new Metrics();
    recordStakeMetrics(
      metrics,
      stakeGauges({ stake: 40_000_000n, unbonding_at: 1_800_000_000n }, MIN),
    );
    const text = metrics.render();
    expect(text).toContain("sorocron_keeper_stake_stroops 40000000");
    expect(text).toContain("sorocron_keeper_min_stake_stroops 100000000");
    expect(text).toContain("sorocron_keeper_unbonding_at_seconds 1800000000");
  });
});
