import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { SoroCron, TESTNET, type Config, type PendingUpgrade, type UnsignedTransaction } from "@sorocron/sdk";
import { StrKey, xdr } from "@stellar/stellar-sdk";
import { OWNER } from "../test/fixtures";
import { Registry } from "./Registry";

const ADMIN = OWNER;
const SIGNER = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";
const OTHER = "GBQYH7PZOVFHG3DPJG2DFQYDUL3HMIGT2MG4UETNHAEPPKCOKEDAWZGL";
const TARGET = TESTNET.contracts.counter!;
const TREASURY = SIGNER;
const WASM_HASH = "a1".repeat(32);

const state = vi.hoisted(() => ({
  registry: {} as Record<string, unknown>,
  account: undefined as string | undefined,
}));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  return {
    NETWORK: TESTNET,
    DOCS_URL: "https://docs.example/",
    REPO_URL: "https://github.com/sorocon-labs/sorocron",
    useRegistry: () => state.registry,
    describe: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  };
});

vi.mock("../state/wallet", () => ({
  useWallet: () => ({ account: state.account, promptConnect: vi.fn() }),
}));

function makeUnsigned<T = void>(xdrText: string, result: T = undefined as T): UnsignedTransaction<T> {
  return { xdr: xdrText, result, resourceFee: 120_000n, signers: [] };
}

