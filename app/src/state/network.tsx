/**
 * Which network the dashboard talks to (#225): Stellar testnet, or a local
 * network such as `docker run -p 8000:8000 stellar/quickstart --local`, like
 * the CLI's STELLAR_NETWORK. It comes from `?network=` (the selector sets
 * it), and `?registry=` and `?rpc=` point the dashboard at another
 * deployment:
 *
 *   /?network=local#/jobs
 *   /?network=local&registry=C…&rpc=http://localhost:8000/rpc
 */
import { createContext, useCallback, useContext, useEffect, useMemo, useState, type ReactNode } from "react";
import { LOCAL, TESTNET, type NetworkConfig } from "@sorocron/sdk";
import { Asset, StrKey } from "@stellar/stellar-sdk";

export type NetworkName = "testnet" | "local";

export interface AppNetwork extends NetworkConfig {
  name: NetworkName;
  /** How the header names it. */
  label: string;
  /** Funds new accounts; empty where there is none. */
  friendbot: string;
}

export const NETWORK_OPTIONS: { value: NetworkName; label: string; hint: string }[] = [
  { value: "testnet", label: "Testnet", hint: "Stellar's public test network" },
  { value: "local", label: "Local", hint: "stellar/quickstart on localhost:8000" },
];

type Contracts = NetworkConfig["contracts"];

/**
 * The local deployment `npm run deploy` writes with STELLAR_NETWORK=local.
 * Vite reads it when it serves or builds the app; without one the glob
 * matches nothing.
 */
const localFiles = import.meta.glob<Partial<Contracts>>("../../../deployments/local.json", { eager: true, import: "default" });
const LOCAL_DEPLOYMENT: Partial<Contracts> | undefined = Object.values(localFiles)[0];

export interface NetworkChoice {
  network: AppNetwork;
  /**
   * Why the address can't be followed as written. With no registry to read
   * (a local network without a deployment), the dashboard shows this instead
   * of registry data.
   */
  problem?: string;
}

/**
 * The network a page address asks for. `local` is the local deployment's
 * contracts; anything but `testnet` or `local` falls back to testnet with a
 * `problem`, as do a `registry` that isn't a contract address and an `rpc`
 * that isn't an http(s) URL.
 */
export function parseNetwork(search: string, localDeployment: Partial<Contracts> | undefined = LOCAL_DEPLOYMENT): NetworkChoice {
  const params = new URLSearchParams(search);
  const problems: string[] = [];
  const asked = (params.get("network") ?? "").trim().toLowerCase();
  let name: NetworkName = "testnet";
  if (asked === "local") name = "local";
  else if (asked && asked !== "testnet") problems.push(`The dashboard runs on testnet or a local network, not "${asked}", so it's showing testnet.`);

  const defaults = name === "local" ? LOCAL : TESTNET;
  const contracts: Contracts =
    name === "local"
      ? {
          registry: localDeployment?.registry ?? "",
          executor: localDeployment?.executor ?? "",
          ttlGuardian: localDeployment?.ttlGuardian ?? "",
          // The native XLM contract's id depends only on the network.
          feeToken: localDeployment?.feeToken ?? Asset.native().contractId(LOCAL.networkPassphrase),
          counter: localDeployment?.counter,
          flagResolver: localDeployment?.flagResolver,
        }
      : { ...TESTNET.contracts };

  const registry = params.get("registry")?.trim();
  if (registry) {
    if (StrKey.isValidContract(registry)) contracts.registry = registry;
    else problems.push(`"${registry}" isn't a contract address, so the dashboard is using the ${name} registry.`);
  }
  let rpcUrl = defaults.rpcUrl;
  const rpc = params.get("rpc")?.trim();
  if (rpc) {
    if (/^https?:\/\/[^\s/]+/.test(rpc)) rpcUrl = rpc;
    else problems.push(`"${rpc}" isn't an http or https address, so the dashboard is using ${defaults.rpcUrl}.`);
  }
  if (!contracts.registry) {
    problems.push("There's no SoroCron deployment on this local network yet. Deploy one with STELLAR_NETWORK=local npm run deploy and restart the dashboard, or add ?registry=C… to the address.");
  }

  return {
    network: {
      name,
      label: NETWORK_OPTIONS.find((o) => o.value === name)!.label,
      rpcUrl,
      networkPassphrase: defaults.networkPassphrase,
      explorer: defaults.explorer,
      friendbot: defaults.friendbot,
      contracts,
    },
    problem: problems.length ? problems.join(" ") : undefined,
  };
}

/**
 * The query string that switches to `name`, keeping other parameters but
 * dropping `registry` and `rpc`, which belonged to the previous network.
 * Testnet, the default, needs no parameter.
 */
export function searchFor(search: string, name: NetworkName): string {
  const params = new URLSearchParams(search);
  params.delete("registry");
  params.delete("rpc");
  if (name === "testnet") params.delete("network");
  else params.set("network", name);
  const query = params.toString();
  return query ? `?${query}` : "";
}

/** What identifies the registry a network points at: data loaded for another key is stale. */
export function networkKey(network: NetworkConfig): string {
  return `${network.networkPassphrase}|${network.rpcUrl}|${network.contracts.registry}`;
}

/** An explorer page for an account, contract or transaction, where the network has an explorer. */
export function explorerUrl(network: NetworkConfig, kind: "account" | "contract" | "tx", id: string): string | undefined {
  return network.explorer ? `${network.explorer}/${kind}/${id}` : undefined;
}

/**
 * Why Freighter can't sign for `network`, from its `getNetworkDetails`, or
 * `undefined` when it's on the right network (or can't say).
 */
export function walletMismatch(
  details: { network?: string; networkPassphrase?: string; error?: unknown },
  network: AppNetwork,
): string | undefined {
  if (details.error || !details.networkPassphrase || details.networkPassphrase === network.networkPassphrase) return undefined;
  const now = details.network ? `Freighter is set to ${details.network}` : "Freighter is on another network";
  return network.name === "local"
    ? `${now}. Add a custom network in Freighter with the passphrase "${network.networkPassphrase}" and RPC ${network.rpcUrl}, switch to it, and try again.`
    : `${now}. Switch it to ${network.label} and try again.`;
}

interface NetworkState extends NetworkChoice {
  /** Switches network in place: the address changes and registry data reloads. */
  switchTo: (name: NetworkName) => void;
}

// Without a provider (in tests), the dashboard is on testnet.
const NetworkContext = createContext<NetworkState>({ ...parseNetwork("", undefined), switchTo: () => {} });

export function NetworkProvider({
  children,
  localDeployment = LOCAL_DEPLOYMENT,
}: {
  children: ReactNode;
  /** The local network's contracts; `null` for none. Default: deployments/local.json. */
  localDeployment?: Partial<Contracts> | null;
}) {
  const [search, setSearch] = useState(() => window.location.search);
  useEffect(() => {
    const onPop = () => setSearch(window.location.search);
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);
  const choice = useMemo(() => parseNetwork(search, localDeployment ?? undefined), [search, localDeployment]);
  const switchTo = useCallback((name: NetworkName) => {
    const url = new URL(window.location.href);
    url.search = searchFor(url.search, name);
    window.history.pushState(null, "", url);
    setSearch(url.search);
  }, []);
  const value = useMemo(() => ({ ...choice, switchTo }), [choice, switchTo]);
  return <NetworkContext.Provider value={value}>{children}</NetworkContext.Provider>;
}

export function useNetwork(): NetworkState {
  return useContext(NetworkContext);
}
