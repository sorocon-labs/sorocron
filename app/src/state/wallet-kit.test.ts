import { describe, expect, it, vi, beforeEach } from "vitest";

// Mock the kit before importing our module.
const authModal = vi.fn();
const getNetwork = vi.fn();
const signTransaction = vi.fn();
const setWallet = vi.fn();
const getAddress = vi.fn();
const fetchAddress = vi.fn();
const disconnect = vi.fn();
const init = vi.fn();

vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  Networks: { TESTNET: "TESTNET", STANDALONE: "STANDALONE" },
  StellarWalletsKit: {
    init: (...a: unknown[]) => init(...a),
    authModal: (...a: unknown[]) => authModal(...a),
    getNetwork: (...a: unknown[]) => getNetwork(...a),
    signTransaction: (...a: unknown[]) => signTransaction(...a),
    setWallet: (...a: unknown[]) => setWallet(...a),
    getAddress: (...a: unknown[]) => getAddress(...a),
    fetchAddress: (...a: unknown[]) => fetchAddress(...a),
    disconnect: (...a: unknown[]) => disconnect(...a),
    selectedModule: { id: "freighter" },
  },
}));

vi.mock("@creit.tech/stellar-wallets-kit/modules/utils", () => ({
  defaultModules: () => ["freighter", "xbull", "albedo", "lobstr"],
}));

import {
  WALLET_STORAGE_KEY,
  checkWalletNetwork,
  initKit,
  pickWallet,
  signTx,
} from "./wallet-kit";
import type { AppNetwork } from "./network";

const testnet: AppNetwork = {
  name: "testnet",
  label: "Testnet",
  rpcUrl: "https://soroban-testnet.stellar.org",
  networkPassphrase: "Test SDF Network ; September 2015",
  explorer: "https://stellar.expert/explorer/testnet",
  friendbot: "https://friendbot.stellar.org",
  contracts: { registry: "C…", executor: "C…", ttlGuardian: "C…", feeToken: "C…" },
} as AppNetwork;

const local: AppNetwork = {
  ...testnet,
  name: "local",
  label: "Local",
  rpcUrl: "http://localhost:8000/rpc",
  networkPassphrase: "Standalone Network ; February 2017",
};

beforeEach(() => {
  vi.clearAllMocks();
  localStorage.clear();
});

describe("initKit", () => {
  it("passes the remembered wallet id and the dashboard's network", () => {
    localStorage.setItem(WALLET_STORAGE_KEY, "xbull");
    initKit(testnet);
    expect(init).toHaveBeenCalledWith(
      expect.objectContaining({
        network: "TESTNET",
        selectedWalletId: "xbull",
      }),
    );
  });

  it("uses STANDALONE for local", () => {
    initKit(local);
    expect(init).toHaveBeenCalledWith(expect.objectContaining({ network: "STANDALONE" }));
  });
});

describe("pickWallet", () => {
  it("opens the picker and remembers the chosen module", async () => {
    authModal.mockResolvedValue({ address: "GABC" });
    const address = await pickWallet();
    expect(authModal).toHaveBeenCalledTimes(1);
    expect(address).toBe("GABC");
    expect(localStorage.getItem(WALLET_STORAGE_KEY)).toBe("freighter");
  });

  it("offers at least four wallets via defaultModules", async () => {
    const { defaultModules } = await import("@creit.tech/stellar-wallets-kit/modules/utils");
    const mods = defaultModules();
    expect(mods.length).toBeGreaterThanOrEqual(4);
    expect(mods).toEqual(expect.arrayContaining(["freighter", "xbull", "albedo", "lobstr"]));
  });
});

describe("checkWalletNetwork", () => {
  it("returns undefined when the wallet matches", async () => {
    getNetwork.mockResolvedValue({ network: "TESTNET", networkPassphrase: testnet.networkPassphrase });
    await expect(checkWalletNetwork(testnet)).resolves.toBeUndefined();
  });

  it("explains the mismatch on testnet", async () => {
    getNetwork.mockResolvedValue({ network: "PUBLIC", networkPassphrase: "Public Global Stellar Network ; September 2015" });
    const msg = await checkWalletNetwork(testnet);
    expect(msg).toMatch(/another network/i);
    expect(msg).toMatch(/Testnet/);
  });

  it("explains the mismatch on local with the RPC to add", async () => {
    getNetwork.mockResolvedValue({ network: "TESTNET", networkPassphrase: testnet.networkPassphrase });
    const msg = await checkWalletNetwork(local);
    expect(msg).toMatch(/another network/i);
    expect(msg).toContain(local.rpcUrl);
  });

  it("passes through when the wallet can't report its network (Albedo)", async () => {
    getNetwork.mockRejectedValue(new Error("not supported"));
    await expect(checkWalletNetwork(testnet)).resolves.toBeUndefined();
  });
});

describe("signTx", () => {
  it("signs with the dashboard's passphrase", async () => {
    signTransaction.mockResolvedValue({ signedTxXdr: "SIGNED" });
    const out = await signTx("XDR", testnet);
    expect(out).toBe("SIGNED");
    expect(signTransaction).toHaveBeenCalledWith("XDR", {
      networkPassphrase: testnet.networkPassphrase,
    });
  });
});