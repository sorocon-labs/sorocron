/**
 * The TTL Guardian's event (#224). `extend` and `extend_many` publish one
 * `TtlExtended` per contract, with the contract as a topic:
 *
 *   topics: ["ttl_extended", contract], value: { threshold, extend_to }
 *
 * The host extends a TTL only when it is below `threshold`, so the event
 * records what was asked for, not whether the TTL moved. It still tells a
 * dashboard when a guardian job last ran for a contract.
 */
import type { RegistryEvent } from "./events.js";
import type { EventMeta } from "./registryEvents.js";

export interface TtlExtendedEvent extends EventMeta {
  type: "ttl_extended";
  /** The contract whose instance and code TTL the guardian extends. */
  contract: string;
  /** Requested minimum TTL in ledgers; the host extends only below it. */
  threshold: number;
  /** Requested TTL in ledgers, capped at the network maximum. */
  extendTo: number;
}

/**
 * Decodes a `TtlExtended` event, as `fetchEvents` returns it from the TTL
 * Guardian contract. Returns `undefined` for any other event, or one missing
 * a field (a newer guardian), rather than throwing.
 */
export function decodeTtlExtended(e: RegistryEvent): TtlExtendedEvent | undefined {
  if (e.name !== "ttl_extended") return undefined;
  const [contract] = e.topics;
  const { threshold, extend_to: extendTo } = e.data;
  if (typeof contract !== "string" || threshold === undefined || extendTo === undefined) return undefined;
  return {
    type: "ttl_extended",
    contract,
    threshold: Number(threshold),
    extendTo: Number(extendTo),
    ledger: e.ledger,
    closedAt: e.closedAt,
    txHash: e.txHash,
    id: e.id,
  };
}
