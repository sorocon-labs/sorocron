import { afterEach, describe, expect, it, vi } from "vitest";
import { SoroCron, type Config } from "@sorocron/sdk";
import { program } from "./cli.js";

const config: Config = {
  admin: "GADMIN",
  fee_token: "CFEE",
  stake_token: "CSTAKE",
  min_stake: 10_000_000n,
  unbonding_period: 3_600n,
  paused: false,
  executor: "CEXEC",
  min_interval: 0n,
  max_args: 0,
  protocol_fee_bps: 0,
  treasury: null,
  max_failures: 3,
  grace_period: 0n,
  slash_bps: 0,
  unbonding_epoch: 0n,
};

const limits = {
  max_get_jobs_limit: 100,
  max_batch: 20,
  max_job_keepers: 10,
  max_active_keepers: 200,
  max_grace_period: 86_400n,
  max_unbonding_epoch: 604_800n,
  max_bps: 10_000,
};

/** A read-only registry at `version`; `limits()` only from v6 on, like the real contract. */
function registry(version: number, overrides: Partial<Config> = {}) {
  return {
    contractId: "CREG",
    config: vi.fn(async () => ({ ...config, ...overrides })),
    version: vi.fn(async () => version),
    jobCount: vi.fn(async () => 2n),
    upgradeDelay: vi.fn(async () => 3_600n),
    pendingUpgrade: vi.fn(async () => undefined),
    limits: vi.fn(async () => {
      if (version < 6) throw new Error("limits() is not on this registry");
      return limits;
    }),
  };
}

async function runCli(argv: string[], cron: Record<string, unknown>) {
  const connectSpy = vi.spyOn(SoroCron, "connect").mockResolvedValue(cron as never);
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  try {
    await program.parseAsync(["node", "sorocron", ...argv]);
    return logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
  } finally {
    connectSpy.mockRestore();
    logSpy.mockRestore();
  }
}

describe("sorocron registry (#405)", () => {
  afterEach(() => vi.restoreAllMocks());

  // Text runs come first: commander keeps `--json` set once a run has passed it.
  it("prints the executor, tokens and limits", async () => {
    const output = await runCli(["registry"], registry(7));
    expect(output).toMatch(/Executor\s+CEXEC/);
    expect(output).toMatch(/Fee token\s+CFEE/);
    expect(output).toMatch(/Stake token\s+CSTAKE/);
    expect(output).toMatch(/Limits\s+batch 20, 10 keepers per job, page size 100/);
  });

  it("works against a registry without limits()", async () => {
    const cron = registry(5, { executor: null });
    const output = await runCli(["registry"], cron);
    expect(cron.limits).not.toHaveBeenCalled();
    expect(output).toMatch(/Executor\s+not set/);
    expect(output).toMatch(/Limits\s+not reported/);
  });

  it("includes them in --json, with null limits before v6", async () => {
    const view = JSON.parse(await runCli(["--json", "registry"], registry(7)));
    expect(view).toMatchObject({
      executor: "CEXEC",
      fee_token: "CFEE",
      stake_token: "CSTAKE",
      limits: { max_batch: 20, max_job_keepers: 10, max_get_jobs_limit: 100, max_grace_period: "86400" },
    });

    const cron = registry(5);
    const old = JSON.parse(await runCli(["--json", "registry"], cron));
    expect(cron.limits).not.toHaveBeenCalled();
    expect(old).toMatchObject({ executor: "CEXEC", fee_token: "CFEE", limits: null });
  });
});
