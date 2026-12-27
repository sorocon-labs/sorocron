/// <reference types="node" />
import { readFileSync } from "node:fs";
import { Address, contract, nativeToScVal, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { JOBS_OF_CONCURRENCY, MAX_BATCH, PAGE_SIZE, SoroCron } from "./client.js";
import { SoroCronError, parseContractError } from "./errors.js";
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

describe("activeKeepers (#384)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads the rotation a page at a time", async () => {
    const page = vi.fn(async ({ start }: { start: number }) => ({
      result: start < 4 ? [`GKEEPER${start}`, `GKEEPER${start + 1}`] : [],
    }));
    const client = {
      spec: undefined,
      limits: async () => ({ result: { max_get_jobs_limit: 2 } }),
      active_keepers_page: page,
    };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);

    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.activeKeepers()).toEqual(["GKEEPER0", "GKEEPER1", "GKEEPER2", "GKEEPER3"]);
    expect(page).toHaveBeenCalledTimes(3);
    expect(page).toHaveBeenNthCalledWith(1, { start: 0, limit: 2 });
    expect(page).toHaveBeenNthCalledWith(2, { start: 2, limit: 2 });
    expect(page).toHaveBeenNthCalledWith(3, { start: 4, limit: 2 });
  });

  it("reads a rotation of 120 keepers in three pages, in order", async () => {
    const rotation = Array.from({ length: 120 }, (_, i) => `GKEEPER${i}`);
    const page = vi.fn(async ({ start, limit }: { start: number; limit: number }) => ({
      // Capped like the contract, so a larger step would lose keepers.
      result: rotation.slice(start, start + Math.min(limit, 50)),
    }));
    const activeKeepers = vi.fn();
    const client = {
      spec: undefined,
      limits: async () => ({ result: { max_get_jobs_limit: 50 } }),
      active_keepers_page: page,
      active_keepers: activeKeepers,
    };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);

    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.activeKeepers()).toEqual(rotation);
    expect(page.mock.calls.map(([args]) => args.start)).toEqual([0, 50, 100]);
    expect(activeKeepers).not.toHaveBeenCalled();
  });

  it("falls back to the compatibility view on older registries", async () => {
    const activeKeepers = vi.fn(async () => ({ result: ["GKEEPER0", "GKEEPER1"] }));
    const client = { spec: undefined, active_keepers: activeKeepers };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);

    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.activeKeepers()).toEqual(["GKEEPER0", "GKEEPER1"]);
    expect(activeKeepers).toHaveBeenCalledWith(undefined);
  });
});

