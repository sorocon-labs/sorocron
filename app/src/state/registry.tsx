import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { SoroCron, type Config, type Job, type Keeper, type KeeperStats, type PendingUpgrade } from "@sorocron/sdk";
import { signTransaction } from "@stellar/freighter-api";
import { networkKey, useNetwork } from "./network";

export const REPO_URL = "https://github.com/sorocon-labs/sorocron";
/** The documentation site, published with the app by .github/workflows/pages.yml. */
export const DOCS_URL = "https://sorocon-labs.github.io/sorocron/docs/";
const REFRESH_MS = 15_000;

export interface RegistryState {
  cron?: SoroCron;
  config?: Config;
  version?: number;
  jobs: Job[];
  /** `undefined` while unknown or without a wallet, `null` when not a keeper. */
  keeper?: Keeper | null;
  /** The connected keeper's reputation summary, when it is one. */
  keeperStats?: KeeperStats;
  /** Code upgrade the admin has announced (v5+). */
  pendingUpgrade?: PendingUpgrade;
  /** Seconds an announced upgrade waits (v5+). */
  upgradeDelay?: bigint;
  /**
   * Pending job handovers the connected account is part of: its own jobs
   * offered to someone else, and jobs offered to it. Job id to new owner.
   */
  handovers: Map<bigint, string>;
  loading: boolean;
  error?: string;
  updatedAt?: number;
  refresh: () => Promise<void>;
}

const RegistryContext = createContext<RegistryState | null>(null);

/**
 * One connection and one polling loop for the whole app, so every page sees
 * the same snapshot and refreshes together after a transaction. Switching
 * network (#225) drops everything loaded and connects to the new registry.
 */
export function RegistryProvider({ account, children }: { account?: string; children: ReactNode }) {
  const { network } = useNetwork();
  const key = networkKey(network);
  const [cron, setCron] = useState<SoroCron>();
  const [config, setConfig] = useState<Config>();
  const [version, setVersion] = useState<number>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [keeper, setKeeper] = useState<Keeper | null>();
  const [keeperStats, setKeeperStats] = useState<KeeperStats>();
  const [pendingUpgrade, setPendingUpgrade] = useState<PendingUpgrade>();
  const [upgradeDelay, setUpgradeDelay] = useState<bigint>();
  const [handovers, setHandovers] = useState<Map<bigint, string>>(() => new Map());
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string>();
  const [updatedAt, setUpdatedAt] = useState<number>();
  // The client a refresh is running for, so one never overlaps another for
  // the same registry, and one started before a switch is dropped.
  const inFlight = useRef<SoroCron>(undefined);
  const current = useRef<SoroCron>(undefined);

  // Another network is another registry: nothing loaded from the last one applies.
  useEffect(() => {
    current.current = undefined;
    setCron(undefined);
    setConfig(undefined);
    setVersion(undefined);
    setJobs([]);
    setKeeper(undefined);
    setKeeperStats(undefined);
    setPendingUpgrade(undefined);
    setUpgradeDelay(undefined);
    setHandovers(new Map());
    setUpdatedAt(undefined);
    setError(undefined);
    setLoading(true);
  }, [key]);

  useEffect(() => {
    let cancelled = false;
    if (!network.contracts.registry) {
      // Nothing to connect to; the shell explains why (the network's `problem`).
      setLoading(false);
      return;
    }
    SoroCron.connect({ network, publicKey: account, signTransaction: account ? signTransaction : undefined })
      .then((client) => {
        if (cancelled) return;
        current.current = client;
        setCron(client);
      })
      .catch((err) => {
        if (cancelled) return;
        setError(describe(err));
        setLoading(false);
      });
    return () => {
      cancelled = true;
    };
    // `key` stands for the network's passphrase, RPC and registry.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [account, key]);

  const refresh = useCallback(async () => {
    if (!cron || inFlight.current === cron) return;
    inFlight.current = cron;
    const stale = () => current.current !== cron;
    try {
      const [nextConfig, nextJobs, nextVersion, nextKeeper, nextStats] = await Promise.all([
        cron.config(),
        cron.allJobs(),
        cron.version(),
        account ? cron.getKeeper(account) : Promise.resolve(undefined),
        account ? cron.keeperStats(account).catch(() => undefined) : Promise.resolve(undefined),
      ]);
      // Upgrade announcements and job handovers arrived in v5.
      if (nextVersion >= 5) {
        const owned = account ? nextJobs.filter((j) => j.owner === account) : [];
        const [upgrade, delay, outgoing, incoming] = await Promise.all([
          cron.pendingUpgrade().catch(() => undefined),
          cron.upgradeDelay().catch(() => undefined),
          Promise.all(owned.map(async (j) => [j.id, await cron.pendingJobOwner(j.id).catch(() => undefined)] as const)),
          account ? cron.handoversTo(account).catch(() => [] as bigint[]) : Promise.resolve([] as bigint[]),
        ]);
        if (stale()) return;
        const next = new Map<bigint, string>();
        for (const [id, to] of outgoing) if (to) next.set(id, to);
        for (const id of incoming) next.set(id, account!);
        setPendingUpgrade(upgrade ?? undefined);
        setUpgradeDelay(delay);
        setHandovers(next);
      }
      if (stale()) return;
      setConfig(nextConfig);
      setJobs(nextJobs);
      setVersion(nextVersion);
      setKeeper(account ? (nextKeeper ?? null) : undefined);
      setKeeperStats(nextStats ?? undefined);
      setError(undefined);
      setUpdatedAt(Date.now());
    } catch (err) {
      if (!stale()) setError(describe(err));
    } finally {
      if (inFlight.current === cron) inFlight.current = undefined;
      if (!stale()) setLoading(false);
    }
  }, [cron, account]);

  useEffect(() => {
    if (!cron) return;
    void refresh();
    return pollWhileVisible(() => void refresh(), REFRESH_MS);
  }, [cron, refresh]);

  return (
    <RegistryContext.Provider
      value={{ cron, config, version, jobs, keeper, keeperStats, pendingUpgrade, upgradeDelay, handovers, loading, error, updatedAt, refresh }}
    >
      {children}
    </RegistryContext.Provider>
  );
}

/**
 * Calls `tick` every `ms` while the page is visible (#234). Ticks are skipped
 * while the tab is hidden, and one runs as soon as it's visible again, so a
 * background tab spends no RPC calls. Returns a cleanup function.
 */
export function pollWhileVisible(tick: () => void, ms: number, doc: Document | undefined = globalThis.document): () => void {
  const hidden = () => doc?.visibilityState === "hidden";
  const timer = setInterval(() => {
    if (!hidden()) tick();
  }, ms);
  // One refresh on return, so the page isn't stale until the next tick.
  const onVisibility = () => {
    if (!hidden()) tick();
  };
  doc?.addEventListener("visibilitychange", onVisibility);
  return () => {
    clearInterval(timer);
    doc?.removeEventListener("visibilitychange", onVisibility);
  };
}

export function useRegistry(): RegistryState {
  const ctx = useContext(RegistryContext);
  if (!ctx) throw new Error("useRegistry outside RegistryProvider");
  return ctx;
}

/** Unix seconds, ticking once a second, for countdowns. */
export function useNow(): bigint {
  const [now, setNow] = useState(() => BigInt(Math.floor(Date.now() / 1000)));
  useEffect(() => {
    const timer = setInterval(() => setNow(BigInt(Math.floor(Date.now() / 1000))), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export function describe(err: unknown): string {
  if (err instanceof Error) return err.message.split("\n")[0];
  return String(err);
}
