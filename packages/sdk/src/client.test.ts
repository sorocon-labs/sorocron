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

const ADMIN = "GADMIN";
const TARGET = "CTARGET";
const HASH = "ab".repeat(32);

/** A simulated call as the stellar-sdk contract client returns it. */
function simulated(method: string, result: unknown = undefined, signers: string[] = []) {
  return {
    result,
    simulation: undefined,
    simulationData: { transactionData: { resourceFee: 1234n }, result: { auth: [] } },
    toXDR: () => `xdr:${method}`,
    needsNonInvokerSigningBy: () => signers,
  };
}

async function adminClient(methods: Record<string, unknown>, publicKey: string | null = ADMIN) {
  vi.spyOn(contract.Client, "from").mockResolvedValue({ spec: undefined, ...methods } as never);
  return SoroCron.connect({ network: TESTNET, publicKey: publicKey ?? undefined });
}

/** Parameter names of each registry function, from the recorded interface. */
function registryParams(): Map<string, string[]> {
  const src = readFileSync(new URL("../../../contracts/interfaces/registry.rs", import.meta.url), "utf8");
  const params = new Map<string, string[]>();
  for (const [, name, list] of src.matchAll(/fn (\w+)\(([^)]*)\)/g)) {
    const names = [...list.matchAll(/(\w+):(?!:)/g)].map(([, p]) => p).filter((p) => p !== "env");
    params.set(name, names);
  }
  return params;
}

/** Registry functions the admin must authorize, read from the contract source. */
function adminFunctions(): string[] {
  const src = readFileSync(new URL("../../../contracts/registry/src/lib.rs", import.meta.url), "utf8");
  return src
    .split(/\bpub fn /)
    .slice(1)
    .filter((body) => body.includes("config.admin.require_auth()"))
    .map((body) => body.match(/^\w+/)![0]);
}

// Each admin method, the contract function it calls and the arguments it should pass.
const ADMIN_CALLS: [string, unknown[], string, Record<string, unknown>][] = [
  ["prepareSetExecutor", ["CEXEC"], "set_executor", { executor: "CEXEC" }],
  ["prepareProposeAdmin", ["GNEW"], "propose_admin", { new_admin: "GNEW" }],
  ["prepareAcceptAdmin", [], "accept_admin", {}],
  ["prepareCancelAdminProposal", [], "cancel_admin_proposal", {}],
  ["prepareSetPaused", [true], "set_paused", { paused: true }],
  ["prepareSetTargetHalted", [TARGET, true], "set_target_halted", { target: TARGET, halted: true }],
  ["prepareSetMinStake", [5_000_000n], "set_min_stake", { min_stake: 5_000_000n }],
  ["prepareSetMinInterval", [60n], "set_min_interval", { min_interval: 60n }],
  ["prepareSetMaxArgs", [8], "set_max_args", { max_args: 8 }],
  ["prepareSetProtocolFee", [250, "GTREASURY"], "set_protocol_fee", { protocol_fee_bps: 250, treasury: "GTREASURY" }],
  ["prepareSetMaxFailures", [3], "set_max_failures", { max_failures: 3 }],
  ["prepareSetKeeperWindows", [30n], "set_keeper_windows", { grace_period: 30n }],
  ["prepareSetUnbondingEpoch", [3_600n], "set_unbonding_epoch", { unbonding_epoch: 3_600n }],
  ["prepareSetUpgradeDelay", [86_400n], "set_upgrade_delay", { upgrade_delay: 86_400n }],
  ["prepareProposeUpgrade", [HASH], "propose_upgrade", { wasm_hash: new Uint8Array(32).fill(0xab) }],
  ["prepareApplyUpgrade", [], "apply_upgrade", {}],
  ["prepareCancelUpgrade", [], "cancel_upgrade", {}],
];

describe("pendingAdmin (#325)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads pending_admin", async () => {
    const pendingAdmin = vi.fn(async () => ({ result: "GNEW" }));
    const cron = await adminClient({ pending_admin: pendingAdmin }, null);
    expect(await cron.pendingAdmin()).toBe("GNEW");
    expect(pendingAdmin).toHaveBeenCalledWith(undefined);
  });

  it("is undefined when no handover is pending", async () => {
    const cron = await adminClient({ pending_admin: async () => ({ result: undefined }) }, null);
    expect(await cron.pendingAdmin()).toBeUndefined();
  });
});

