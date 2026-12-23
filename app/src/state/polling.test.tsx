import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render, screen } from "@testing-library/react";
import { OWNER, job } from "../test/fixtures";
import { useAllJobs, useJob } from "./jobs";
import { HANDOVER_EVERY, RegistryProvider, useRegistry } from "./registry";

const OTHER = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";

// Three of OWNER's jobs among five, plus one OTHER is handing to OWNER.
const ALL = [job(1), job(2, { owner: OTHER }), job(3), job(4, { owner: OTHER }), job(5)];

/** A client that counts the reads each refresh makes (#335). */
function countingClient() {
  const calls: Record<string, number> = {};
  const count = (name: string) => (calls[name] = (calls[name] ?? 0) + 1);
  const client = {
    config: vi.fn(async () => (count("config"), { min_stake: 0n })),
    version: vi.fn(async () => (count("version"), 6)),
    limits: vi.fn(async () => (count("limits"), { max_batch: 5, max_job_keepers: 3 })),
    // `allJobs` is the SDK's paged `get_jobs` reader.
    allJobs: vi.fn(async () => (count("get_jobs"), ALL)),
    jobsByOwner: vi.fn(async (owner: string) => (count("jobs_by_owner"), ALL.filter((j) => j.owner === owner).map((j) => j.id))),
    getJob: vi.fn(async (id: bigint) => (count("get_job"), ALL.find((j) => j.id === id))),
    getKeeper: vi.fn(async () => (count("get_keeper"), null)),
    keeperStats: vi.fn(async () => (count("keeper_stats"), undefined)),
    pendingUpgrade: vi.fn(async () => undefined),
    upgradeDelay: vi.fn(async () => 0n),
    pendingJobOwner: vi.fn(async (id: bigint) => (count("pending_job_owner"), id === 3n ? OTHER : undefined)),
    handoversTo: vi.fn(async () => (count("handovers_to"), [4n])),
  };
  return { client, calls };
}

const mock = vi.hoisted(() => ({ client: undefined as unknown }));

vi.mock("@sorocron/sdk", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@sorocron/sdk")>();
  return { ...actual, SoroCron: { connect: async () => mock.client } };
});
vi.mock("./wallet-kit", () => ({ checkWalletNetwork: vi.fn(), signTx: vi.fn() }));
vi.mock("./network", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  return { useNetwork: () => ({ network: TESTNET }), networkKey: () => "testnet" };
});

const ids = (jobs: { id: bigint }[]) => jobs.map((j) => j.id.toString()).join(",");

function MyJobsProbe() {
  const { myJobs, incomingJobs, handovers, loading } = useRegistry();
  if (loading) return <p>loading</p>;
  return (
    <p data-testid="mine">
      mine={ids(myJobs)} incoming={ids(incomingJobs)} handovers={[...handovers].map(([id, to]) => `${id}>${to.slice(0, 4)}`).join(",")}
    </p>
  );
}

function LimitsProbe() {
  const { limits, loading, error } = useRegistry();
  return <p data-testid="limits">{loading ? "loading" : (error ?? (limits ? `${limits.max_batch},${limits.max_job_keepers}` : "none"))}</p>;
}

function AllJobsProbe() {
  const { jobs, loading } = useAllJobs();
  return <p data-testid="all">{loading ? "loading" : `all=${ids(jobs)}`}</p>;
}

function JobProbe({ id }: { id: bigint }) {
  const { job, loading } = useJob(id);
  return <p data-testid="job">{loading ? "loading" : job ? `job=${job.id} ${job.function}` : "missing"}</p>;
}

const flush = () => act(async () => {
  await vi.advanceTimersByTimeAsync(0);
});
const poll = () => act(async () => {
  await vi.advanceTimersByTimeAsync(15_000);
});

let calls: Record<string, number>;
let client: ReturnType<typeof countingClient>["client"];

beforeEach(() => {
  vi.useFakeTimers();
  ({ client, calls } = countingClient());
  mock.client = client;
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
});

