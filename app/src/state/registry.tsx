import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { SoroCron, type Config, type Job, type Keeper, type KeeperStats, type Limits, type PendingUpgrade } from "@sorocron/sdk";
import { checkWalletNetwork, signTx } from "./wallet-kit";
import { networkKey, useNetwork } from "./network";

export const REPO_URL = "https://github.com/sorocon-labs/sorocron";
/** The documentation site, published with the app by .github/workflows/pages.yml. */
export const DOCS_URL = "https://sorocon-labs.github.io/sorocron/docs/";
const REFRESH_MS = 15_000;
/**
 * Handover lookups (one `pending_job_owner` per owned job plus an event scan)
 * run on every Nth poll rather than every poll (#335), and after any explicit
 * `refresh()`, e.g. once a transaction lands.
 */
export const HANDOVER_EVERY = 4;

export interface RegistryState {
  cron?: SoroCron;
  config?: Config;
  /** Protocol caps, read once per registry; `undefined` until loaded and on registries without `limits()` (before v6). */
  limits?: Limits;
  version?: number;
  /**
   * Every live job, loaded only while a page that shows registry-wide data
   * is open (#335); empty otherwise. Pages read it with `useAllJobs`, which
   * asks for it.
   */
  jobs: Job[];
  /** Whether `jobs` currently holds the full list. */
  allJobsLoaded: boolean;
  /** Ask for the full job list while mounted; returns the cleanup. */
  watchAllJobs: () => () => void;
  /** The connected account's jobs, from `jobs_by_owner` (#335). */
  myJobs: Job[];
  /** Jobs other owners are handing to the connected account. */
  incomingJobs: Job[];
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
  /** Reload now. Handover lookups run too unless `handovers: false`. */
  refresh: (options?: { handovers?: boolean }) => Promise<void>;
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
  const [limits, setLimits] = useState<Limits>();
  const [version, setVersion] = useState<number>();
  const [jobs, setJobs] = useState<Job[]>([]);
  const [allJobsLoaded, setAllJobsLoaded] = useState(false);
  const [myJobs, setMyJobs] = useState<Job[]>([]);
  const [incomingJobs, setIncomingJobs] = useState<Job[]>([]);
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
  // A refresh asked for while one was running; it runs once that finishes.
  const rerun = useRef<{ handovers: boolean } | undefined>(undefined);
  // The caps are constants in the contract, so one successful read is enough.
  const limitsLoaded = useRef(false);
  // How many mounted pages want the full job list.
  const allWatchers = useRef(0);

