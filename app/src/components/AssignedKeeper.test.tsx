import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { NOW, job } from "../test/fixtures";
import { JobDetail } from "../pages/JobDetail";

const KEEPER = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";

const state = vi.hoisted(() => ({ registry: {} as Record<string, unknown> }));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  const { NOW } = await import("../test/fixtures");
  return {
    NETWORK: TESTNET,
    useRegistry: () => state.registry,
    useNow: () => NOW,
    describe: (err: unknown) => String(err),
  };
});
vi.mock("../state/wallet", () => ({ useWallet: () => ({ account: undefined, promptConnect: vi.fn() }) }));

/** A registry config fixture; only `grace_period` matters here. */
const config = (grace_period: bigint) => ({ grace_period, min_stake: 0n, max_args: 0, max_failures: 0 });

let assignedKeeper: ReturnType<typeof vi.fn>;
function setup(grace: bigint, overrides: Parameters<typeof job>[1] = {}, keeper: string | null = KEEPER) {
  assignedKeeper = vi.fn(async () => keeper ?? undefined);
  state.registry = { jobs: [job(1, overrides)], loading: false, refresh: vi.fn(), cron: { assignedKeeper }, config: config(grace), handovers: new Map() };
}

beforeEach(() => setup(0n));
afterEach(cleanup);

const region = () => screen.findByRole("region", { name: "Assigned keeper" });

describe("assigned keeper on the job page (#233)", () => {
  it("is hidden, and never asks the registry, when windows are off", async () => {
    render(<JobDetail id={1n} />);
    await Promise.resolve();
    expect(screen.queryByRole("region", { name: "Assigned keeper" })).toBeNull();
    expect(assignedKeeper).not.toHaveBeenCalled();
  });

  it("shows the reserved keeper and when the window ends while it's open", async () => {
    // Due 10s ago with a 5-minute window: 290s of it left.
    setup(300n, { next_run: NOW - 10n });
    render(<JobDetail id={1n} />);
    const el = await region();
    expect(assignedKeeper).toHaveBeenCalledWith(1n);
    expect(el.textContent).toMatch(/Only .* can run this job until its window ends in 4m 50s/);
    expect(el.textContent).toContain(KEEPER.slice(0, 4));
  });

  it("explains an upcoming window before the run is due", async () => {
    setup(300n, { next_run: NOW + 600n });
    render(<JobDetail id={1n} />);
    expect((await region()).textContent).toMatch(/reserved for .* for 5m after it's due, until in 15m/);
  });

  it("says any keeper can run it once the window has passed", async () => {
    setup(300n, { next_run: NOW - 400n });
    render(<JobDetail id={1n} />);
    expect((await region()).textContent).toMatch(/window for this run ended 1m 40s ago, so any keeper can run it now/);
  });

  it("says when no keeper is reserved", async () => {
    setup(300n, {}, null);
    render(<JobDetail id={1n} />);
    expect((await region()).textContent).toMatch(/no keeper is reserved/);
  });
});