describe("registry polling (#335)", () => {
  it("loads only the account's jobs, by owner and id, on pages other than Jobs", async () => {
    render(
      <RegistryProvider account={OWNER}>
        <MyJobsProbe />
      </RegistryProvider>,
    );
    await flush();
    // Same data My jobs showed before: OWNER's jobs, plus the one offered to OWNER.
    expect(screen.getByTestId("mine").textContent).toBe(`mine=1,3,5 incoming=4 handovers=3>${OTHER.slice(0, 4)},4>${OWNER.slice(0, 4)}`);
    expect(calls.get_jobs).toBeUndefined();
    expect(calls.jobs_by_owner).toBe(1);
    // Three owned jobs and one incoming, one `get_job` each.
    expect(calls.get_job).toBe(4);

    for (let i = 0; i < 6; i++) await poll();
    expect(calls.get_jobs).toBeUndefined();
    expect(calls.jobs_by_owner).toBe(7);
  });

  it("looks up handovers every few polls, not on every poll", async () => {
    render(
      <RegistryProvider account={OWNER}>
        <MyJobsProbe />
      </RegistryProvider>,
    );
    await flush();
    expect(calls.pending_job_owner).toBe(3);
    expect(calls.handovers_to).toBe(1);

    for (let i = 1; i < HANDOVER_EVERY; i++) await poll();
    expect(calls.pending_job_owner).toBe(3);
    expect(calls.handovers_to).toBe(1);

    await poll();
    expect(calls.pending_job_owner).toBe(6);
    expect(calls.handovers_to).toBe(2);
    // The handover state survives the polls in between.
    expect(screen.getByTestId("mine").textContent).toContain(`handovers=3>${OTHER.slice(0, 4)},4>${OWNER.slice(0, 4)}`);
  });

  it("an explicit refresh, e.g. after a transaction, still looks up handovers", async () => {
    let refresh: (() => Promise<void>) | undefined;
    function Grab() {
      refresh = useRegistry().refresh;
      return null;
    }
    render(
      <RegistryProvider account={OWNER}>
        <Grab />
      </RegistryProvider>,
    );
    await flush();
    expect(calls.handovers_to).toBe(1);
    await act(async () => {
      await refresh!();
    });
    expect(calls.handovers_to).toBe(2);
  });

  it("loads the full list only while a page that needs it is mounted", async () => {
    const { rerender } = render(
      <RegistryProvider account={OWNER}>
        <AllJobsProbe />
      </RegistryProvider>,
    );
    await flush();
    expect(screen.getByTestId("all").textContent).toBe("all=1,2,3,4,5");
    const fullLoads = calls.get_jobs;
    expect(fullLoads).toBeGreaterThanOrEqual(1);
    // With the full list at hand, owned jobs come from it, not from extra reads.
    expect(calls.get_job ?? 0).toBe(0);

    await poll();
    expect(calls.get_jobs).toBe(fullLoads + 1);

    // Leave the page: polls go back to the account's jobs only.
    rerender(
      <RegistryProvider account={OWNER}>
        <MyJobsProbe />
      </RegistryProvider>,
    );
    await flush();
    const after = calls.get_jobs;
    await poll();
    await poll();
    expect(calls.get_jobs).toBe(after);
    expect(screen.getByTestId("mine").textContent).toContain("mine=1,3,5");
  });

  it("a job page reads its job with get_job, not the full list", async () => {
    render(
      <RegistryProvider account={undefined}>
        <JobProbe id={2n} />
      </RegistryProvider>,
    );
    await flush();
    expect(screen.getByTestId("job").textContent).toBe("job=2 job2");
    expect(calls.get_jobs).toBeUndefined();
    expect(client.getJob).toHaveBeenCalledWith(2n);
  });

  it("a job page says so when the job doesn't exist", async () => {
    render(
      <RegistryProvider account={undefined}>
        <JobProbe id={99n} />
      </RegistryProvider>,
    );
    await flush();
    expect(screen.getByTestId("job").textContent).toBe("missing");
  });
});

describe("registry limits() (#386)", () => {
  const provider = (account?: string) => (
    <RegistryProvider account={account}>
      <LimitsProbe />
    </RegistryProvider>
  );

  it("reads the caps once per registry, not on every poll or account change", async () => {
    const { rerender } = render(provider(OWNER));
    await flush();
    expect(screen.getByTestId("limits").textContent).toBe("5,3");
    await poll();
    await poll();
    rerender(provider(OTHER));
    await flush();
    expect(client.config.mock.calls.length).toBeGreaterThanOrEqual(3);
    expect(calls.limits).toBe(1);
    expect(screen.getByTestId("limits").textContent).toBe("5,3");
  });

  it("loads without caps when the registry has no limits(), and retries a failed read", async () => {
    client.limits.mockRejectedValueOnce(new Error('Registry has no "limits" function (older version?)'));
    render(provider(OWNER));
    await flush();
    expect(screen.getByTestId("limits").textContent).toBe("none");
    await poll();
    expect(screen.getByTestId("limits").textContent).toBe("5,3");
  });
});
