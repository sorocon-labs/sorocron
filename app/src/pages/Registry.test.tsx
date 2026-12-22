import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { TESTNET, type Config, type PendingUpgrade } from "@sorocron/sdk";
import { OWNER } from "../test/fixtures";
import { Registry } from "./Registry";

const FEE_TOKEN = "CCFEETOKENFEETOKENFEETOKENFEETOKENFEETOKENFEETOKENFEETOK";
const STAKE_TOKEN = "CCSTAKETOKENSTAKETOKENSTAKETOKENSTAKETOKENSTAKETOKENSTAK";
const TREASURY = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";

const state = vi.hoisted(() => ({ registry: {} as Record<string, unknown> }));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  return {
    NETWORK: TESTNET,
    DOCS_URL: "https://docs.example/",
    REPO_URL: "https://github.com/sorocon-labs/sorocron",
    useRegistry: () => state.registry,
  };
});

function config(overrides: Partial<Config> = {}): Config {
  return {
    admin: OWNER,
    fee_token: FEE_TOKEN,
    stake_token: STAKE_TOKEN,
    min_stake: 100_000_000n,
    unbonding_period: 86_400n,
    paused: false,
    executor: TESTNET.contracts.executor,
    min_interval: 0n,
    max_args: 0,
    protocol_fee_bps: 250,
    treasury: TREASURY,
    max_failures: 0,
    grace_period: 0n,
    slash_bps: 0,
    unbonding_epoch: 0n,
    ...overrides,
  };
}

/** The Contracts table row named `name`. */
function row(name: string): HTMLElement {
  const table = screen.getByRole("table", { name: "Contracts" });
  return within(table)
    .getAllByRole("row")
    .find((r) => within(r).queryByText(name, { selector: "strong" }))!;
}

/** Where the row's address links to, or undefined when it shows no address. */
const linkOf = (name: string) => within(row(name)).queryByRole("link")?.getAttribute("href") ?? undefined;

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

beforeEach(() => {
  state.registry = { config: config(), version: 6 };
});
afterEach(cleanup);

describe("Contracts (#332)", () => {
  it("shows the registry's fee token, stake token and treasury", async () => {
    render(<Registry />);
    expect(linkOf("Fee token")).toBe(`${TESTNET.explorer}/contract/${FEE_TOKEN}`);
    expect(linkOf("Stake token")).toBe(`${TESTNET.explorer}/contract/${STAKE_TOKEN}`);
    expect(linkOf("Treasury")).toBe(`${TESTNET.explorer}/account/${TREASURY}`);
    for (const name of ["Fee token", "Stake token", "Treasury"]) {
      expect(within(row(name)).getByRole("button", { name: "Copy address" })).toBeTruthy();
    }
    expect(await violations()).toEqual([]);
  });

  it("uses the fee token the registry reports, not the deployment file's, and lists it once", () => {
    render(<Registry />);
    expect(FEE_TOKEN).not.toBe(TESTNET.contracts.feeToken);
    const table = screen.getByRole("table", { name: "Contracts" });
    expect(within(table).getAllByText("Fee token")).toHaveLength(1);
  });

  it.each([
    ["unset", undefined],
    ["null", null],
  ])("shows None for a %s treasury", (_, treasury) => {
    state.registry = { config: config({ protocol_fee_bps: 0, treasury }), version: 6 };
    render(<Registry />);
    expect(linkOf("Treasury")).toBeUndefined();
    expect(within(row("Treasury")).getByText("None")).toBeTruthy();
  });

  it("falls back to the deployed fee token and waits for the rest while the config loads", () => {
    state.registry = { config: undefined };
    render(<Registry />);
    expect(linkOf("Fee token")).toBe(`${TESTNET.explorer}/contract/${TESTNET.contracts.feeToken}`);
    for (const name of ["Stake token", "Treasury"]) {
      expect(linkOf(name)).toBeUndefined();
      expect(within(row(name)).getByText("…")).toBeTruthy();
    }
  });

  it("shows admin settings and a pending upgrade", () => {
    const pendingUpgrade: PendingUpgrade = {
      wasm_hash: new Uint8Array([0xaa, 0xbb, 0xcc]),
      proposed_at: 1_800_000_000n,
      available_at: 1_800_003_600n,
    };
    state.registry = {
      config: config({ paused: true }),
      version: 6,
      pendingUpgrade,
      upgradeDelay: 3_600n,
    };
    render(<Registry />);

    expect(screen.getByText("Paused", { selector: ".badge" })).toBeTruthy();
    expect(screen.getByText("Announced upgrade").parentElement?.textContent).toMatch(/aabbcc, from/);
    expect(screen.getByText("Upgrade delay").parentElement?.textContent).toContain("1h");
  });
});