describe("dueJobs (#383)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A registry holding ids `0..count - 1`, of which `due` are due. */
  async function connect(count: bigint, due: bigint[], limits?: () => Promise<unknown>) {
    const dueJobs = vi.fn(async ({ start, limit }: { start: bigint; limit: number }) => ({
      result: due.filter((id) => id >= start && id < start + BigInt(limit)),
    }));
    const client = { spec: undefined, job_count: async () => ({ result: count }), due_jobs: dueJobs, ...(limits && { limits }) };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);
    return { cron: await SoroCron.connect({ network: TESTNET }), dueJobs };
  }
  const pagesOf = (n: number) => async () => ({ result: { max_get_jobs_limit: n } });

  it("reads one page, by default as large as the registry allows", async () => {
    const { cron, dueJobs } = await connect(9n, [1n, 4n], pagesOf(3));
    expect(await cron.dueJobs(0n, 5)).toEqual([1n, 4n]);
    expect(dueJobs).toHaveBeenLastCalledWith({ start: 0n, limit: 5 });
    expect(await cron.dueJobs(3n)).toEqual([4n]);
    expect(dueJobs).toHaveBeenLastCalledWith({ start: 3n, limit: 3 });
  });

  it("allDueJobs reads past short and empty pages and stops at jobCount()", async () => {
    // Pages of 3 over 8 ids: one due, none due, one due.
    const { cron, dueJobs } = await connect(8n, [1n, 7n], pagesOf(3));
    expect(await cron.allDueJobs()).toEqual([1n, 7n]);
    expect(dueJobs.mock.calls.map(([args]) => args)).toEqual([
      { start: 0n, limit: 3 },
      { start: 3n, limit: 3 },
      { start: 6n, limit: 3 },
    ]);
  });

  it("allDueJobs reads no extra page when jobCount() is a multiple of the page size", async () => {
    const { cron, dueJobs } = await connect(6n, [5n], pagesOf(3));
    expect(await cron.allDueJobs()).toEqual([5n]);
    expect(dueJobs).toHaveBeenCalledTimes(2);
  });

  it("allDueJobs reads nothing from an empty registry", async () => {
    const { cron, dueJobs } = await connect(0n, [], pagesOf(3));
    expect(await cron.allDueJobs()).toEqual([]);
    expect(dueJobs).not.toHaveBeenCalled();
  });

  it("allDueJobs uses PAGE_SIZE on registries without limits()", async () => {
    const { cron, dueJobs } = await connect(BigInt(PAGE_SIZE + 1), [BigInt(PAGE_SIZE)]);
    expect(await cron.allDueJobs()).toEqual([BigInt(PAGE_SIZE)]);
    expect(dueJobs.mock.calls.map(([args]) => args)).toEqual([
      { start: 0n, limit: PAGE_SIZE },
      { start: BigInt(PAGE_SIZE), limit: PAGE_SIZE },
    ]);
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

describe("batch sizes are checked before simulating (#327)", () => {
  const job = { target: TARGET } as never;
  const jobs = (n: number) => Array.from({ length: n }, () => job);
  const deposits = (n: number) => Array.from({ length: n }, () => 1n);

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("MAX_BATCH matches the registry's MAX_BATCH", () => {
    const src = readFileSync(new URL("../../../contracts/registry/src/lib.rs", import.meta.url), "utf8");
    const match = /pub const MAX_BATCH: u32 = ([\d_]+);/.exec(src);
    expect(match, "MAX_BATCH is no longer defined in contracts/registry/src/lib.rs").not.toBeNull();
    expect(MAX_BATCH, "update MAX_BATCH in client.ts to the registry's MAX_BATCH").toBe(Number(match![1].replaceAll("_", "")));
  });

  it("empty, 21-item and mismatched batches throw the contract's error with no RPC call", async () => {
    const createJobs = vi.fn();
    const withdrawStakes = vi.fn();
    const getEvents = vi.spyOn(rpc.Server.prototype, "getEvents");
    const simulate = vi.spyOn(rpc.Server.prototype, "simulateTransaction");
    const cron = await adminClient({ create_jobs: createJobs, withdraw_stakes: withdrawStakes }, "GOWNER");

    // What `parseContractError` makes of the contract's own failure.
    const contract = (code: number) => parseContractError(`HostError: Error(Contract, #${code})`)!;
    const cases: [string, () => Promise<unknown>, number][] = [
      ["createJobs([])", () => cron.createJobs([], []), 24],
      ["createJobs(21)", () => cron.createJobs(jobs(MAX_BATCH + 1), deposits(MAX_BATCH + 1)), 24],
      ["createJobs(2 jobs, 1 deposit)", () => cron.createJobs(jobs(2), deposits(1)), 25],
      ["createJobs(1 job, 0 deposits)", () => cron.createJobs(jobs(1), []), 25],
      ["withdrawStakes([])", () => cron.withdrawStakes([]), 24],
      ["withdrawStakes(21)", () => cron.withdrawStakes(Array.from({ length: MAX_BATCH + 1 }, () => "GKEEPER")), 24],
    ];
    for (const [name, call, code] of cases) {
      const err = await call().then(
        () => undefined,
        (e: unknown) => e,
      );
      expect(err, name).toBeInstanceOf(SoroCronError);
      const expected = contract(code);
      expect({ ...(err as SoroCronError), message: (err as Error).message }, name).toEqual({
        ...expected,
        message: expected.message,
      });
      expect((err as SoroCronError).errorName, name).toBe(code === 24 ? "InvalidBatchSize" : "LengthMismatch");
    }
    expect(createJobs).not.toHaveBeenCalled();
    expect(withdrawStakes).not.toHaveBeenCalled();
    expect(getEvents).not.toHaveBeenCalled();
    expect(simulate).not.toHaveBeenCalled();
  });

  it("batches of 1 and MAX_BATCH go on to the contract", async () => {
    const createJobs = vi.fn(async (_args: Record<string, unknown>) => {
      throw new Error("simulated");
    });
    const withdrawStakes = vi.fn(async () => {
      throw new Error("simulated");
    });
    const cron = await adminClient({ create_jobs: createJobs, withdraw_stakes: withdrawStakes }, "GOWNER");
    await expect(cron.createJobs(jobs(MAX_BATCH), deposits(MAX_BATCH))).rejects.toThrow("simulated");
    await expect(cron.createJobs(jobs(1), deposits(1))).rejects.toThrow("simulated");
    await expect(cron.withdrawStakes(["GKEEPER"])).rejects.toThrow("simulated");
    expect(createJobs).toHaveBeenCalledTimes(2);
    expect(createJobs.mock.calls[0][0]).toMatchObject({ owner: "GOWNER", jobs: jobs(MAX_BATCH), deposits: deposits(MAX_BATCH) });
    expect(withdrawStakes).toHaveBeenCalledTimes(1);
  });
});

describe("jobsOf (#328)", () => {
  const job = (id: bigint) => ({ id, owner: "GOWNER", function: "tick" });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("returns full jobs in id order, skipping ids that no longer exist", async () => {
    // Out of order and with a duplicate, as an owner's index may hold after cancels and recreates.
    const ids = [12n, 3n, 40n, 7n, 3n];
    const getJob = vi.fn(async ({ job_id }: { job_id: bigint }) => ({ result: job_id === 40n ? undefined : job(job_id) }));
    vi.spyOn(contract.Client, "from").mockResolvedValue({
      spec: undefined,
      jobs_by_owner: async () => ({ result: ids }),
      get_job: getJob,
    } as never);
    const cron = await SoroCron.connect({ network: TESTNET });

    const jobs = await cron.jobsOf("GOWNER");
    expect(jobs.map((j) => j.id)).toEqual([3n, 7n, 12n]);
    expect(jobs[0]).toEqual(job(3n));
    expect(getJob).toHaveBeenCalledTimes(4);
  });

  it("caps the get_job reads in flight", async () => {
    const ids = Array.from({ length: 25 }, (_, i) => BigInt(i));
    let inFlight = 0;
    let most = 0;
    const getJob = vi.fn(async ({ job_id }: { job_id: bigint }) => {
      inFlight++;
      most = Math.max(most, inFlight);
      // Later ids answer first, so the result's order can't come from timing.
      await new Promise((resolve) => setTimeout(resolve, 30 - Number(job_id)));
      inFlight--;
      return { result: job_id % 5n === 4n ? undefined : job(job_id) };
    });
    vi.spyOn(contract.Client, "from").mockResolvedValue({
      spec: undefined,
      jobs_by_owner: async () => ({ result: ids }),
      get_job: getJob,
    } as never);
    const cron = await SoroCron.connect({ network: TESTNET });

    const jobs = await cron.jobsOf("GOWNER");
    expect(most).toBe(JOBS_OF_CONCURRENCY);
    expect(getJob).toHaveBeenCalledTimes(25);
    expect(jobs.map((j) => j.id)).toEqual(ids.filter((id) => id % 5n !== 4n));

    most = 0;
    await cron.jobsOf("GOWNER", { concurrency: 3 });
    expect(most).toBe(3);
    await expect(cron.jobsOf("GOWNER", { concurrency: 0 })).rejects.toThrow(RangeError);
  });

  it("an owner with no jobs reads nothing more", async () => {
    const getJob = vi.fn();
    vi.spyOn(contract.Client, "from").mockResolvedValue({
      spec: undefined,
      jobs_by_owner: async () => ({ result: [] }),
      get_job: getJob,
    } as never);
    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.jobsOf("GOWNER")).toEqual([]);
    expect(getJob).not.toHaveBeenCalled();
  });
});

describe("recentExecutions (#330)", () => {
  const KEEPER = "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53";
  const entry = (key: string, val: xdr.ScVal) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val });
  let seq = 0;

  /** A raw RPC event: a run of `jobId`, or another registry event. */
  function raw(name: string, jobId: bigint, ledger: number) {
    seq++;
    const topic = [xdr.ScVal.scvSymbol(name), nativeToScVal(jobId, { type: "u64" })];
    if (name === "job_executed") topic.push(Address.fromString(KEEPER).toScVal());
    const value =
      name === "job_executed"
        ? xdr.ScVal.scvMap([
            entry("fee", nativeToScVal(100n, { type: "i128" })),
            entry("run", nativeToScVal(seq, { type: "u32" })),
            entry("success", xdr.ScVal.scvBool(true)),
          ])
        : xdr.ScVal.scvMap([entry("amount", nativeToScVal(5n, { type: "i128" }))]);
    return { topic, value, ledger, ledgerClosedAt: "2026-12-20T00:00:00Z", txHash: `tx${seq}`, id: `${ledger}-${seq}` };
  }

  /** A busy registry: pages of 4, with funding and staking mixed in among the runs. */
  function busyServer() {
    const pages = [
      [raw("job_executed", 1n, 10), raw("job_funded", 1n, 10), raw("job_executed", 2n, 11), raw("keeper_staked", 0n, 11)],
      [raw("job_executed", 3n, 20), raw("job_executed", 4n, 21), raw("job_funded", 2n, 22), raw("job_executed", 5n, 23)],
      [raw("job_executed", 6n, 30), raw("job_executed", 7n, 31)],
    ];
    const requests: { startLedger?: number; cursor?: string; limit?: number; topics?: string[][] }[] = [];
    vi.spyOn(rpc.Server.prototype, "getEvents").mockImplementation(async (req: any) => {
      requests.push({ startLedger: req.startLedger, cursor: req.cursor, limit: req.limit, topics: req.filters[0].topics });
      const page = pages[requests.length - 1] ?? [];
      return { events: page, latestLedger: 40, cursor: `c${requests.length}` } as never;
    });
    return requests;
  }

  async function connect() {
    vi.spyOn(contract.Client, "from").mockResolvedValue({ spec: undefined } as never);
    return SoroCron.connect({ network: TESTNET });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("filters on the server by topic and follows the cursor to the latest ledger", async () => {
    const requests = busyServer();
    const cron = await connect();
    const runs = await cron.recentExecutions({ startLedger: 1, pageSize: 4 });

    // Every run on every page, oldest first; the other events are dropped
    // even when a server returns them.
    expect(runs.map((r) => r.jobId)).toEqual([1n, 2n, 3n, 4n, 5n, 6n, 7n]);
    expect(runs.truncated).toBe(false);
    expect(runs[0]).toMatchObject({ keeper: KEEPER, success: true, fee: 100n });

    expect(requests.map(({ startLedger, cursor, limit }) => ({ startLedger, cursor, limit }))).toEqual([
      { startLedger: 1, cursor: undefined, limit: 4 },
      { startLedger: undefined, cursor: "c1", limit: 4 },
      { startLedger: undefined, cursor: "c2", limit: 4 },
    ]);
    // The topic filter: job_executed, then any job id and any keeper.
    for (const { topics } of requests) {
      expect(topics).toHaveLength(1);
      const [name, ...rest] = topics![0];
      expect(scValToNative(xdr.ScVal.fromXDR(name, "base64"))).toBe("job_executed");
      expect(rest).toEqual(["*", "*"]);
    }
  });

  it("keeps the newest runs when the cap is hit, and says so", async () => {
    busyServer();
    const cron = await connect();
    const runs = await cron.recentExecutions({ startLedger: 1, pageSize: 4, limit: 3 });
    expect(runs.map((r) => r.jobId)).toEqual([5n, 6n, 7n]);
    expect(runs.truncated).toBe(true);

    busyServer();
    const exact = await cron.recentExecutions({ startLedger: 1, pageSize: 4, limit: 7 });
    expect(exact.map((r) => r.jobId)).toEqual([1n, 2n, 3n, 4n, 5n, 6n, 7n]);
    expect(exact.truncated).toBe(false);

    await expect(cron.recentExecutions({ limit: -1 })).rejects.toThrow(RangeError);
  });

  it("starts about a day back by default", async () => {
    const requests = busyServer();
    vi.spyOn(rpc.Server.prototype, "getLatestLedger").mockResolvedValue({ sequence: 100_000 } as never);
    const cron = await connect();
    await cron.recentExecutions({ pageSize: 4 });
    expect(requests[0].startLedger).toBe(100_000 - 17_280);
  });
});
