import { afterEach, describe, expect, it, vi } from "vitest";
import { contract } from "@stellar/stellar-sdk";
import { SoroCron, TESTNET, schedule, type JobParams } from "./index.js";

const OWNER = "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53";

/** A simulated call as the stellar-sdk contract client returns it. */
function simulated(result: unknown) {
  const signAndSend = vi.fn(async () => ({ sendTransactionResponse: { hash: "sent" } }));
  return {
    result,
    simulation: undefined,
    simulationData: { transactionData: { resourceFee: 4321n }, result: { auth: [] } },
    needsNonInvokerSigningBy: () => [],
    signAndSend,
  };
}

async function ownerClient(methods: Record<string, unknown>) {
  vi.spyOn(contract.Client, "from").mockResolvedValue({ spec: undefined, ...methods } as never);
  return SoroCron.connect({ network: TESTNET, publicKey: OWNER });
}

const PARAMS: JobParams = {
  target: TESTNET.contracts.registry,
  function: "increment",
  args: [],
  interval: 3_600n,
  schedule: schedule.interval(),
  start_at: 0n,
  fee_per_run: 1_000_000n,
  max_fee_per_run: 0n,
  max_runs: 0,
  end_at: 0n,
};

describe("job simulations (#324)", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("prepareCreateJob simulates create_job for the connected owner without sending", async () => {
    const tx = simulated(9n);
    const createJob = vi.fn(async () => tx);
    const cron = await ownerClient({ create_job: createJob });

    const prepared = await cron.prepareCreateJob(PARAMS, 10_000_000n);
    expect(createJob).toHaveBeenCalledWith({ owner: OWNER, params: PARAMS, deposit: 10_000_000n }, undefined);
    expect(prepared.result).toBe(9n);
    expect(prepared.resourceFee).toBe(4321n);
    expect(tx.signAndSend).not.toHaveBeenCalled();

    // Sending is a separate, explicit step.
    expect(await prepared.send()).toEqual({ hash: "sent", result: 9n });
    expect(tx.signAndSend).toHaveBeenCalledTimes(1);
  });

  it("prepareUpdateJob simulates update_job without sending", async () => {
    const tx = simulated(undefined);
    const updateJob = vi.fn(async () => tx);
    const cron = await ownerClient({ update_job: updateJob });
    const { target: _target, start_at: _start, ...update } = PARAMS;

    const prepared = await cron.prepareUpdateJob(7n, update);
    expect(updateJob).toHaveBeenCalledWith({ job_id: 7n, update }, undefined);
    expect(prepared.resourceFee).toBe(4321n);
    expect(tx.signAndSend).not.toHaveBeenCalled();
  });
});
