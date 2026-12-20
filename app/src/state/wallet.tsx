import { createContext, useCallback, useContext, useEffect, useState, type ReactNode } from "react";
import { getAddress, getNetworkDetails, isAllowed, isConnected, requestAccess } from "@stellar/freighter-api";
import { useNetwork, walletMismatch, type AppNetwork } from "./network";

export { signTransaction } from "@stellar/freighter-api";

interface WalletState {
  account?: string;
  /** Asks Freighter for access. Throws with a readable message on failure. */
  connect: () => Promise<string>;
  disconnect: () => void;
  /** Opens the connect dialog. */
  promptConnect: () => void;
  connectOpen: boolean;
  closeConnect: () => void;
  /** Set while the connected Freighter is on another network than the dashboard (#225). */
  networkWarning?: string;
}

const WalletContext = createContext<WalletState | null>(null);
const REMEMBER_KEY = "sorocron.wallet";

function remember(on: boolean) {
  try {
    if (on) localStorage.setItem(REMEMBER_KEY, "freighter");
    else localStorage.removeItem(REMEMBER_KEY);
  } catch {
    // Storage can be unavailable (private mode); the wallet still works for this visit.
  }
}

function remembered(): boolean {
  try {
    return localStorage.getItem(REMEMBER_KEY) === "freighter";
  } catch {
    return false;
  }
}

/** Why Freighter can't sign for `network` right now, if it can't. */
async function mismatch(network: AppNetwork): Promise<string | undefined> {
  return walletMismatch(await getNetworkDetails(), network);
}

export function WalletProvider({ children }: { children: ReactNode }) {
  const { network } = useNetwork();
  const [account, setAccount] = useState<string>();
  const [connectOpen, setConnectOpen] = useState(false);
  const [networkWarning, setNetworkWarning] = useState<string>();
  const promptConnect = useCallback(() => setConnectOpen(true), []);
  const closeConnect = useCallback(() => setConnectOpen(false), []);

  // Restore a previous session without prompting, if Freighter still allows this site.
  useEffect(() => {
    if (!remembered()) return;
    (async () => {
      const allowed = await isAllowed();
      if (!allowed.isAllowed) return remember(false);
      const { address, error } = await getAddress();
      if (!error && address) setAccount(address);
    })().catch(() => remember(false));
  }, []);

  const connect = useCallback(async () => {
    const installed = await isConnected();
    if (!installed.isConnected) {
      throw new Error("Freighter isn't installed in this browser.");
    }
    const access = await requestAccess();
    if (access.error) throw new Error(access.error.message);
    const wrong = await mismatch(network);
    if (wrong) throw new Error(wrong);
    setAccount(access.address);
    remember(true);
    return access.address;
  }, [network]);

  // Switching the dashboard's network leaves Freighter where it was: say so
  // while they differ, since every transaction would fail.
  useEffect(() => {
    if (!account) return setNetworkWarning(undefined);
    let live = true;
    mismatch(network)
      .then((wrong) => live && setNetworkWarning(wrong))
      .catch(() => live && setNetworkWarning(undefined));
    return () => {
      live = false;
    };
  }, [account, network]);

  const disconnect = useCallback(() => {
    setAccount(undefined);
    remember(false);
  }, []);

  return (
    <WalletContext.Provider value={{ account, connect, disconnect, promptConnect, connectOpen, closeConnect, networkWarning }}>
      {children}
    </WalletContext.Provider>
  );
}

export function useWallet(): WalletState {
  const ctx = useContext(WalletContext);
  if (!ctx) throw new Error("useWallet outside WalletProvider");
  return ctx;
}
