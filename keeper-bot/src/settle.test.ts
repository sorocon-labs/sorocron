import { describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { SETTLE_CHUNK, chunk, settleInChunks, uniqueAddresses } from "./settle.js";

const keepers = (n: number) => Array.from({ length: n }, () => Keypair.random().publicKey());

describe("keeper settle in chunks (#322)", () => {
  it("removes duplicates, keeping first-seen order", () => {
    const [a, b, c] = keepers(3);
    expect(uniqueAddresses([a, b, a, c, b, ` ${c} `])).toEqual([a, b, c]);
  });

  it("chunks by the registry's MAX_BATCH", () => {
    expect(SETTLE_CHUNK).toBe(20);
    expect(chunk(keepers(45)).map((c) => c.length)).toEqual([20, 20, 5]);
    expect(chunk([])).toEqual([]);
    expect(() => chunk([1], 0)).toThrow();
  });

  it("sends 45 addresses as three transactions and combines the results", async () => {
    const list = keepers(45);
    let n = 0;
    const withdraw = vi.fn(async (ks: string[]) => ({ hash: `h${++n}`, result: ks.map((_, i) => BigInt(i + 1)) }));
    const { hashes, released } = await settleInChunks(list, withdraw);

    expect(withdraw).toHaveBeenCalledTimes(3);
    expect(withdraw.mock.calls.map(([ks]) => ks.length)).toEqual([20, 20, 5]);
    expect(hashes).toEqual(["h1", "h2", "h3"]);
    expect(released).toHaveLength(45);
    expect(released.map((r) => r.keeper)).toEqual(list);
    expect(released[0]).toEqual({ keeper: list[0], amount: 1n, tx_hash: "h1" });
    expect(released[44]).toEqual({ keeper: list[44], amount: 5n, tx_hash: "h3" });
  });

  it("drops duplicates before sending, so 21 listed addresses with one repeat fit in one transaction", async () => {
    const list = keepers(20);
    const withdraw = vi.fn(async (ks: string[]) => ({ hash: "h", result: ks.map(() => 0n) }));
    await settleInChunks([...list, list[3]], withdraw);
    expect(withdraw).toHaveBeenCalledTimes(1);
    expect(withdraw.mock.calls[0][0]).toEqual(list);
  });

  it("stops at a failing chunk", async () => {
    const withdraw = vi
      .fn()
      .mockResolvedValueOnce({ hash: "h1", result: [] })
      .mockRejectedValueOnce(new Error("InvalidBatchSize"));
    await expect(settleInChunks(keepers(30), withdraw)).rejects.toThrow("InvalidBatchSize");
    expect(withdraw).toHaveBeenCalledTimes(2);
  });
});
