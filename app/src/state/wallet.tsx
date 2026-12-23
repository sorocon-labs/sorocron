import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { StellarWalletsKit } from "@creit.tech/stellar-wallets-kit";
import { useNetwork } from "./network";
import {
  WALLET_STORAGE_KEY,
  checkWalletNetwork,
  getWalletAddress,
  initKit,
  pickWallet,
  signTx,
  walletPassphrase,
} from "./wallet-kit";

export { signTx as signTransaction };

interface WalletState {
  account?: string;
  /** Opens the wallet picker. Throws with a readable message on failure. */
  connect: () => Promise<string>;
  disconnect: () => void;
  /** Opens the connect dialog. */
  promptConnect: () => void;
  connectOpen: boolean;
  closeConnect: () => void;
  /** Set while the connected wallet is on another network than the dashboard (#225). */
  networkWarning?: string;
}

const WalletContext = createContext<WalletState | null>(null);

function remembered(): string | undefined {
  try {
    return localStorage.getItem(WALLET_STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

function remember(id: string | undefined) {
  try {
    if (id) localStorage.setItem(WALLET_STORAGE_KEY, id);
    else localStorage.removeItem(WALLET_STORAGE_KEY);
  } catch {
    // Storage can be unavailable (private mode); the wallet still works for this visit.
  }
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const { network } = useNetwork();
  const [account, setAccount] = useState<string>();
  const [connectOpen, setConnectOpen] = useState(false);
  const [networkWarning, setNetworkWarning] = useState<string>();
  const promptedRef = useRef(false);
  const promptConnect = useCallback(() => setConnectOpen(true), []);
  const closeConnect = useCallback(() => setConnectOpen(false), []);

  // Initialize the kit once per network. Re-init when the dashboard switches
  // network so the kit's network passphrase follows (#225).
  useEffect(() => {
    initKit(network);
  }, [network]);

  // Restore a previous session on reload, using the remembered module id.
  useEffect(() => {
    if (promptedRef.current) return;
    promptedRef.current = true;
    const id = remembered();
    if (!id) return;
    (async () => {
      StellarWalletsKit.setWallet(id);
      const address = await getWalletAddress();
      if (address) setAccount(address);
    })().catch(() => remember(undefined));
  }, []);

  const connect = useCallback(async () => {
    const address = await pickWallet();
    const wrong = await checkWalletNetwork(network);
    if (wrong) {
      remember(undefined);
      throw new Error(wrong);
    }
    setAccount(address);
    return address;
  }, [network]);

  // Switching the dashboard's network leaves the wallet where it was: say so
  // while they differ, since every transaction would fail.
  useEffect(() => {
    if (!account) {
      setNetworkWarning(undefined);
      return;
    }
    let live = true;
    checkWalletNetwork(network)
      .then((wrong) => live && setNetworkWarning(wrong))
      .catch(() => live && setNetworkWarning(undefined));
    return () => {
      live = false;
    };
  }, [account, network]);

  const disconnect = useCallback(() => {
    setAccount(undefined);
    remember(undefined);
    setNetworkWarning(undefined);
  }, []);

  return (
    <WalletContext.Provider
      value={{ account, connect, disconnect, promptConnect, connectOpen, closeConnect, networkWarning }}
    >
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet outside WalletProvider");
  return ctx;
}