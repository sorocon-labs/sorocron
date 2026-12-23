import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Config, Keeper as KeeperRecord } from "@sorocron/sdk";
import { NOW, OWNER, job } from "../test/fixtures";
import { Keeper } from "./Keeper";

// Shared mocked-registry setup, the same shape the other page tests use (#337).
const state = vi.hoisted(() => ({
  registry: {} as Record<string, unknown>,
  account: undefined as string | undefined,
  promptConnect: (() => {}) as () => void,
}));

vi.mock("../state/registry", async () => {
  const { NOW } = await import("../test/fixtures");
  return {
    useRegistry: () => state.registry,
    useNow: () => NOW,
    describe: (err: unknown) => String(err),
  };
});
vi.mock("../state/wallet", () => ({ useWallet: () => ({ account: state.account, promptConnect: state.promptConnect }) }));
// The leaderboard reads events through @sorocron/react; not under test here.
vi.mock("@sorocron/react", () => ({
  SoroCronProvider: ({ children }: { children: unknown }) => children,
  useLeaderboard: () => ({ rows: [] }),
}));

const MIN_STAKE = 1_000_000_000n; // 100 XLM
const sent = () => Promise.resolve({ hash: "h", result: undefined });

let cron: Record<string, ReturnType<typeof vi.fn>>;

function keeperWith(overrides: Partial<KeeperRecord> = {}): KeeperRecord {
  return { stake: MIN_STAKE, unbonding_at: undefined, executions: 3, total_lateness: 30n, missed: 0, slashed: 0n, ...overrides };
}

function setup(input: { account?: string; keeper?: KeeperRecord | null }) {
  // `account: undefined` means no wallet; leaving it out means OWNER.
  const account = "account" in input ? input.account : OWNER;
  const { keeper } = input;
  cron = {
    stake: vi.fn(sent),
    beginUnbonding: vi.fn(sent),
    withdrawStake: vi.fn(sent),
    withdrawStakes: vi.fn(async () => ({ hash: "settle", result: [500_000_000n] })),
    execute: vi.fn(sent),
    events: vi.fn(async () => ({ events: [] })),
    getKeeper: vi.fn(async () => keeper),
  };
  state.account = account;
  state.promptConnect = vi.fn();
  state.registry = {
    cron,
    config: { min_stake: MIN_STAKE, unbonding_period: 86_400n } as Config,
    keeper,
    keeperStats: undefined,
    // One due job and one that isn't, so the queue has exactly one row.
    jobs: [job(1, { next_run: NOW - 10n }), job(2, { next_run: NOW + 600n })],
    allJobsLoaded: true,
    watchAllJobs: vi.fn(() => () => {}),
    loading: false,
    refresh: vi.fn(async () => {}),
  };
}

const keeperCard = () => screen.getByRole("heading", { name: "Your keeper" }).closest("section")!;
const button = (name: string) => screen.queryByRole("button", { name }) as HTMLButtonElement | null;
const executeButton = () => within(screen.getByRole("heading", { name: "Execution queue" }).closest("section")!).getByRole("button", { name: "Execute" }) as HTMLButtonElement;
const dialog = () => screen.getByRole("dialog");

beforeEach(() => setup({}));
afterEach(cleanup);

describe("Keeper page status badge (#337)", () => {
  const cases: [string, Parameters<typeof setup>[0], string | null][] = [
    ["no wallet", { account: undefined, keeper: undefined }, null],
    ["keeper still loading", { keeper: undefined }, "Checking…"],
    ["not staked", { keeper: null }, "Not staked"],
    ["eligible", { keeper: keeperWith() }, "Active"],
    ["below minimum stake", { keeper: keeperWith({ stake: MIN_STAKE - 1n }) }, "Below minimum stake"],
    ["unbonding, one second early", { keeper: keeperWith({ unbonding_at: NOW + 1n }) }, "Unbonding"],
    ["exactly at unbonding_at", { keeper: keeperWith({ unbonding_at: NOW }) }, "Ready to withdraw"],
    ["after unbonding_at", { keeper: keeperWith({ unbonding_at: NOW - 1n }) }, "Ready to withdraw"],
  ];
  for (const [name, input, label] of cases) {
    it(`${name}: ${label ?? "no badge"}`, () => {
      setup(input);
      render(<Keeper />);
      const card = keeperCard();
      for (const other of ["Checking…", "Not staked", "Active", "Below minimum stake", "Unbonding", "Ready to withdraw"]) {
        if (other !== label) expect(within(card).queryByText(other, { selector: ".badge, .badge *" })).toBeNull();
      }
      if (label) expect(within(card).getByText(label)).toBeTruthy();
    });
  }
});

