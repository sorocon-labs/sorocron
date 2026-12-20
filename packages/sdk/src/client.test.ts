/// <reference types="node" />
import { readFileSync } from "node:fs";
import { Address, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { PAGE_SIZE, SoroCron } from "./client.js";
import { TESTNET } from "./networks.js";

describe("jobsByOwner", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the registry page limit until a short page is returned", async () => {
    const page = vi.fn(async ({ start }: { start: number }) => ({
      result: start < 4 ? [BigInt(start), BigInt(start + 1)] : [],
    }));
    const client = {
      spec: undefined,
      limits: async () => ({ result: { max_get_jobs_limit: 2 } }),
      jobs_by_owner_page: page,
    };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);

    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.jobsByOwner("GOWNER")).toEqual([0n, 1n, 2n, 3n]);
    expect(page).toHaveBeenCalledTimes(3);
    expect(page).toHaveBeenNthCalledWith(1, { owner: "GOWNER", start: 0, limit: 2 });
    expect(page).toHaveBeenNthCalledWith(2, { owner: "GOWNER", start: 2, limit: 2 });
    expect(page).toHaveBeenNthCalledWith(3, { owner: "GOWNER", start: 4, limit: 2 });
  });

  it("falls back to the compatibility view on older registries", async () => {
    const jobsByOwner = vi.fn(async () => ({ result: [4n, 9n] }));
    const client = { spec: undefined, jobs_by_owner: jobsByOwner };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);

    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.jobsByOwner("GOWNER")).toEqual([4n, 9n]);
    expect(jobsByOwner).toHaveBeenCalledWith({ owner: "GOWNER" });
  });
});

describe("PAGE_SIZE", () => {
  it("matches the registry's MAX_GET_JOBS_LIMIT", () => {
    const src = readFileSync(new URL("../../../contracts/registry/src/lib.rs", import.meta.url), "utf8");
    const match = /const MAX_GET_JOBS_LIMIT: u32 = ([\d_]+);/.exec(src);
    expect(match, "MAX_GET_JOBS_LIMIT is no longer defined in contracts/registry/src/lib.rs").not.toBeNull();
    expect(PAGE_SIZE, "update PAGE_SIZE in client.ts to the registry's MAX_GET_JOBS_LIMIT").toBe(
      Number(match![1].replaceAll("_", "")),
    );
  });
});

describe("jobExecutions", () => {
  const KEEPER = "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53";
  const u64 = (n: bigint) => nativeToScVal(n, { type: "u64" });
  const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });

  /** A raw RPC event, as `getEvents` returns it. */
  function raw(name: string, jobId: bigint, run: number, ledger: number) {
    const topic = [xdr.ScVal.scvSymbol(name), u64(jobId)];
    if (name === "job_executed") topic.push(Address.fromString(KEEPER).toScVal());
    const value =
      name === "job_executed"
        ? xdr.ScVal.scvMap([
            entry("fee", nativeToScVal(100n, { type: "i128" })),
            entry("run", nativeToScVal(run, { type: "u32" })),
            entry("success", xdr.ScVal.scvBool(true)),
          ])
        : xdr.ScVal.scvMap([entry("amount", nativeToScVal(5n, { type: "i128" }))]);
    return { topic, value, ledger, ledgerClosedAt: "2026-12-20T00:00:00Z", txHash: `tx${ledger}`, id: `${ledger}-${run}` };
  }

  async function connect() {
    vi.spyOn(contract.Client, "from").mockResolvedValue({ spec: undefined } as never);
    return SoroCron.connect({ network: TESTNET });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("filters by job on the server and returns that job's runs newest first", async () => {
    // Two pages of 3. Servers apply the filter, but the client must not
    // trust that: these pages also hold another job's run and a funding.
    const pages = [
      [raw("job_executed", 7n, 1, 10), raw("job_executed", 8n, 1, 11), raw("job_funded", 7n, 0, 12)],
      [raw("job_executed", 7n, 2, 20), raw("job_executed", 7n, 3, 30)],
    ];
    const requests: { startLedger?: number; cursor?: string; limit?: number; topics?: string[][] }[] = [];
    vi.spyOn(rpc.Server.prototype, "getEvents").mockImplementation(async (req: any) => {
      requests.push({
        startLedger: req.startLedger,
        cursor: req.cursor,
        limit: req.limit,
        topics: req.filters[0].topics,
      });
      const page = pages[requests.length - 1] ?? [];
      return { events: page, latestLedger: 40, cursor: `c${requests.length}` } as never;
    });

    const cron = await connect();
    const runs = await cron.jobExecutions(7n, { pageSize: 3 });

    expect(runs.map((r) => [r.jobId, r.run, r.ledger])).toEqual([
      [7n, 3, 30],
      [7n, 2, 20],
      [7n, 1, 10],
    ]);
    expect(runs[0]).toMatchObject({ keeper: KEEPER, success: true, fee: 100n, txHash: "tx30" });
    // The first page starts at the oldest retained ledger, the second follows the cursor.
    expect(requests.map(({ startLedger, cursor, limit }) => ({ startLedger, cursor, limit }))).toEqual([
      { startLedger: 1, cursor: undefined, limit: 3 },
      { startLedger: undefined, cursor: "c1", limit: 3 },
    ]);
    const [name, job, keeper] = requests[0].topics![0];
    expect(scValToNative(xdr.ScVal.fromXDR(name, "base64"))).toBe("job_executed");
    expect(xdr.ScVal.fromXDR(job, "base64").type).toBe("scvU64");
    expect(scValToNative(xdr.ScVal.fromXDR(job, "base64"))).toBe(7n);
    expect(keeper).toBe("*");
    expect(requests[1].topics).toEqual(requests[0].topics);
  });

  it("keeps only the newest runs when given a limit", async () => {
    vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValue({
      events: [raw("job_executed", 7n, 1, 10), raw("job_executed", 7n, 2, 20), raw("job_executed", 7n, 3, 30)],
      latestLedger: 40,
      cursor: "c1",
    } as never);
    const cron = await connect();
    const runs = await cron.jobExecutions(7n, { startLedger: 5, limit: 2 });
    expect(runs.map((r) => r.run)).toEqual([3, 2]);
  });

  it("stops when the cursor stops moving", async () => {
    const getEvents = vi
      .spyOn(rpc.Server.prototype, "getEvents")
      .mockResolvedValueOnce({ events: [raw("job_executed", 7n, 1, 10)], latestLedger: 40, cursor: "same" } as never)
      .mockResolvedValue({ events: [raw("job_executed", 7n, 2, 20)], latestLedger: 40, cursor: "same" } as never);
    const cron = await connect();
    const runs = await cron.jobExecutions(7n, { pageSize: 1 });
    expect(getEvents).toHaveBeenCalledTimes(2);
    expect(runs.map((r) => r.run)).toEqual([2, 1]);
  });
});
