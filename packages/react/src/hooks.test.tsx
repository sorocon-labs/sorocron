import { describe, expect, it, vi } from "vitest";
import { act, render, renderHook, screen, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { schedule, type Execution, type Job, type JobParams, type Keeper, type KeeperStats } from "@sorocron/sdk";
import {
  SoroCronProvider,
  useCancelJob,
  useCreateJob,
  useFundJob,
  useJob,
  useJobExecutions,
  useJobsByOwner,
  useKeeperStatus,
  useLeaderboard,
  LEADERBOARD_RUNS,
  useNextRun,
  useSetJobActive,
  type SoroCronClient,
} from "./index.js";

const now = () => BigInt(Math.floor(Date.now() / 1000));

function job(id: bigint, overrides: Partial<Job> = {}): Job {
  return {
    id,
    owner: "GOWNER",
    target: "CTARGET",
    function: "bump",
    args: [],
    interval: 3_600n,
    schedule: schedule.interval(),
    next_run: now() + 600n,
    fee_per_run: 10n,
    max_fee_per_run: 0n,
    balance: 100n,
    max_runs: 0,
    runs: 0,
    end_at: 0n,
    active: true,
    failures: 0,
    ...overrides,
  };
}

/** A fake registry whose jobs the test can change between polls. */
function fakeClient() {
  const jobs = new Map<bigint, Job>([
    [1n, job(1n)],
    [2n, job(2n, { owner: "GOTHER" })],
    [3n, job(3n)],
  ]);
  const keepers = new Map<string, { info: Keeper; stats: KeeperStats }>();
  const executions: Execution[] = [];
  let executionsTruncated = false;
  let calls = 0;
  let executionsError: Error | undefined;
  const client: SoroCronClient = {
    getJob: async (id) => {
      calls++;
      return jobs.get(id);
    },
    allJobs: async () => [...jobs.values()],
    jobsByOwner: async (owner) => [...jobs.values()].filter((j) => j.owner === owner).map((j) => j.id),
    getKeeper: async (k) => keepers.get(k)?.info,
    keeperStats: async (k) => keepers.get(k)?.stats,
    recentExecutions: async (options) => {
      if (executionsError) throw executionsError;
      // Like the SDK: the newest `limit` runs, flagged when older ones are dropped.
      const limit = options?.limit ?? executions.length;
      const kept = executions.slice(Math.max(0, executions.length - limit));
      return Object.assign(kept, { truncated: executionsTruncated || kept.length < executions.length });
    },
    config: async () => {
      throw new Error("unused");
    },
    isDue: async () => false,
  };
  return {
    client,
    jobs,
    keepers,
    executions,
    setExecutionsError: (error?: Error) => (executionsError = error),
    setExecutionsTruncated: (truncated: boolean) => (executionsTruncated = truncated),
    calls: () => calls,
  };
}

const wrapper =
  (client: SoroCronClient, refreshMs = 50) =>
  ({ children }: { children: ReactNode }) => (
    <SoroCronProvider client={client} refreshMs={refreshMs}>
      {children}
    </SoroCronProvider>
  );

describe("useJob", () => {
  it("loads a job and keeps it fresh", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useJob(1n), { wrapper: wrapper(f.client) });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.data?.runs).toBe(0));

    f.jobs.set(1n, job(1n, { runs: 5 }));
    await waitFor(() => expect(result.current.data?.runs).toBe(5));
    expect(result.current.loading).toBe(false);
  });

  it("returns null for a missing job and does nothing without an id", async () => {
    const f = fakeClient();
    const missing = renderHook(() => useJob(99n), { wrapper: wrapper(f.client) });
    await waitFor(() => expect(missing.result.current.data).toBeNull());

    missing.unmount();

    const quiet = fakeClient();
    const idle = renderHook(() => useJob(undefined), { wrapper: wrapper(quiet.client) });
    await new Promise((r) => setTimeout(r, 120));
    expect(idle.result.current.data).toBeUndefined();
    expect(quiet.calls()).toBe(0);
  });

  it("refresh() reloads immediately", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useJob(1n, 60_000), { wrapper: wrapper(f.client) });
    await waitFor(() => expect(result.current.data?.balance).toBe(100n));
    f.jobs.set(1n, job(1n, { balance: 7n }));
    act(() => result.current.refresh());
    await waitFor(() => expect(result.current.data?.balance).toBe(7n));
  });
});

