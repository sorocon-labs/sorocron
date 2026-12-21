/**
 * `keeper settle` helpers (#322). `withdraw_stakes` rejects lists longer than
 * the registry's `MAX_BATCH` with `InvalidBatchSize`, so a large unbonding
 * epoch is settled in chunks, one transaction each.
 */

/** The registry's `MAX_BATCH`: `withdraw_stakes` takes at most this many keepers. */
export const SETTLE_CHUNK = 20;

/** `addresses` with duplicates removed, keeping first-seen order. */
export function uniqueAddresses(addresses: string[]): string[] {
  return [...new Set(addresses.map((a) => a.trim()).filter(Boolean))];
}

/** Splits `items` into consecutive chunks of at most `size`. */
export function chunk<T>(items: T[], size = SETTLE_CHUNK): T[][] {
  if (!(size > 0)) throw new Error("chunk size must be positive");
  const out: T[][] = [];
  for (let i = 0; i < items.length; i += size) out.push(items.slice(i, i + size));
  return out;
}

export interface Settlement {
  /** One transaction hash per chunk, in the order sent. */
  hashes: string[];
  /** Every keeper once, with the amount released (0 when not yet unbonded). */
  released: { keeper: string; amount: bigint; tx_hash: string }[];
}

/**
 * Deduplicates `addresses`, then calls `withdraw` once per chunk of at most
 * `SETTLE_CHUNK`, sequentially so each transaction uses the next sequence
 * number. A failing chunk stops the run; earlier chunks stay paid.
 */
export async function settleInChunks(
  addresses: string[],
  withdraw: (keepers: string[]) => Promise<{ hash: string; result: bigint[] }>,
  onChunk?: (index: number, total: number, hash: string) => void,
): Promise<Settlement> {
  const chunks = chunk(uniqueAddresses(addresses));
  const settlement: Settlement = { hashes: [], released: [] };
  for (const [i, keepers] of chunks.entries()) {
    const { hash, result } = await withdraw(keepers);
    settlement.hashes.push(hash);
    keepers.forEach((keeper, j) => settlement.released.push({ keeper, amount: result[j] ?? 0n, tx_hash: hash }));
    onChunk?.(i, chunks.length, hash);
  }
  return settlement;
}
