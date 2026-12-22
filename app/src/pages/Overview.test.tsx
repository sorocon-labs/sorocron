import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TESTNET, type Config } from "@sorocron/sdk";
import { BY_STATUS, OWNER } from "../test/fixtures";
import { Overview } from "./Overview";

const state = vi.hoisted(() => ({
  registry: {} as Record<string, unknown>,
  account: undefined as string | undefined,
}));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  const { NOW } = await import("../test/fixtures");
  return {
    DOCS_URL: "https://docs.example/",
    useRegistry: () => state.registry,
    useNow: () => NOW,
  };
});
vi.mock("../state/network", async (importOriginal) => {
  const { TESTNET } = await import("@sorocron/sdk");
  const actual = await importOriginal<typeof import("../state/network")>();
  return { ...actual, useNetwork: () => ({ network: TESTNET }) };
});
vi.mock("../state/wallet", () => ({
  useWallet: () => ({ account: state.account, promptConnect: vi.fn() }),
}));

const config: Config = {
  admin: OWNER,
  fee_token: TESTNET.contracts.feeToken,
  stake_token: TESTNET.contracts.feeToken,
  min_stake: 100_000_000n,
  unbonding_period: 86_400n,
  paused: false,
  executor: TESTNET.contracts.executor,
  min_interval: 0n,
  max_args: 0,
  protocol_fee_bps: 0,
  treasury: undefined,
  max_failures: 0,
  grace_period: 0n,
  slash_bps: 0,
  unbonding_epoch: 0n,
};

afterEach(cleanup);
beforeEach(() => {
  state.account = undefined;
  state.registry = {
    jobs: Object.values(BY_STATUS),
    // The page reads jobs through useAllJobs, which asks for the full list (#335).
    allJobsLoaded: true,
    watchAllJobs: () => () => {},
    config,
    version: 6,
    loading: false,
    cron: { contractId: TESTNET.contracts.registry },
  };
});

describe("Overview page", () => {
  it("renders registry configuration and job summary from fixtures", () => {
    render(<Overview />);

    expect(screen.getByText("Overview")).toBeTruthy();
    expect(screen.getByText("Live jobs").parentElement?.parentElement?.textContent).toContain("7");
    expect(screen.getByText("Due now").parentElement?.parentElement?.textContent).toContain("1");
    expect(screen.getByText("Need attention").parentElement?.parentElement?.textContent).toContain("2");
    expect(screen.getByRole("heading", { name: "Registry" })).toBeTruthy();
    expect(screen.getByText("Running")).toBeTruthy();
    expect(screen.getByText("v6")).toBeTruthy();
    expect(screen.getByText("Minimum stake").parentElement?.textContent).toContain("10 XLM"); // 100_000_000 stroops
    expect(screen.getByRole("link", { name: /#1/ })).toBeTruthy();
  });

  it("shows a loading summary while registry fixtures are pending", () => {
    state.registry = { jobs: [], config: undefined, loading: true, allJobsLoaded: false, watchAllJobs: () => () => {} };
    render(<Overview />);
    expect(screen.getAllByText("—").length).toBeGreaterThanOrEqual(4);
    // While loading, the job list shows a skeleton rather than the empty state.
    expect(screen.queryByText("Nothing scheduled")).toBeNull();
  });
});