describe("useJobsByOwner", () => {
  it("returns only the owner's jobs", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useJobsByOwner("GOWNER"), { wrapper: wrapper(f.client) });
    await waitFor(() => expect(result.current.data?.map((j) => j.id)).toEqual([1n, 3n]));
  });
});

describe("useKeeperStatus", () => {
  it("reports stake, eligibility and unbonding", async () => {
    const f = fakeClient();
    f.keepers.set("GK", {
      info: { stake: 500n, unbonding_at: 1_234n, executions: 3, total_lateness: 9n, missed: 1, slashed: 50n },
      stats: { stake: 500n, executions: 3, average_lateness: 3n, missed: 1, slashed: 50n, eligible: false },
    });
    const { result } = renderHook(() => useKeeperStatus("GK"), { wrapper: wrapper(f.client) });
    await waitFor(() => expect(result.current.data?.withdrawableAt).toBe(1_234n));
    expect(result.current.data).toMatchObject({ eligible: false, stats: { missed: 1 } });

    const none = renderHook(() => useKeeperStatus("GNOBODY"), { wrapper: wrapper(f.client) });
    await waitFor(() => expect(none.result.current.data).toEqual({ keeper: null, stats: null, eligible: false, withdrawableAt: undefined }));
  });
});

describe("useLeaderboard", () => {
  it("loads leaderboard rows", async () => {
    const f = fakeClient();
    f.executions.push({
      jobId: 1n,
      keeper: "GKEEPER",
      success: true,
      fee: 100n,
      protocolFee: 10n,
      run: 1,
      nextRun: 0n,
      lateness: 12n,
      failures: 0,
      ledger: 1,
      closedAt: "",
      txHash: "",
    });
    const { result } = renderHook(() => useLeaderboard(), { wrapper: wrapper(f.client) });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.rows).toEqual([
      { keeper: "GKEEPER", runs: 1, failedRuns: 0, earned: 90n, averageLateness: 12n },
    ]));
    expect(result.current.loading).toBe(false);
    expect(result.current.error).toBeUndefined();
    expect(result.current.truncated).toBe(false);
  });

  it("ranks by the newest runs and says so when the cap is hit (#330)", async () => {
    const f = fakeClient();
    const run = (keeper: string, ledger: number): Execution => ({
      jobId: 1n, keeper, success: true, fee: 100n, protocolFee: 0n, run: ledger, nextRun: 0n,
      lateness: 0n, failures: 0, ledger, closedAt: "", txHash: "",
    });
    // An old keeper with many runs, then the cap's worth of runs by a newer one.
    for (let i = 0; i < 5; i++) f.executions.push(run("GOLD", i));
    for (let i = 0; i < LEADERBOARD_RUNS; i++) f.executions.push(run("GNEW", 100 + i));
    const asked = vi.spyOn(f.client, "recentExecutions");
    const { result } = renderHook(() => useLeaderboard(), { wrapper: wrapper(f.client) });
    await waitFor(() => expect(result.current.rows).toBeDefined());
    expect(asked).toHaveBeenCalledWith({ startLedger: 1, limit: LEADERBOARD_RUNS });
    expect(result.current.rows!.map((r) => [r.keeper, r.runs])).toEqual([["GNEW", LEADERBOARD_RUNS]]);
    expect(result.current.truncated).toBe(true);
  });

  it("exposes recent-execution errors", async () => {
    const f = fakeClient();
    f.setExecutionsError(new Error("RPC unavailable"));
    const { result } = renderHook(() => useLeaderboard(), { wrapper: wrapper(f.client) });
    expect(result.current.loading).toBe(true);
    await waitFor(() => expect(result.current.error?.message).toBe("RPC unavailable"));
    expect(result.current.rows).toBeUndefined();
    expect(result.current.loading).toBe(false);
  });
});

