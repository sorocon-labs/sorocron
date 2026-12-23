import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { TESTNET, type Config, type PendingUpgrade } from "@sorocron/sdk";
import { OWNER } from "../test/fixtures";
import { Registry } from "./Registry";

const state = vi.hoisted(() => ({ registry: {} as Record<string, unknown> }));
vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  return {
    NETWORK: TESTNET,
    DOCS_URL: "https://docs.example/",
    REPO_URL: "https://github.com/sorocon-labs/sorocron",
    useRegistry: () => state.registry,
    describe: (err: unknown) => String(err),
  };
});
vi.mock("../state/wallet", () => ({
  useWallet: () => ({ account: undefined, promptConnect: vi.fn() }),
}));

const config: Config = {
  admin: OWNER,
  fee_token: TESTNET.contracts.feeToken,
  stake_token: TESTNET.contracts.feeToken,
  min_stake: 100_000_000n,
  unbonding_period: 86_400n,
  paused: true,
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

beforeEach(() => {
  const pendingUpgrade: PendingUpgrade = {
    wasm_hash: new Uint8Array([0xaa, 0xbb, 0xcc]),
    proposed_at: 1_800_000_000n,
    available_at: 1_800_003_600n,
  };
  state.registry = { config, version: 6, pendingUpgrade, upgradeDelay: 3_600n };
});
afterEach(cleanup);

describe("Registry page", () => {
  it("renders admin configuration and an announced upgrade", () => {
    render(<Registry />);

    expect(screen.getByText("Paused", { selector: ".badge" })).toBeTruthy();
    expect(screen.getByText("Admin").parentElement?.textContent).toContain(OWNER.slice(0, 6));
    expect(screen.getByText("Announced upgrade").parentElement?.textContent).toMatch(/aabbcc, from/);
    expect(screen.getByText("Upgrade delay").parentElement?.textContent).toContain("1h");
  });
});