describe("Keeper page buttons per state (#337)", () => {
  it("without a wallet: Connect, and Execute asks to connect", () => {
    setup({ account: undefined });
    render(<Keeper />);
    expect(button("Connect")).toBeTruthy();
    expect(button("Stake")).toBeNull();
    expect(button("Begin unbonding")).toBeNull();
    expect(button("Withdraw stake")).toBeNull();
    expect(executeButton().disabled).toBe(false);
    fireEvent.click(executeButton());
    expect(state.promptConnect).toHaveBeenCalled();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("not staked: Stake, Execute disabled with a hint", () => {
    setup({ keeper: null });
    render(<Keeper />);
    expect(button("Stake")).toBeTruthy();
    expect(button("Add stake")).toBeNull();
    expect(button("Begin unbonding")).toBeNull();
    expect(button("Withdraw stake")).toBeNull();
    expect(executeButton().disabled).toBe(true);
    expect(screen.getByText(/Stake at least 100 XLM to execute jobs\./)).toBeTruthy();
  });

  it("eligible: Add stake, Begin unbonding, Execute enabled", () => {
    setup({ keeper: keeperWith() });
    render(<Keeper />);
    expect(button("Add stake")).toBeTruthy();
    expect(button("Begin unbonding")).toBeTruthy();
    expect(button("Withdraw stake")).toBeNull();
    expect(executeButton().disabled).toBe(false);
    expect(screen.queryByText(/to execute jobs\./)).toBeNull();
  });

  it("below minimum stake: Add stake and Begin unbonding, Execute disabled", () => {
    setup({ keeper: keeperWith({ stake: MIN_STAKE - 1n }) });
    render(<Keeper />);
    expect(button("Add stake")).toBeTruthy();
    expect(button("Begin unbonding")).toBeTruthy();
    expect(executeButton().disabled).toBe(true);
  });

  it("unbonding: no stake button, Withdraw stake disabled until unbonding_at", () => {
    setup({ keeper: keeperWith({ unbonding_at: NOW + 1n }) });
    render(<Keeper />);
    expect(button("Stake")).toBeNull();
    expect(button("Add stake")).toBeNull();
    expect(button("Begin unbonding")).toBeNull();
    expect(button("Withdraw stake")!.disabled).toBe(true);
    expect(executeButton().disabled).toBe(true);
  });

  it("ready to withdraw, exactly at unbonding_at: Withdraw stake enabled", () => {
    setup({ keeper: keeperWith({ unbonding_at: NOW }) });
    render(<Keeper />);
    expect(button("Withdraw stake")!.disabled).toBe(false);
    expect(button("Begin unbonding")).toBeNull();
    expect(executeButton().disabled).toBe(true);
  });
});

describe("Keeper page dialogs (#337)", () => {
  it("Stake sends the entered amount with cron.stake", async () => {
    setup({ keeper: null });
    render(<Keeper />);
    fireEvent.click(button("Stake")!);
    expect(within(dialog()).getByText("Become a keeper")).toBeTruthy();
    fireEvent.change(within(dialog()).getByLabelText("Amount"), { target: { value: "150" } });
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Stake" }));
    });
    expect(cron.stake).toHaveBeenCalledWith(1_500_000_000n);
  });

  it("Add stake uses the same dialog for an existing keeper", async () => {
    setup({ keeper: keeperWith() });
    render(<Keeper />);
    fireEvent.click(button("Add stake")!);
    expect(within(dialog()).getByRole("heading", { name: "Add stake" })).toBeTruthy();
    fireEvent.change(within(dialog()).getByLabelText("Amount"), { target: { value: "5" } });
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Stake" }));
    });
    expect(cron.stake).toHaveBeenCalledWith(50_000_000n);
  });

  it("Begin unbonding confirms with cron.beginUnbonding", async () => {
    setup({ keeper: keeperWith() });
    render(<Keeper />);
    fireEvent.click(button("Begin unbonding")!);
    expect(within(dialog()).getByText("Begin unbonding?")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Begin unbonding" }));
    });
    expect(cron.beginUnbonding).toHaveBeenCalledTimes(1);
    expect(cron.withdrawStake).not.toHaveBeenCalled();
  });

  it("Withdraw stake confirms with cron.withdrawStake", async () => {
    setup({ keeper: keeperWith({ unbonding_at: NOW }) });
    render(<Keeper />);
    fireEvent.click(button("Withdraw stake")!);
    expect(within(dialog()).getByText("Withdraw stake?")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Withdraw stake" }));
    });
    expect(cron.withdrawStake).toHaveBeenCalledTimes(1);
  });

  it("Execute confirms with cron.execute for that job", async () => {
    setup({ keeper: keeperWith() });
    render(<Keeper />);
    fireEvent.click(executeButton());
    expect(within(dialog()).getByText("Execute job #1?")).toBeTruthy();
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Execute" }));
    });
    expect(cron.execute).toHaveBeenCalledWith(1n);
  });
});

describe("finished unbonding settlement (#338)", () => {
  it("finds finished unbondings and settles them in a batch", async () => {
    setup({ keeper: keeperWith({ unbonding_at: NOW }) });
    cron.events.mockResolvedValue({
      events: [{
        name: "keeper_unbonding",
        topics: [OWNER],
        data: { withdrawable_at: NOW },
        ledger: 1,
        closedAt: "",
        txHash: "",
        id: "1",
      }],
    });
    render(<Keeper />);
    await act(async () => {});
    expect(screen.getByText("1 keeper has finished unbonding and can be paid out.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Settle 1 keeper" }));
    await act(async () => {
      fireEvent.click(within(dialog()).getByRole("button", { name: "Settle keepers" }));
    });
    expect(cron.withdrawStakes).toHaveBeenCalledWith([OWNER]);
    expect(screen.getByText(/Released 50 XLM/)).toBeTruthy();
  });
});
