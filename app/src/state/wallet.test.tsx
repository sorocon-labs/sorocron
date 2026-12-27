import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { TESTNET } from "@sorocron/sdk";
import { NetworkProvider, parseNetwork } from "./network";
import { WalletProvider, useWallet } from "./wallet";
import { signTx, WALLET_STORAGE_KEY } from "./wallet-kit";

const kit = vi.hoisted(() => ({
  init: vi.fn(),
  authModal: vi.fn(),
  getNetwork: vi.fn(),
  signTransaction: vi.fn(),
  setWallet: vi.fn(),
  getAddress: vi.fn(),
  fetchAddress: vi.fn(),
  disconnect: vi.fn(),
  selectedModule: { id: "freighter" },
}));

vi.mock("@creit.tech/stellar-wallets-kit", () => ({
  Networks: { TESTNET: "TESTNET", STANDALONE: "STANDALONE" },
  StellarWalletsKit: {
    init: (...a: unknown[]) => kit.init(...a),
    authModal: (...a: unknown[]) => kit.authModal(...a),
    getNetwork: (...a: unknown[]) => kit.getNetwork(...a),
    signTransaction: (...a: unknown[]) => kit.signTransaction(...a),
    setWallet: (...a: unknown[]) => kit.setWallet(...a),
    getAddress: (...a: unknown[]) => kit.getAddress(...a),
    fetchAddress: (...a: unknown[]) => kit.fetchAddress(...a),
    disconnect: (...a: unknown[]) => kit.disconnect(...a),
    selectedModule: kit.selectedModule,
  },
}));

vi.mock("@creit.tech/stellar-wallets-kit/modules/utils", () => ({
  defaultModules: () => ["freighter", "xbull", "albedo", "lobstr"],
}));

let state: ReturnType<typeof useWallet> | undefined;

function Probe() {
  state = useWallet();
  return null;
}

function renderWallet() {
  render(
    <NetworkProvider>
      <WalletProvider>
        <Probe />
      </WalletProvider>
    </NetworkProvider>,
  );
}

beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
  kit.getNetwork.mockResolvedValue({ networkPassphrase: TESTNET.networkPassphrase });
  kit.getAddress.mockResolvedValue({ address: "" });
  kit.fetchAddress.mockResolvedValue({ address: "" });
});

afterEach(() => {
  cleanup();
  localStorage.clear();
  window.history.replaceState(null, "", "/");
});

describe("wallet state", () => {
  it("connects, opens and closes the picker, and remembers the wallet", async () => {
    kit.authModal.mockResolvedValue({ address: "GABC" });
    renderWallet();

    await act(async () => {
      state!.promptConnect();
    });
    expect(state!.connectOpen).toBe(true);

    await act(async () => {
      state!.closeConnect();
    });
    expect(state!.connectOpen).toBe(false);

    await act(async () => {
      await state!.connect();
    });
    expect(state!.account).toBe("GABC");
    expect(state!.networkWarning).toBeUndefined();
    expect(kit.authModal).toHaveBeenCalledTimes(1);
    expect(kit.getNetwork).toHaveBeenCalledTimes(2);
    expect(kit.init).toHaveBeenCalledWith(
      expect.objectContaining({
        network: "TESTNET",
        selectedWalletId: undefined,
      }),
    );
    expect(localStorage.getItem(WALLET_STORAGE_KEY)).toBe("freighter");
  });

  it("propagates a refused connection without changing state", async () => {
    const refusal = new Error("User refused");
    kit.authModal.mockRejectedValue(refusal);
    renderWallet();

    await act(async () => {
      await expect(state!.connect()).rejects.toBe(refusal);
    });
    expect(state!.account).toBeUndefined();
    expect(state!.networkWarning).toBeUndefined();
    expect(kit.getNetwork).not.toHaveBeenCalled();
    expect(localStorage.getItem(WALLET_STORAGE_KEY)).toBeNull();
  });

  it("disconnects and clears the remembered wallet", async () => {
    kit.authModal.mockResolvedValue({ address: "GABC" });
    renderWallet();
    await act(async () => {
      await state!.connect();
    });

    await act(async () => {
      state!.disconnect();
    });
    expect(state!.account).toBeUndefined();
    expect(state!.networkWarning).toBeUndefined();
    expect(localStorage.getItem(WALLET_STORAGE_KEY)).toBeNull();
  });

  it("updates the account when the user reconnects with another wallet", async () => {
    kit.authModal.mockResolvedValueOnce({ address: "GABC" }).mockResolvedValueOnce({ address: "GXYZ" });
    renderWallet();

    await act(async () => {
      await state!.connect();
    });
    expect(state!.account).toBe("GABC");

    await act(async () => {
      await state!.connect();
    });
    expect(state!.account).toBe("GXYZ");
    expect(kit.authModal).toHaveBeenCalledTimes(2);
  });

  it("surfaces a signing error without wiping the connected account", async () => {
    kit.authModal.mockResolvedValue({ address: "GABC" });
    kit.signTransaction.mockRejectedValue(new Error("Signing refused"));
    renderWallet();
    await act(async () => {
      await state!.connect();
    });

    await act(async () => {
      await expect(signTx("XDR", parseNetwork("", undefined).network)).rejects.toThrow("Signing refused");
    });
    expect(kit.signTransaction).toHaveBeenCalledWith("XDR", {
      networkPassphrase: TESTNET.networkPassphrase,
    });
    expect(state!.account).toBe("GABC");
  });
});
