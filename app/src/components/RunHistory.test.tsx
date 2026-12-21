import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import type { Execution } from "@sorocron/sdk";
import { job } from "../test/fixtures";
import { JobDetail } from "../pages/JobDetail";
import { RUN_HISTORY_LIMIT, lateness } from "./RunHistory";

const KEEPER = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";

const state = vi.hoisted(() => ({ registry: {} as Record<string, unknown> }));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  const { NOW } = await import("../test/fixtures");
  return {
    NETWORK: TESTNET,
    useRegistry: () => state.registry,
    useNow: () => NOW,
    describe: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  };
});
vi.mock("../state/wallet", () => ({ useWallet: () => ({ account: undefined, promptConnect: vi.fn() }) }));

/** A `JobExecuted` receipt fixture. */
function receipt(run: number, overrides: Partial<Execution> = {}): Execution {
  return {
    jobId: 1n,
    keeper: KEEPER,
    success: true,
    fee: 1_000_000n,
    protocolFee: 0n,
    run,
    nextRun: 0n,
    lateness: 0n,
    failures: 0,
    ledger: 1000 + run,
    closedAt: `2026-12-0${(run % 9) + 1}T12:00:00Z`,
    txHash: `hash${run}`,
    ...overrides,
  };
}

function setup(jobExecutions: (...args: unknown[]) => Promise<Execution[]>) {
  const fn = vi.fn(jobExecutions);
  state.registry = { jobs: [job(1, { runs: 2 })], loading: false, refresh: vi.fn(), cron: { jobExecutions: fn }, handovers: new Map() };
  return fn;
}

afterEach(cleanup);

describe("job run history (#227)", () => {
  it("lists recent runs with keeper, time, fee, lateness and outcome", async () => {
    const fetch = setup(async () => [receipt(2, { lateness: 90n }), receipt(1, { success: false, fee: 0n, failures: 1 })]);
    render(<JobDetail id={1n} />);

    const table = await screen.findByRole("table", { name: "Run history" });
    expect(fetch).toHaveBeenCalledWith(1n, { limit: RUN_HISTORY_LIMIT });
    const rows = within(table).getAllByRole("row").slice(1);
    expect(rows).toHaveLength(2);
    expect(within(table).getAllByRole("columnheader").map((h) => h.textContent)).toEqual([
      "Run",
      "Time",
      "Keeper",
      "Fee",
      "Lateness",
      "Outcome",
    ]);

    const first = within(rows[0]).getAllByRole("cell").map((c) => c.textContent);
    expect(first[0]).toBe("#2");
    expect(first[1]).toBe(new Date("2026-12-03T12:00:00Z").toLocaleString());
    expect(first[2]).toContain(KEEPER.slice(0, 4));
    expect(first[3]).toBe("0.1 XLM");
    expect(first[4]).toBe("1m 30s late");
    expect(first[5]).toBe("Succeeded");

    const second = within(rows[1]).getAllByRole("cell").map((c) => c.textContent);
    expect(second[4]).toBe("on time");
    expect(second[5]).toBe("Failed");
  });

  it("shows an empty state when the job hasn't run", async () => {
    setup(async () => []);
    render(<JobDetail id={1n} />);
    expect(await screen.findByText("No runs yet")).toBeTruthy();
    expect(screen.queryByRole("table", { name: "Run history" })).toBeNull();
  });

  it("shows at most the last 20 runs", async () => {
    setup(async () => Array.from({ length: 25 }, (_, i) => receipt(25 - i)));
    render(<JobDetail id={1n} />);
    const table = await screen.findByRole("table", { name: "Run history" });
    expect(within(table).getAllByRole("row")).toHaveLength(RUN_HISTORY_LIMIT + 1);
  });

  it("explains a failed load", async () => {
    setup(async () => {
      throw new Error("RPC unavailable");
    });
    render(<JobDetail id={1n} />);
    expect(await screen.findByText("Couldn't load runs")).toBeTruthy();
    expect(screen.getByText("RPC unavailable")).toBeTruthy();
  });

  it("formats lateness", () => {
    expect(lateness(0n)).toBe("on time");
    expect(lateness(-5n)).toBe("on time");
    expect(lateness(3_600n)).toBe("1h late");
  });
});