  // Another network is another registry: nothing loaded from the last one applies.
  useEffect(() => {
    current.current = undefined;
    setCron(undefined);
    setConfig(undefined);
    limitsLoaded.current = false;
    setLimits(undefined);
    setVersion(undefined);
    setJobs([]);
    setAllJobsLoaded(false);
    setMyJobs([]);
    setIncomingJobs([]);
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
    SoroCron.connect({
      network,
      publicKey: account,
      signTransaction: account
        ? async (xdr: string) => {
            const wrong = await checkWalletNetwork(network);
            if (wrong) throw new Error(wrong);
            return { signedTxXdr: await signTx(xdr, network) };
          }
        : undefined,
    })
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

  const refresh = useCallback(
    async ({ handovers: withHandovers = true }: { handovers?: boolean } = {}) => {
      if (!cron) return;
      if (inFlight.current === cron) {
        rerun.current = { handovers: withHandovers || (rerun.current?.handovers ?? false) };
        return;
      }
      inFlight.current = cron;
      const stale = () => current.current !== cron;
      const wantAll = allWatchers.current > 0;
      try {
        const [nextConfig, nextAll, nextVersion, nextKeeper, nextStats, ownedIds, nextLimits] = await Promise.all([
          cron.config(),
          // The full list only while a page shows registry-wide data (#335).
          wantAll ? cron.allJobs() : Promise.resolve(undefined),
          cron.version(),
          account ? cron.getKeeper(account) : Promise.resolve(undefined),
          account ? cron.keeperStats(account).catch(() => undefined) : Promise.resolve(undefined),
          account && !wantAll ? cron.jobsByOwner(account) : Promise.resolve(undefined),
          // Fails on registries before v6; the forms then use their own constants.
          limitsLoaded.current ? Promise.resolve(undefined) : cron.limits().catch(() => undefined),
        ]);
        // The account's own jobs: from the full list when it was loaded anyway,
        // otherwise one `get_job` per id the account owns.
        const owned = !account
          ? []
          : nextAll
            ? nextAll.filter((j) => j.owner === account)
            : await loadJobs(cron, ownedIds ?? []);
        // Upgrade announcements and job handovers arrived in v5.
        if (nextVersion >= 5) {
          const [upgrade, delay] = await Promise.all([cron.pendingUpgrade().catch(() => undefined), cron.upgradeDelay().catch(() => undefined)]);
          if (stale()) return;
          setPendingUpgrade(upgrade ?? undefined);
          setUpgradeDelay(delay);
          if (withHandovers) {
            const [outgoing, incoming] = await Promise.all([
              Promise.all(owned.map(async (j) => [j.id, await cron.pendingJobOwner(j.id).catch(() => undefined)] as const)),
              account ? cron.handoversTo(account).catch(() => [] as bigint[]) : Promise.resolve([] as bigint[]),
            ]);
            const offered = nextAll ? nextAll.filter((j) => incoming.includes(j.id)) : await loadJobs(cron, incoming);
            if (stale()) return;
            const next = new Map<bigint, string>();
            for (const [id, to] of outgoing) if (to) next.set(id, to);
            for (const id of incoming) next.set(id, account!);
            setHandovers(next);
            setIncomingJobs(offered);
          }
        }
        if (stale()) return;
        setConfig(nextConfig);
        if (nextLimits) {
          limitsLoaded.current = true;
          setLimits(nextLimits);
        }
        if (nextAll) {
          setJobs(nextAll);
          setAllJobsLoaded(true);
        }
        setMyJobs(owned);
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
        const again = rerun.current;
        rerun.current = undefined;
        if (again && !stale()) void refresh(again);
      }
    },
    // `refresh` calls itself for a queued rerun; the latest one is fine.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [cron, account],
  );

  const watchAllJobs = useCallback(() => {
    allWatchers.current += 1;
    // The first page to ask loads the list now rather than at the next poll.
    if (allWatchers.current === 1) void refresh({ handovers: false });
    return () => {
      allWatchers.current -= 1;
      // Deferred, so moving between two pages that both want the list
      // (unmount, then mount) doesn't drop it in between.
      setTimeout(() => {
        if (allWatchers.current > 0) return;
        setJobs([]);
        setAllJobsLoaded(false);
      }, 0);
    };
  }, [refresh]);

  useEffect(() => {
    if (!cron) return;
    void refresh();
    let tick = 0;
    return pollWhileVisible(() => {
      tick += 1;
      void refresh({ handovers: tick % HANDOVER_EVERY === 0 });
    }, REFRESH_MS);
  }, [cron, refresh]);

  return (
    <RegistryContext.Provider
      value={{
        cron,
        config,
        limits,
        version,
        jobs,
        allJobsLoaded,
        watchAllJobs,
        myJobs,
        incomingJobs,
        keeper,
        keeperStats,
        pendingUpgrade,
        upgradeDelay,
        handovers,
        loading,
        error,
        updatedAt,
        refresh,
      }}
    >
      {children}
    </RegistryContext.Provider>
  );
}

/** Jobs by id, in id order, skipping any that no longer exist. */
async function loadJobs(cron: SoroCron, ids: readonly bigint[]): Promise<Job[]> {
  const jobs = await Promise.all(ids.map((id) => cron.getJob(id)));
  return jobs.filter((job): job is Job => job !== undefined).sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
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
