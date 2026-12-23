import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import { TESTNET, type Limits } from "@sorocron/sdk";
import { NewJob } from "./NewJob";
import { MAX_JOBS_PER_BATCH, findFailingJobs, maxJobsPerBatch, totalDeposit, type DraftJob } from "./JobBatch";

const state = vi.hoisted(() => ({
  registry: {} as Record<string, unknown>,
  wallet: {} as Record<string, unknown>,
}));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  return {
    NETWORK: TESTNET,
    useRegistry: () => state.registry,
    useNow: () => 1_800_000_000n,
    describe: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  };
});
vi.mock("../state/wallet", () => ({ useWallet: () => state.wallet }));

const TARGET = TESTNET.contracts.registry;
let createJob: ReturnType<typeof vi.fn>;
let createJobs: ReturnType<typeof vi.fn>;
let prepareCreateJob: ReturnType<typeof vi.fn>;

beforeEach(() => {
  createJob = vi.fn(async () => ({ hash: "abc", result: 42n }));
  createJobs = vi.fn(async (jobs: unknown[]) => ({ hash: "def", result: jobs.map((_, i) => BigInt(100 + i)) }));
  prepareCreateJob = vi.fn(async () => ({ result: 1n }));
  state.registry = { cron: { createJob, createJobs, prepareCreateJob }, config: undefined, refresh: vi.fn() };
  state.wallet = { account: "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53", promptConnect: vi.fn() };
});
afterEach(cleanup);

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const next = () => fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));

/** Fill the wizard for a call to `fn` with `runs` prepaid runs at 0.5 XLM, ending on the review step. */
function fillJob(fn: string, runs: string) {
  type("Contract", TARGET);
  type("Function", fn);
  next();
  type("Run every", "2");
  next();
  type("Fee per run", "0.5");
  type("Runs to prepay", runs);
  next();
  screen.getByText("Step 4 of 4");
}

const batch = () => screen.getByRole("region", { name: "Jobs to schedule together" });