function execution(jobId: bigint, run: number): Execution {
  return {
    jobId,
    keeper: "GKEEPER",
    success: true,
    fee: 100n,
    protocolFee: 10n,
    run,
    nextRun: 0n,
    lateness: 0n,
    failures: 0,
    ledger: run,
    closedAt: "",
    txHash: `tx${jobId}-${run}`,
  };
}

describe("useJobExecutions", () => {
  it("loads one job's runs", async () => {
    const f = fakeClient();
    const runs = [execution(1n, 2), execution(1n, 1)];
    const jobExecutions = vi.fn(async (id: bigint) => (id === 1n ? runs : []));
    const client: SoroCronClient = { ...f.client, jobExecutions };
    const { result } = renderHook(() => useJobExecutions(1n, { limit: 5 }), { wrapper: wrapper(client) });
    await waitFor(() => expect(result.current.data).toEqual(runs));
    expect(jobExecutions).toHaveBeenCalledWith(1n, { startLedger: undefined, limit: 5, pageSize: undefined });
  });

  it("does nothing without an id and explains a client without jobExecutions", async () => {
    const f = fakeClient();
    const idle = renderHook(() => useJobExecutions(undefined), { wrapper: wrapper(f.client) });
    await new Promise((r) => setTimeout(r, 60));
    expect(idle.result.current).toMatchObject({ data: undefined, error: undefined });

    const missing = renderHook(() => useJobExecutions(1n), { wrapper: wrapper(f.client) });
    await waitFor(() => expect(missing.result.current.error?.message).toMatch(/no jobExecutions/));
  });
});

