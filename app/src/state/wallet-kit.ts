import { StellarWalletsKit, Networks } from "@creit.tech/stellar-wallets-kit";
import { defaultModules } from "@creit.tech/stellar-wallets-kit/modules/utils";
import type { AppNetwork } from "./network";

export const WALLET_STORAGE_KEY = "sorocron.wallet";

const NETWORK_MAP: Record<AppNetwork["name"], Networks> = {
  testnet: Networks.TESTNET,
  local: Networks.STANDALONE,
};

/** The wallet used last. Storage can be unavailable (private mode). */
export function rememberedWallet(): string | undefined {
  try {
    return localStorage.getItem(WALLET_STORAGE_KEY) ?? undefined;
  } catch {
    return undefined;
  }
}

export function rememberWallet(id: string | undefined) {
  try {
    if (id) localStorage.setItem(WALLET_STORAGE_KEY, id);
    else localStorage.removeItem(WALLET_STORAGE_KEY);
  } catch {
    // The wallet still works for this visit.
  }
}

export function initKit(network: AppNetwork) {
  StellarWalletsKit.init({
    network: NETWORK_MAP[network.name],
    modules: defaultModules(),
    selectedWalletId: rememberedWallet(),
  });
}

export async function pickWallet(): Promise<string> {
  const { address } = await StellarWalletsKit.authModal();
  const mod = StellarWalletsKit.selectedModule as unknown as {
    id?: string;
    productId?: string;
  };
  const id = mod?.id ?? mod?.productId;
  rememberWallet(id);
  return address;
}

/** The kit's cached address (no wallet query). */
export async function getWalletAddress(): Promise<string> {
  const { address } = await StellarWalletsKit.getAddress();
  return address;
}

/** Asks the wallet for its address and refreshes the kit's memory. */
export async function fetchWalletAddress(): Promise<string> {
  const { address } = await StellarWalletsKit.fetchAddress();
  return address;
}

export async function walletPassphrase(): Promise<string | undefined> {
  try {
    const { networkPassphrase } = await StellarWalletsKit.getNetwork();
    return networkPassphrase;
  } catch {
    // Some wallets (Albedo) can't report the network — pass through.
    return undefined;
  }
}

export async function checkWalletNetwork(network: AppNetwork): Promise<string | undefined> {
  const passphrase = await walletPassphrase();
  if (!passphrase || passphrase === network.networkPassphrase) return undefined;
  return network.name === "local"
    ? `Your wallet is on another network. Add a custom network with passphrase "${network.networkPassphrase}" and RPC ${network.rpcUrl}, switch to it, and try again.`
    : `Your wallet is on another network. Switch it to ${network.label} and try again.`;
}

export async function signTx(xdr: string, network: AppNetwork): Promise<string> {
  const { signedTxXdr } = await StellarWalletsKit.signTransaction(xdr, {
    networkPassphrase: network.networkPassphrase,
  });
  return signedTxXdr;
}