describe("Scheduling several jobs at once (#236)", () => {
  it("collects jobs in a draft list with the total deposit and submits them with createJobs", async () => {
    render(<NewJob />);
    expect(screen.queryByRole("region", { name: "Jobs to schedule together" })).toBeNull();

    fillJob("increment", "10");
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));
    screen.getByText("Step 1 of 4");
    // The form keeps its values, so the next job can start from this one.
    expect((screen.getByLabelText("Function") as HTMLInputElement).value).toBe("increment");

    type("Function", "harvest");
    next();
    next();
    type("Runs to prepay", "4");
    next();
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));

    expect(within(batch()).getByText("2 jobs to schedule together")).toBeTruthy();
    expect(within(batch()).getByText("7 XLM")).toBeTruthy(); // 5 + 2

    fireEvent.click(within(batch()).getByRole("button", { name: "Schedule 2 jobs" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Deposit 7 XLM" }));
    });

    expect(createJob).not.toHaveBeenCalled();
    expect(createJobs).toHaveBeenCalledTimes(1);
    const [jobs, deposits] = createJobs.mock.calls[0];
    expect(jobs.map((j: { function: string }) => j.function)).toEqual(["increment", "harvest"]);
    expect(deposits).toEqual([50_000_000n, 20_000_000n]);
    expect(await screen.findByText("Job #100")).toBeTruthy();
    expect(screen.getByText("Job #101")).toBeTruthy();
  });

  it("removes a job from the list", () => {
    render(<NewJob />);
    fillJob("increment", "10");
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));
    next();
    next();
    next();
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));
    fireEvent.click(within(batch()).getByRole("button", { name: "Remove job 1" }));
    expect(within(batch()).getByText("1 job to schedule together")).toBeTruthy();
  });

  it("shows which job the registry rejects when the batch fails", async () => {
    createJobs.mockRejectedValueOnce(new Error("InvalidFee (#7)"));
    prepareCreateJob.mockImplementation(async (params: { function: string }) => {
      if (params.function === "harvest") throw new Error("Job 2: fee below the registry minimum");
      return { result: 1n };
    });
    render(<NewJob />);
    fillJob("increment", "10");
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));
    type("Function", "harvest");
    next();
    next();
    next();
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));

    fireEvent.click(within(batch()).getByRole("button", { name: "Schedule 2 jobs" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Deposit 10 XLM" }));
    });

    expect(prepareCreateJob).toHaveBeenCalledTimes(2);
    const alerts = within(batch()).getAllByRole("alert");
    expect(alerts.map((a) => a.textContent)).toContain("Job 2: fee below the registry minimum");
    expect(await screen.findByText(/1 job was rejected/)).toBeTruthy();
    // Nothing was created, so the list is kept for a retry.
    expect(within(batch()).getByText("2 jobs to schedule together")).toBeTruthy();
  });

  it("caps the batch at the registry's max_batch (#386)", () => {
    state.registry = { ...state.registry, limits: { max_batch: 2, max_job_keepers: 10 } };
    render(<NewJob />);
    fillJob("increment", "10");
    const add = () => screen.getByRole("button", { name: "Add to batch" }) as HTMLButtonElement;
    fireEvent.click(add());
    expect(within(batch()).getByText("(up to 2)")).toBeTruthy();
    for (let i = 0; i < 3; i++) next();
    expect(add().disabled).toBe(false);
    fireEvent.click(add());
    for (let i = 0; i < 3; i++) next();

    expect(add().disabled).toBe(true);
    expect(add().title).toBe("A batch holds at most 2 jobs");
    expect((within(batch()).getByRole("button", { name: "Schedule 2 jobs" }) as HTMLButtonElement).disabled).toBe(false);
  });

  it("won't submit a list longer than the cap of a registry switched to (#386)", () => {
    const { rerender } = render(<NewJob />);
    fillJob("increment", "10");
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));
    expect(within(batch()).getByText("(up to 20)")).toBeTruthy(); // no limits(): the constant
    for (let i = 0; i < 3; i++) next();
    fireEvent.click(screen.getByRole("button", { name: "Add to batch" }));

    state.registry = { ...state.registry, limits: { max_batch: 1, max_job_keepers: 10 } };
    rerender(<NewJob />);
    const submit = () => within(batch()).getByRole("button", { name: /^Schedule/ }) as HTMLButtonElement;
    expect(submit().disabled).toBe(true);
    expect(within(batch()).getByRole("alert").textContent).toBe("This registry takes at most 1 job in a batch. Remove 1 to continue.");
    fireEvent.click(within(batch()).getByRole("button", { name: "Remove job 1" }));
    expect(submit().disabled).toBe(false);
  });
});

describe("batch helpers", () => {
  const draft = (id: number, deposit: bigint): DraftJob => ({
    id,
    deposit,
    summary: "",
    params: { function: `f${id}` } as unknown as DraftJob["params"],
  });

  it("caps a batch at the registry's MAX_BATCH", () => {
    expect(MAX_JOBS_PER_BATCH).toBe(20);
  });

  it("maxJobsPerBatch follows limits(), up to what the SDK sends (#386)", () => {
    const limits = (max_batch: number) => ({ max_batch }) as Limits;
    expect(maxJobsPerBatch(undefined)).toBe(20);
    expect(maxJobsPerBatch(limits(5))).toBe(5);
    expect(maxJobsPerBatch(limits(50))).toBe(20);
  });

  it("totals deposits", () => {
    expect(totalDeposit([draft(1, 5n), draft(2, 7n)])).toBe(12n);
    expect(totalDeposit([])).toBe(0n);
  });

  it("findFailingJobs maps each rejected job to its error and skips clients without simulation", async () => {
    const client = {
      createJobs: vi.fn(),
      prepareCreateJob: vi.fn(async (p: { function: string }) => {
        if (p.function === "f2") throw new Error("bad");
      }),
    };
    const failures = await findFailingJobs(client, [draft(1, 1n), draft(2, 1n)]);
    expect([...failures]).toEqual([[2, "bad"]]);
    expect((await findFailingJobs({ createJobs: vi.fn() }, [draft(1, 1n)])).size).toBe(0);
  });
});