describe("transaction hooks", () => {
  it("funds a job and reloads polled hooks right away", async () => {
    const f = fakeClient();
    let release!: () => void;
    const fundJob = vi.fn(async (id: bigint, amount: bigint) => {
      await new Promise<void>((resolve) => (release = resolve));
      const current = f.jobs.get(id)!;
      const balance = current.balance + amount;
      f.jobs.set(id, { ...current, balance });
      return { hash: "hash-fund", result: balance };
    });
    const client: SoroCronClient = { ...f.client, fundJob };
    // useJob polls once a minute here, so only the transaction can reload it in time.
    const { result } = renderHook(() => ({ job: useJob(1n, 60_000), fund: useFundJob() }), {
      wrapper: wrapper(client),
    });
    await waitFor(() => expect(result.current.job.data?.balance).toBe(100n));

    let sent!: Promise<unknown>;
    act(() => {
      sent = result.current.fund.run(1n, 25n);
    });
    await waitFor(() => expect(result.current.fund.pending).toBe(true));
    await waitFor(() => expect(fundJob).toHaveBeenCalledWith(1n, 25n));
    await act(async () => {
      release();
      expect(await sent).toEqual({ hash: "hash-fund", result: 125n });
    });
    expect(result.current.fund).toMatchObject({ pending: false, error: undefined, hash: "hash-fund", result: 125n });
    await waitFor(() => expect(result.current.job.data?.balance).toBe(125n));
  });

  it("creates, pauses and cancels jobs", async () => {
    const f = fakeClient();
    const client: SoroCronClient = {
      ...f.client,
      createJob: async (_params, deposit) => {
        f.jobs.set(4n, job(4n, { balance: deposit }));
        return { hash: "hash-create", result: 4n };
      },
      setJobActive: async (id, active) => {
        f.jobs.set(id, { ...f.jobs.get(id)!, active });
        return { hash: "hash-pause", result: undefined };
      },
      cancelJob: async (id) => {
        const refund = f.jobs.get(id)!.balance;
        f.jobs.delete(id);
        return { hash: "hash-cancel", result: refund };
      },
    };
    const { result } = renderHook(
      () => ({
        jobs: useJobsByOwner("GOWNER", 60_000),
        create: useCreateJob(),
        pause: useSetJobActive(),
        cancel: useCancelJob(),
      }),
      { wrapper: wrapper(client) },
    );
    const ids = () => result.current.jobs.data?.map((j) => j.id);
    await waitFor(() => expect(ids()).toEqual([1n, 3n]));

    await act(async () => {
      await result.current.create.run({} as JobParams, 50n);
    });
    expect(result.current.create).toMatchObject({ hash: "hash-create", result: 4n, error: undefined });
    await waitFor(() => expect(ids()).toEqual([1n, 3n, 4n]));

    await act(async () => {
      await result.current.pause.run(4n, false);
    });
    expect(result.current.pause.hash).toBe("hash-pause");
    await waitFor(() => expect(result.current.jobs.data?.find((j) => j.id === 4n)?.active).toBe(false));

    await act(async () => {
      await result.current.cancel.run(4n);
    });
    expect(result.current.cancel.result).toBe(50n);
    await waitFor(() => expect(ids()).toEqual([1n, 3n]));
  });

  it("reports a failure without throwing and clears it on the next call", async () => {
    const f = fakeClient();
    let fail = false;
    const client: SoroCronClient = {
      ...f.client,
      fundJob: async (_id, amount) => {
        if (fail) throw new Error("InsufficientJobBalance (#8)");
        return { hash: `hash-${amount}`, result: amount };
      },
    };
    const { result } = renderHook(() => useFundJob(), { wrapper: wrapper(client) });
    await act(async () => {
      await result.current.run(1n, 5n);
    });

    fail = true;
    let sent: unknown = "unset";
    await act(async () => {
      sent = await result.current.run(1n, 6n);
    });
    expect(sent).toBeUndefined();
    expect(result.current.error?.message).toBe("InsufficientJobBalance (#8)");
    // `hash` and `result` still describe the last transaction that went through.
    expect(result.current).toMatchObject({ pending: false, hash: "hash-5", result: 5n });

    fail = false;
    await act(async () => {
      await result.current.run(1n, 7n);
    });
    expect(result.current).toMatchObject({ error: undefined, hash: "hash-7", result: 7n });
  });

  it("explains a client that can't send transactions", async () => {
    const f = fakeClient();
    const { result } = renderHook(() => useCancelJob(), { wrapper: wrapper(f.client) });
    await act(async () => {
      expect(await result.current.run(1n)).toBeUndefined();
    });
    expect(result.current.error?.message).toMatch(/no cancelJob/);
    expect(result.current.pending).toBe(false);
  });
});

describe("useNextRun", () => {
  it("counts down and describes the schedule", () => {
    const soon = job(1n, { next_run: now() + 90n, schedule: schedule.daily(12, 0), interval: 86_400n });
    const { result } = renderHook(() => useNextRun(soon));
    expect(result.current?.status).toBe("scheduled");
    expect(result.current?.label).toMatch(/^in 1m (29|30)s$/);
    expect(result.current?.schedule).toBe("daily at 12:00 UTC");

    const late = renderHook(() => useNextRun(job(2n, { next_run: now() - 120n })));
    expect(late.result.current?.label).toBe("due 2m ago");
  });
});

describe("two lines of React", () => {
  function NextRunBadge({ id }: { id: bigint }) {
    const { data: job } = useJob(id);
    return <span>{useNextRun(job)?.label ?? "loading"}</span>;
  }

  it("renders a live job status", async () => {
    const f = fakeClient();
    render(
      <SoroCronProvider client={f.client}>
        <NextRunBadge id={1n} />
      </SoroCronProvider>,
    );
    await waitFor(() => expect(screen.getByText(/^in \d+m/)).toBeTruthy());
  });

  it("explains a missing provider", () => {
    expect(() => renderHook(() => useJob(1n))).toThrow(/inside <SoroCronProvider>/);
  });
});