describe("admin transactions (#220)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("has one method for every function the admin signs, plus accept_admin", () => {
    const covered = ADMIN_CALLS.map(([, , fn]) => fn).sort();
    expect(covered).toEqual([...adminFunctions(), "accept_admin"].sort());
    for (const [method] of ADMIN_CALLS) {
      expect(typeof (SoroCron.prototype as unknown as Record<string, unknown>)[method]).toBe("function");
    }
  });

  it.each(ADMIN_CALLS)("%s calls the right function with the contract's argument names", async (method, args, fn, expected) => {
    expect(Object.keys(expected).sort()).toEqual([...(registryParams().get(fn) ?? ["<missing from interface>"])].sort());

    const call = vi.fn(async () => simulated(fn, fn === "propose_upgrade" ? 1_700_000_000n : undefined));
    const cron = await adminClient({ [fn]: call });
    const tx = await (cron as unknown as Record<string, (...a: unknown[]) => Promise<unknown>>)[method](...args);

    expect(call).toHaveBeenCalledTimes(1);
    expect(call).toHaveBeenCalledWith(expected, undefined);
    expect(tx).toEqual({
      xdr: `xdr:${fn}`,
      result: fn === "propose_upgrade" ? 1_700_000_000n : undefined,
      resourceFee: 1234n,
      signers: [],
    });
    expect(tx).not.toHaveProperty("send");
  });

  it("passes no treasury when the protocol fee is turned off", async () => {
    const call = vi.fn(async () => simulated("set_protocol_fee"));
    const cron = await adminClient({ set_protocol_fee: call });
    await cron.prepareSetProtocolFee(0);
    expect(call).toHaveBeenCalledWith({ protocol_fee_bps: 0, treasury: undefined }, undefined);
  });

  it("accepts a WASM hash as bytes and rejects anything that isn't 32 bytes", async () => {
    const call = vi.fn(async () => simulated("propose_upgrade", 1n));
    const cron = await adminClient({ propose_upgrade: call });
    await cron.prepareProposeUpgrade(new Uint8Array(32).fill(7));
    expect(call).toHaveBeenCalledWith({ wasm_hash: new Uint8Array(32).fill(7) }, undefined);

    for (const bad of ["ab".repeat(31), "zz".repeat(32), new Uint8Array(31)]) {
      await expect(cron.prepareProposeUpgrade(bad)).rejects.toThrow("wasmHash must be 32 bytes or 64 hex characters");
    }
    expect(call).toHaveBeenCalledTimes(1);
  });

  it("lists other accounts whose authorization the call still needs", async () => {
    const cron = await adminClient({ set_paused: async () => simulated("set_paused", undefined, [ADMIN]) }, "GFEEPAYER");
    expect((await cron.prepareSetPaused(true)).signers).toEqual([ADMIN]);
  });

  it("uses the client's inclusion fee", async () => {
    const call = vi.fn(async () => simulated("set_paused"));
    const cron = await adminClient({ set_paused: call });
    cron.inclusionFee = 500;
    await cron.prepareSetPaused(false);
    expect(call).toHaveBeenCalledWith({ paused: false }, { fee: "500" });
  });

  it("gives admin transactions the client's adminTimeout", async () => {
    const call = vi.fn(async () => simulated("set_paused"));
    const cron = await adminClient({ set_paused: call });
    cron.adminTimeout = 86_400;
    await cron.prepareSetPaused(true);
    expect(call).toHaveBeenCalledWith({ paused: true }, { timeoutInSeconds: 86_400 });
  });

  it("throws the contract's error when simulation fails", async () => {
    const cron = await adminClient({
      apply_upgrade: async () => {
        throw new Error("HostError: Error(Contract, #33)");
      },
    });
    await expect(cron.prepareApplyUpgrade()).rejects.toMatchObject({ code: 33, name: "SoroCronError" });
  });

  it("needs the admin account as publicKey", async () => {
    const call = vi.fn();
    const cron = await adminClient({ set_paused: call }, null);
    await expect(cron.prepareSetPaused(true)).rejects.toThrow("publicKey");
    expect(call).not.toHaveBeenCalled();
  });
});
