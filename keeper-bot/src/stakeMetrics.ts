/**
 * Stake and unbonding gauges (#323). A keeper below the registry's
 * `min_stake`, or one that has started unbonding, can't execute, but its
 * ticks keep succeeding. Exporting the three values each tick lets the
 * dashboard and alerts see that before the keeper quietly stops earning.
 */
import type { Keeper } from "@sorocron/sdk";
import type { Metrics } from "./metrics.js";

export const STAKE_HELP = "Keeper's stake in stroops";
export const MIN_STAKE_HELP = "Registry minimum stake in stroops";
export const UNBONDING_HELP = "Unix time the keeper's unbonding finishes, 0 when not unbonding";

export interface StakeGauges {
  stake: number;
  minStake: number;
  /** Unix seconds, or 0 when the keeper is not unbonding. */
  unbondingAt: number;
}

/**
 * Gauge values from `get_keeper` and the registry's `min_stake`. A missing
 * keeper (never staked, or already withdrawn) reports stake 0 and unbonding 0.
 */
export function stakeGauges(
  keeper: Pick<Keeper, "stake" | "unbonding_at"> | undefined,
  minStake: bigint,
): StakeGauges {
  const unbonding = keeper?.unbonding_at;
  return {
    stake: Number(keeper?.stake ?? 0n),
    minStake: Number(minStake),
    unbondingAt: unbonding != null ? Number(unbonding) : 0,
  };
}

/** Sets the three stake gauges from `stakeGauges`. */
export function recordStakeMetrics(metrics: Metrics, gauges: StakeGauges): void {
  metrics.set("sorocron_keeper_stake_stroops", STAKE_HELP, gauges.stake);
  metrics.set("sorocron_keeper_min_stake_stroops", MIN_STAKE_HELP, gauges.minStake);
  metrics.set("sorocron_keeper_unbonding_at_seconds", UNBONDING_HELP, gauges.unbondingAt);
}
