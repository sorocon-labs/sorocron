import type { FeeSuggestion, SoroCron } from "@sorocron/sdk";
import type { xdr } from "@stellar/stellar-sdk";

const cache = new Map<string, Promise<FeeSuggestion>>();

/** Cache live fee estimates by target/function/arguments for this dashboard session. */
export function cachedFeeSuggestion(cron: SoroCron, target: string, functionName: string, args: unknown[]): Promise<FeeSuggestion> {
  const key = `${target}:${functionName}:${JSON.stringify(args, (_, value) => typeof value === "bigint" ? `${value}n` : value)}`;
  const existing = cache.get(key);
  if (existing) return existing;
  const request = cron.suggestFee({ target, function: functionName, args: args as xdr.ScVal[] });
  cache.set(key, request);
  return request;
}
