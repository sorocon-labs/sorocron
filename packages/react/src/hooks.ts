import { useCallback, useEffect, useRef, useState } from "react";
import {
  describeSchedule,
  formatDuration,
  jobStatus,
  leaderboard,
  type Config,
  type Execution,
  type Job,
  type JobExecutionsOptions,
  type JobParams,
  type JobStatus,
  type Keeper,
  type KeeperStats,
  type LeaderboardRow,
  type Sent,
  type SoroCron,
} from "@sorocron/sdk";
import { useSoroCron, type SoroCronClient } from "./context.js";

export interface Polled<T> {
  /** Latest value; `undefined` until the first load. */
  data: T | undefined;
  error: Error | undefined;
  /** True until the first load finishes. */
  loading: boolean;
  /** Reload now (e.g. after sending a transaction). */
  refresh: () => void;
}

const toError = (err: unknown) => (err instanceof Error ? err : new Error(String(err)));

/**
 * Loads `fetch(client)` and reloads it every `refreshMs`, and right away
 * after a transaction hook succeeds. Skips while the client is connecting or
 * `fetch` is null. Keeps the last good value when a reload fails.
 */
export function usePolled<T>(
  fetch: ((client: SoroCronClient) => Promise<T>) | null,
  deps: readonly unknown[],
  refreshMs?: number,
): Polled<T> {
  const { client, error: connectError, refreshMs: defaultMs, revision } = useSoroCron();
  const [data, setData] = useState<T>();
  const [error, setError] = useState<Error>();
  const [loading, setLoading] = useState(true);
  const [tick, setTick] = useState(0);
  const fetchRef = useRef(fetch);
  fetchRef.current = fetch;

  useEffect(() => {
    if (!client || !fetchRef.current) return;
    let cancelled = false;
    const load = () =>
      fetchRef.current!(client)
        .then((value) => {
          if (cancelled) return;
          setData(value);
          setError(undefined);
        })
        .catch((err) => !cancelled && setError(toError(err)))
        .finally(() => !cancelled && setLoading(false));
    void load();
    const timer = setInterval(load, refreshMs ?? defaultMs);
    return () => {
      cancelled = true;
      clearInterval(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [client, refreshMs, defaultMs, tick, revision, fetch === null, ...deps]);

  const refresh = useCallback(() => setTick((t) => t + 1), []);
  return { data, error: error ?? connectError, loading: loading && !connectError, refresh };
}

/**
 * One job, kept fresh.
 *
 * ```tsx
 * const { data: job } = useJob(7n);
 * ```
 */
export function useJob(jobId: bigint | undefined, refreshMs?: number): Polled<Job | null> {
  return usePolled(
    jobId === undefined ? null : async (c) => (await c.getJob(jobId)) ?? null,
    [jobId?.toString()],
    refreshMs,
  );
}

/** Every live job in the registry. */
export function useJobs(refreshMs?: number): Polled<Job[]> {
  return usePolled((c) => c.allJobs(), [], refreshMs);
}

/** The jobs an account owns, oldest first. */
export function useJobsByOwner(owner: string | undefined, refreshMs?: number): Polled<Job[]> {
  return usePolled(
    owner === undefined
      ? null
      : async (c) => {
          const ids = await c.jobsByOwner(owner);
          const jobs = await Promise.all(ids.map((id) => c.getJob(id)));
          return jobs.filter((j): j is Job => j !== undefined);
        },
    [owner],
    refreshMs,
  );
}

export interface KeeperStatus {
  keeper: Keeper | null;
  stats: KeeperStats | null;
  /** Can execute jobs right now. */
  eligible: boolean;
  /** Unix seconds when an unbonding keeper's stake becomes withdrawable. */
  withdrawableAt?: bigint;
}

/** A keeper's stake, eligibility and reputation. `null` fields if not a keeper. */
export function useKeeperStatus(keeper: string | undefined, refreshMs?: number): Polled<KeeperStatus> {
  return usePolled(
    keeper === undefined
      ? null
      : async (c) => {
          const [info, stats] = await Promise.all([c.getKeeper(keeper), c.keeperStats(keeper).catch(() => undefined)]);
          return {
            keeper: info ?? null,
            stats: stats ?? null,
            eligible: Boolean(stats?.eligible),
            withdrawableAt: info?.unbonding_at ?? undefined,
          };
        },
    [keeper],
    refreshMs,
  );
}

/** The registry's configuration. */
export function useRegistryConfig(refreshMs?: number): Polled<Config> {
  return usePolled((c) => c.config(), [], refreshMs ?? 60_000);
}

/** How many of the newest runs `useLeaderboard` ranks keepers by. */
export const LEADERBOARD_RUNS = 10_000;

/**
 * Keeper runs and earnings from the execution events the RPC server still
 * holds. On a busy registry only the newest `LEADERBOARD_RUNS` count, and
 * `truncated` is true.
 */
export function useLeaderboard(options: { refreshMs?: number } = {}): {
  rows: LeaderboardRow[] | undefined;
  truncated: boolean | undefined;
  loading: boolean;
  error: Error | undefined;
  refresh: () => void;
} {
  const { data, loading, error, refresh } = usePolled(
    async (c) => {
      const runs = await c.recentExecutions({ startLedger: 1, limit: LEADERBOARD_RUNS });
      return { rows: leaderboard(runs), truncated: runs.truncated === true };
    },
    [],
    options.refreshMs ?? 60_000,
  );
  return { rows: data?.rows, truncated: data?.truncated, loading, error, refresh };
}

/**
 * One job's runs, newest first, from the RPC server's retained
 * `JobExecuted` events. Needs a client with `jobExecutions`, which
 * `SoroCron` has.
 *
 * ```tsx
 * const { data: runs } = useJobExecutions(7n, { limit: 20 });
 * ```
 */
export function useJobExecutions(
  jobId: bigint | undefined,
  options: JobExecutionsOptions & { refreshMs?: number } = {},
): Polled<Execution[]> {
  const { refreshMs, startLedger, limit, pageSize } = options;
  return usePolled(
    jobId === undefined
      ? null
      : async (c) => {
          if (!c.jobExecutions) throw new Error("This SoroCron client can't read a job's runs (no jobExecutions)");
          return c.jobExecutions(jobId, { startLedger, limit, pageSize });
        },
    [jobId?.toString(), startLedger, limit, pageSize],
    refreshMs ?? 60_000,
  );
}

/** A transaction hook's state; see `useCreateJob`. */
export interface Mutation<Args extends unknown[], T> {
  /**
   * Simulates, signs and sends the transaction. Resolves with its hash and
   * result, or `undefined` when it failed (see `error`), so it can be called
   * from an event handler without a `catch`.
   */
  run: (...args: Args) => Promise<Sent<T> | undefined>;
  /** True while a transaction is being simulated, signed or sent. */
  pending: boolean;
  /** Why the last call failed; cleared when the next call starts. */
  error: Error | undefined;
  /** Hash of the last successful transaction. */
  hash: string | undefined;
  /** What the last successful transaction returned, e.g. the new job's id. */
  result: T | undefined;
}

type Writes = "createJob" | "fundJob" | "setJobActive" | "cancelJob";

interface MutationState<T> {
  pending: boolean;
  error?: Error;
  hash?: string;
  result?: T;
}

/**
 * Sends `client[method](...args)` and tracks it. After a success every
 * polled hook reloads, so balances, statuses and job lists catch up without
 * waiting for their next poll. Only the latest call updates the state.
 */
function useMutation<M extends Writes>(
  method: M,
): Mutation<Parameters<SoroCron[M]>, Awaited<ReturnType<SoroCron[M]>>["result"]> {
  type Args = Parameters<SoroCron[M]>;
  type Result = Awaited<ReturnType<SoroCron[M]>>["result"];
  const { client, invalidate } = useSoroCron();
  const [state, setState] = useState<MutationState<Result>>({ pending: false });
  const latest = useRef(0);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const run = useCallback(
    async (...args: Args): Promise<Sent<Result> | undefined> => {
      const call = ++latest.current;
      const current = () => mounted.current && call === latest.current;
      setState((s) => ({ ...s, pending: true, error: undefined }));
      try {
        if (!client) throw new Error("SoroCron is still connecting");
        const send = client[method] as ((...a: Args) => Promise<Sent<Result>>) | undefined;
        if (typeof send !== "function") {
          throw new Error(`This SoroCron client can't send transactions (no ${method}); pass a wallet to SoroCronProvider`);
        }
        const sent = await send.apply(client, args);
        invalidate();
        if (current()) setState({ pending: false, hash: sent.hash, result: sent.result });
        return sent;
      } catch (err) {
        if (current()) setState((s) => ({ ...s, pending: false, error: toError(err) }));
        return undefined;
      }
    },
    [client, invalidate, method],
  );

  return { run, pending: state.pending, error: state.error, hash: state.hash, result: state.result };
}

/**
 * Creates a job; `result` is its id. The client's wallet becomes the owner
 * and pays the deposit.
 *
 * ```tsx
 * const create = useCreateJob();
 * <button disabled={create.pending} onClick={() => create.run(params, parseAmount("10"))}>Create</button>
 * {create.error && <p>{create.error.message}</p>}
 * ```
 */
export function useCreateJob(): Mutation<[params: JobParams, deposit: bigint], bigint> {
  return useMutation("createJob");
}

/** Adds to a job's balance; `result` is the new balance. */
export function useFundJob(): Mutation<[jobId: bigint, amount: bigint], bigint> {
  return useMutation("fundJob");
}

/** Pauses (`false`) or resumes (`true`) a job. */
export function useSetJobActive(): Mutation<[jobId: bigint, active: boolean], void> {
  return useMutation("setJobActive");
}

/** Cancels a job; `result` is the refunded balance. */
export function useCancelJob(): Mutation<[jobId: bigint], bigint> {
  return useMutation("cancelJob");
}

/** Unix seconds, updated every second. */
export function useNow(): bigint {
  const [now, setNow] = useState(() => BigInt(Math.floor(Date.now() / 1000)));
  useEffect(() => {
    const timer = setInterval(() => setNow(BigInt(Math.floor(Date.now() / 1000))), 1_000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

export interface NextRun {
  status: JobStatus;
  /** Seconds until the next run; negative when overdue; undefined if not running. */
  secondsUntil: bigint | undefined;
  /** "in 4m 10s", "due 2m ago" or a reason it isn't running. */
  label: string;
  /** "every 1h", "daily at 12:00 UTC", ... */
  schedule: string;
}

/** Live countdown to a job's next run. */
export function useNextRun(job: Job | null | undefined): NextRun | undefined {
  const now = useNow();
  if (!job) return undefined;
  const status = jobStatus(job, now);
  const running = status === "due" || status === "scheduled";
  const secondsUntil = running ? job.next_run - now : undefined;
  const label =
    secondsUntil === undefined
      ? status
      : secondsUntil > 0n
        ? `in ${formatDuration(secondsUntil)}`
        : `due ${formatDuration(-secondsUntil)} ago`;
  return { status, secondsUntil, label, schedule: describeSchedule(job) };
}