function makeConfig(overrides: Partial<Config> = {}): Config {
  return {
    admin: ADMIN,
    fee_token: TESTNET.contracts.feeToken,
    stake_token: TESTNET.contracts.feeToken,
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

function accountEntryWithSigners(signers: { address: string; weight: number }[]) {
  return {
    signers: signers.map(
      ({ address, weight }) =>
        new xdr.Signer({
          key: xdr.SignerKey.signerKeyTypeEd25519(StrKey.decodeEd25519PublicKey(address)),
          weight,
        }),
    ),
  };
}

interface MockCron {
  contractId: string;
  publicKey?: string;
  adminTimeout?: number;
  server: { getAccountEntry: ReturnType<typeof vi.fn> };
  prepareSetPaused: ReturnType<typeof vi.fn>;
  prepareSetTargetHalted: ReturnType<typeof vi.fn>;
  prepareSetMinStake: ReturnType<typeof vi.fn>;
  prepareSetProtocolFee: ReturnType<typeof vi.fn>;
  prepareProposeUpgrade: ReturnType<typeof vi.fn>;
  prepareApplyUpgrade: ReturnType<typeof vi.fn>;
  prepareCancelUpgrade: ReturnType<typeof vi.fn>;
  prepareSetUpgradeDelay: ReturnType<typeof vi.fn>;
}

function createMockCron(publicKey: string | undefined, signers: { address: string; weight: number }[] = []): MockCron {
  return {
    contractId: TESTNET.contracts.registry,
    publicKey,
    adminTimeout: undefined,
    server: {
      getAccountEntry: vi.fn(async () => accountEntryWithSigners(signers)),
    },
    prepareSetPaused: vi.fn(async (paused: boolean) => makeUnsigned(`AAAA_PAUSED_${paused}`)),
    prepareSetTargetHalted: vi.fn(async (target: string, halted: boolean) => makeUnsigned(`AAAA_HALT_${target.slice(0, 6)}_${halted}`)),
    prepareSetMinStake: vi.fn(async (amount: bigint) => makeUnsigned(`AAAA_MIN_STAKE_${amount}`)),
    prepareSetProtocolFee: vi.fn(async (bps: number, treasury?: string) => makeUnsigned(`AAAA_FEE_${bps}_${treasury ?? "NONE"}`)),
    prepareProposeUpgrade: vi.fn(async () => makeUnsigned("AAAA_PROPOSE_UPGRADE", 1_800_086_400n)),
    prepareApplyUpgrade: vi.fn(async () => makeUnsigned("AAAA_APPLY_UPGRADE")),
    prepareCancelUpgrade: vi.fn(async () => makeUnsigned("AAAA_CANCEL_UPGRADE")),
    prepareSetUpgradeDelay: vi.fn(async (delay: bigint) => makeUnsigned(`AAAA_UPGRADE_DELAY_${delay}`)),
  };
}

function setup({
  account,
  configOverrides,
  signers = [],
  pendingUpgrade,
  upgradeDelay = 86_400n,
}: {
  account?: string;
  configOverrides?: Partial<Config>;
  signers?: { address: string; weight: number }[];
  pendingUpgrade?: PendingUpgrade;
  upgradeDelay?: bigint;
} = {}) {
  const cron = createMockCron(account, signers);
  state.account = account;
  state.registry = {
    cron,
    config: makeConfig(configOverrides),
    version: 6,
    pendingUpgrade,
    upgradeDelay,
  };
  return cron;
}

function adminCard(): HTMLElement {
  return screen.getByRole("heading", { name: "Admin transactions" }).closest("section")!;
}

function chooseAction(label: string) {
  const card = adminCard();
  fireEvent.click(within(card).getByRole("combobox", { name: "Admin action" }));
  const listbox = within(card).getByRole("listbox", { name: "Admin action" });
  const option = within(listbox)
    .getAllByRole("option")
    .find((el) => el.textContent?.includes(label));
  expect(option, `option "${label}"`).toBeTruthy();
  fireEvent.mouseDown(option!);
}

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

beforeEach(() => {
  vi.restoreAllMocks();
});

afterEach(() => {
  cleanup();
});

describe("Registry admin transactions (#422)", () => {
  it("stays hidden when disconnected or connected as a non-admin account", async () => {
    setup({ account: undefined });
    render(<Registry />);
    expect(screen.queryByRole("heading", { name: "Admin transactions" })).toBeNull();
    cleanup();

    const cron = setup({ account: OTHER, signers: [{ address: SIGNER, weight: 1 }] });
    render(<Registry />);
    await waitFor(() => expect(cron.server.getAccountEntry).toHaveBeenCalledWith(ADMIN));
    expect(screen.queryByRole("heading", { name: "Admin transactions" })).toBeNull();
  });

  it("stays hidden when the connected account is a zero-weight signer or lookup fails", async () => {
    const cronZero = setup({ account: SIGNER, signers: [{ address: SIGNER, weight: 0 }] });
    render(<Registry />);
    await waitFor(() => expect(cronZero.server.getAccountEntry).toHaveBeenCalledWith(ADMIN));
    expect(screen.queryByRole("heading", { name: "Admin transactions" })).toBeNull();
    cleanup();

    const cronErr = setup({ account: SIGNER });
    cronErr.server.getAccountEntry.mockRejectedValueOnce(new Error("RPC offline"));
    render(<Registry />);
    await waitFor(() => expect(cronErr.server.getAccountEntry).toHaveBeenCalledWith(ADMIN));
    expect(screen.queryByRole("heading", { name: "Admin transactions" })).toBeNull();
  });

  it("appears for a multisig signer and connects an unsigned admin-source client without signTransaction", async () => {
    const cron = setup({ account: SIGNER, signers: [{ address: SIGNER, weight: 1 }] });
    const adminClient = createMockCron(ADMIN);
    const connectSpy = vi.spyOn(SoroCron, "connect").mockResolvedValue(adminClient as unknown as SoroCron);

    render(<Registry />);
    const heading = await screen.findByRole("heading", { name: "Admin transactions" });
    const card = heading.closest("section")!;
    expect(within(card).getByText("Multisig signer")).toBeTruthy();

    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Build unsigned XDR" }));
    });

    expect(connectSpy).toHaveBeenCalledWith({
      network: expect.objectContaining({ rpcUrl: TESTNET.rpcUrl }),
      contractId: TESTNET.contracts.registry,
      publicKey: ADMIN,
    });
    expect(connectSpy.mock.calls[0][0]).not.toHaveProperty("signTransaction");
    expect(adminClient.adminTimeout).toBe(86_400);
    expect(adminClient.prepareSetPaused).toHaveBeenCalledWith(true);
    expect(cron.prepareSetPaused).not.toHaveBeenCalled();

    const xdrField = within(card).getByLabelText("Unsigned transaction XDR") as HTMLTextAreaElement;
    expect(xdrField.value).toBe("AAAA_PAUSED_true");
    expect(within(card).getByText(/Next steps \(not yet signed or submitted\)/)).toBeTruthy();
  });

  it("builds unsigned XDR for pause and resume", async () => {
    const cron = setup({ account: ADMIN, configOverrides: { paused: false } });
    render(<Registry />);
    const card = adminCard();
    expect(within(card).getByText("Admin")).toBeTruthy();
    expect(await violations()).toEqual([]);

    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Build unsigned XDR" }));
    });
    expect(cron.prepareSetPaused).toHaveBeenCalledWith(true);
    expect((within(card).getByLabelText("Unsigned transaction XDR") as HTMLTextAreaElement).value).toBe("AAAA_PAUSED_true");
    expect(await violations()).toEqual([]);

    // Switching mode clears stale XDR and builds resume.
    fireEvent.click(within(card).getByRole("tab", { name: "Resume registry" }));
    expect(within(card).queryByLabelText("Unsigned transaction XDR")).toBeNull();

    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Build unsigned XDR" }));
    });
    expect(cron.prepareSetPaused).toHaveBeenCalledWith(false);
    expect((within(card).getByLabelText("Unsigned transaction XDR") as HTMLTextAreaElement).value).toBe("AAAA_PAUSED_false");
  });

  it("validates and builds unsigned XDR for halting and resuming a target", async () => {
    const cron = setup({ account: ADMIN });
    render(<Registry />);
    const card = adminCard();
    chooseAction("Halt or resume target");

    const buildBtn = () => within(card).getByRole("button", { name: "Build unsigned XDR" }) as HTMLButtonElement;
    expect(buildBtn().disabled).toBe(true);

    fireEvent.change(within(card).getByLabelText("Target contract"), { target: { value: OTHER } });
    expect(within(card).getByText("Enter a valid contract address starting with C.")).toBeTruthy();
    expect(buildBtn().disabled).toBe(true);

    fireEvent.change(within(card).getByLabelText("Target contract"), { target: { value: TARGET } });
    expect(buildBtn().disabled).toBe(false);

    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareSetTargetHalted).toHaveBeenCalledWith(TARGET, true);

    fireEvent.click(within(card).getByRole("tab", { name: "Resume target" }));
    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareSetTargetHalted).toHaveBeenCalledWith(TARGET, false);
  });

  it("validates and builds unsigned XDR for minimum keeper stake", async () => {
    const cron = setup({ account: ADMIN });
    render(<Registry />);
    const card = adminCard();
    chooseAction("Minimum keeper stake");

    const input = within(card).getByLabelText("Minimum stake") as HTMLInputElement;
    expect(input.value).toBe("10");

    fireEvent.change(input, { target: { value: "-5" } });
    expect((within(card).getByRole("button", { name: "Build unsigned XDR" }) as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(input, { target: { value: "25" } });
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Build unsigned XDR" }));
    });
    expect(cron.prepareSetMinStake).toHaveBeenCalledWith(250_000_000n);
    expect((within(card).getByLabelText("Unsigned transaction XDR") as HTMLTextAreaElement).value).toBe("AAAA_MIN_STAKE_250000000");
  });

  it("validates and builds unsigned XDR for protocol fee (enabled and disabled)", async () => {
    const cron = setup({ account: ADMIN });
    render(<Registry />);
    const card = adminCard();
    chooseAction("Protocol fee");

    const bpsInput = within(card).getByLabelText("Protocol fee (bps)") as HTMLInputElement;
    const treasuryInput = within(card).getByLabelText("Treasury address") as HTMLInputElement;
    const buildBtn = () => within(card).getByRole("button", { name: "Build unsigned XDR" }) as HTMLButtonElement;

    fireEvent.change(bpsInput, { target: { value: "1200" } });
    expect(within(card).getByText(/between 0 and 1000/)).toBeTruthy();
    expect(buildBtn().disabled).toBe(true);

    fireEvent.change(bpsInput, { target: { value: "300" } });
    fireEvent.change(treasuryInput, { target: { value: "" } });
    expect(within(card).getByText("A non-zero protocol fee requires a treasury address.")).toBeTruthy();
    expect(buildBtn().disabled).toBe(true);

    fireEvent.change(treasuryInput, { target: { value: TREASURY } });
    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareSetProtocolFee).toHaveBeenCalledWith(300, TREASURY);

    // Turning protocol fee off allows omitting treasury.
    fireEvent.change(bpsInput, { target: { value: "0" } });
    fireEvent.change(treasuryInput, { target: { value: "" } });
    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareSetProtocolFee).toHaveBeenCalledWith(0, undefined);
  });

  it("builds unsigned XDR for upgrades (propose, apply, cancel and delay)", async () => {
    const pendingUpgrade: PendingUpgrade = {
      wasm_hash: new Uint8Array([0xaa, 0xbb, 0xcc]),
      proposed_at: 1_800_000_000n,
      available_at: 1_800_086_400n,
    };
    const cron = setup({ account: ADMIN, pendingUpgrade, upgradeDelay: 86_400n });
    render(<Registry />);
    const card = adminCard();
    const buildBtn = () => within(card).getByRole("button", { name: "Build unsigned XDR" }) as HTMLButtonElement;

    // Propose upgrade
    chooseAction("Propose upgrade");
    fireEvent.change(within(card).getByLabelText("WASM hash"), { target: { value: "not-hex" } });
    expect(buildBtn().disabled).toBe(true);
    fireEvent.change(within(card).getByLabelText("WASM hash"), { target: { value: WASM_HASH.toUpperCase() } });
    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareProposeUpgrade).toHaveBeenCalledWith(WASM_HASH);
    expect(within(card).getByText("Available from")).toBeTruthy();
    expect((within(card).getByLabelText("Unsigned transaction XDR") as HTMLTextAreaElement).value).toBe("AAAA_PROPOSE_UPGRADE");

    // Apply upgrade
    chooseAction("Apply upgrade");
    expect(within(card).getByText(/aabbcc/)).toBeTruthy();
    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareApplyUpgrade).toHaveBeenCalledTimes(1);
    expect((within(card).getByLabelText("Unsigned transaction XDR") as HTMLTextAreaElement).value).toBe("AAAA_APPLY_UPGRADE");

    // Cancel upgrade
    chooseAction("Cancel upgrade");
    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareCancelUpgrade).toHaveBeenCalledTimes(1);
    expect((within(card).getByLabelText("Unsigned transaction XDR") as HTMLTextAreaElement).value).toBe("AAAA_CANCEL_UPGRADE");

    // Upgrade delay
    chooseAction("Upgrade delay");
    const delayInput = within(card).getByLabelText("Upgrade delay (seconds)");
    fireEvent.change(delayInput, { target: { value: "100" } });
    expect(buildBtn().disabled).toBe(true);
    fireEvent.change(delayInput, { target: { value: "172800" } });
    await act(async () => {
      fireEvent.click(buildBtn());
    });
    expect(cron.prepareSetUpgradeDelay).toHaveBeenCalledWith(172_800n);
  });

  it("copies and downloads the built XDR and reports simulation errors cleanly", async () => {
    const cron = setup({ account: ADMIN });
    const writeText = vi.fn(async () => {});
    Object.defineProperty(navigator, "clipboard", { value: { writeText }, configurable: true });

    const createObjectURL = vi.fn(() => "blob:unsigned-xdr");
    const revokeObjectURL = vi.fn();
    vi.stubGlobal("URL", Object.assign(URL, { createObjectURL, revokeObjectURL }));
    const clickSpy = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    render(<Registry />);
    const card = adminCard();

    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Build unsigned XDR" }));
    });

    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Copy XDR" }));
    });
    expect(writeText).toHaveBeenCalledWith("AAAA_PAUSED_true");
    expect(within(card).getByRole("button", { name: "Copied" })).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Download .xdr" }));
    expect(createObjectURL).toHaveBeenCalledTimes(1);
    const blob = (createObjectURL.mock.calls[0] as unknown as [Blob])[0];
    expect(blob).toBeInstanceOf(Blob);
    expect(await blob.text()).toBe("AAAA_PAUSED_true");
    expect(clickSpy).toHaveBeenCalledTimes(1);
    expect(revokeObjectURL).toHaveBeenCalledWith("blob:unsigned-xdr");

    // Simulation error surfaces cleanly and does not show stale XDR.
    cron.prepareSetPaused.mockRejectedValueOnce(new Error("Simulation rejected: NotAuthorized"));
    fireEvent.click(within(card).getByRole("tab", { name: "Resume registry" }));
    await act(async () => {
      fireEvent.click(within(card).getByRole("button", { name: "Build unsigned XDR" }));
    });
    expect(within(card).getByRole("alert").textContent).toContain("Simulation rejected: NotAuthorized");
    expect(within(card).queryByLabelText("Unsigned transaction XDR")).toBeNull();
  });
});
