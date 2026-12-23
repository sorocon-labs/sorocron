import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import type { Execution, Job } from "@sorocron/sdk";
import { BY_STATUS, NOW, OWNER, job } from "../test/fixtures";
import { JobDetail } from "./JobDetail";

const OTHER = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";
/** Header buttons only the job's owner may see. */
const OWNER_ACTIONS = ["Edit", "Withdraw", "Pause", "Transfer", "Cancel", "Manage job"];

const state = vi.hoisted(() => ({
  registry: {} as Record<string, unknown>,
  account: undefined as string | undefined,
  promptConnect: vi.fn(),
}));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  const { NOW } = await import("../test/fixtures");
  return {
    NETWORK: TESTNET,
    useRegistry: () => state.registry,
    useNow: () => NOW,
    describe: (err: unknown) => (err instanceof Error ? err.message : String(err)),
  };
});
vi.mock("../state/wallet", () => ({
  useWallet: () => ({ account: state.account, promptConnect: state.promptConnect }),
}));

function mockCron() {
  const sent = async () => ({ hash: "h1", result: undefined });
  return {
    getJob: vi.fn(async (_id: bigint): Promise<Job | undefined> => undefined),
    jobExecutions: vi.fn(async (): Promise<Execution[]> => []),
    fundJob: vi.fn(sent),
    withdrawJobBalance: vi.fn(sent),
    setJobActive: vi.fn(sent),
    cancelJob: vi.fn(sent),
  };
}
let cron: ReturnType<typeof mockCron>;

/** Render a job's page and let its receipts load. */
async function open(shown: Job, account?: string) {
  state.account = account;
  state.registry = { jobs: [shown], loading: false, refresh: vi.fn(), cron, handovers: new Map() };
  await act(async () => {
    render(<JobDetail id={shown.id} />);
  });
}

const button = (name: string) => screen.queryByRole("button", { name }) as HTMLButtonElement | null;
const click = (name: string) => fireEvent.click(screen.getByRole("button", { name }));
const dialog = () => within(screen.getByRole("dialog"));
async function confirm(name: string) {
  await act(async () => {
    fireEvent.click(dialog().getByRole("button", { name }));
  });
}
/** The card with this heading. */
const card = (name: string) => within(screen.getByRole("heading", { name }).closest("section")!);

beforeEach(() => {
  cron = mockCron();
  state.promptConnect.mockClear();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.location.hash = "";
});

describe("fee below a keeper's cost (#153)", () => {
  const STORED = [{ stored: true }];
  const suggestFee = vi.fn(async () => ({ breakEvenStroops: 2_000_000n, suggestedStroops: 3_000_000n }));
  const updateJob = vi.fn(async (_id: bigint, _update: Record<string, unknown>) => ({ hash: "h1", result: undefined }));
  const priced = () => Object.assign(cron, { suggestFee, updateJob, getJobArgs: vi.fn(async () => STORED) });

  it("raises the fee in one step, sending the call as stored and every other setting unchanged", async () => {
    priced();
    const shown = job(2, { fee_per_run: 1_000_000n, max_fee_per_run: 2_000_000n, max_runs: 7 });
    await open(shown, OWNER);
    expect(suggestFee).toHaveBeenCalledWith({ target: shown.target, function: shown.function, args: STORED });

    click("Update fee to 0.3 XLM");
    await confirm("Update fee");
    expect(updateJob).toHaveBeenCalledWith(2n, {
      function: shown.function,
      args: STORED,
      interval: shown.interval,
      schedule: shown.schedule,
      fee_per_run: 3_000_000n,
      // The old ceiling is below the new base fee.
      max_fee_per_run: 3_000_000n,
      max_runs: 7,
      end_at: shown.end_at,
      resolver: shown.resolver,
      keepers: shown.keepers,
      after: shown.after,
    });
  });

  it("says nothing when the fee covers the cost, or to anyone but the owner", async () => {
    priced();
    await open(job(2, { fee_per_run: 2_000_000n }), OWNER);
    expect(screen.queryByText(/below the current keeper break-even/)).toBeNull();
    cleanup();
    await open(job(2, { fee_per_run: 1_000_000n }), OTHER);
    expect(screen.queryByText(/below the current keeper break-even/)).toBeNull();
  });
});

describe("Job page states (#420)", () => {
  it("shows an active job's next run, funding and upcoming runs", async () => {
    await open(job(2, { next_run: NOW + 600n, runs: 4 }));

    expect(screen.getByRole("heading", { name: "Job #2" })).toBeTruthy();
    const schedule = card("Schedule");
    expect(schedule.getByText("Next run").nextElementSibling!.textContent).toBe("in 10m");
    expect(schedule.getByText("4 runs so far")).toBeTruthy();
    expect(within(schedule.getByRole("list", { name: "Upcoming runs" })).getAllByRole("listitem")).toHaveLength(3);
    // 1 XLM at 0.1 XLM per run.
    expect(card("Funding").getByText("0.1 XLM")).toBeTruthy();
    expect(card("Funding").getByText("Runs funded", { selector: "dt" }).nextElementSibling!.textContent).toBe("10");
    expect(card("Conditions").getByText("Active")).toBeTruthy();
  });

  it("says a due job is waiting for a keeper", async () => {
    await open(BY_STATUS.due);
    const upcoming = card("Schedule").getByRole("list", { name: "Upcoming runs" });
    expect(within(upcoming).getAllByRole("listitem")[0].textContent).toContain("waiting for a keeper");
  });

  it("shows a paused job as not running", async () => {
    await open(BY_STATUS.paused);
    const schedule = card("Schedule");
    expect(schedule.getByText("Not running")).toBeTruthy();
    expect(schedule.getByText("Paused by its owner")).toBeTruthy();
    expect(schedule.queryByRole("list", { name: "Upcoming runs" })).toBeNull();
    expect(card("Conditions").getByText("Paused by owner")).toBeTruthy();
  });

  it("tells a job that paused itself from one its owner paused", async () => {
    await open(BY_STATUS.failing);
    expect(card("Schedule").getByText(/Paused itself after failed runs/)).toBeTruthy();
    expect(card("Conditions").getByText("Paused after failures")).toBeTruthy();
  });

  it("loads the job's run history", async () => {
    await open(BY_STATUS.due);
    expect(cron.jobExecutions).toHaveBeenCalledWith(1n, expect.anything());
    expect(card("Runs").getByText("No runs yet")).toBeTruthy();
  });
});

describe("a job that isn't in the loaded lists (#420)", () => {
  beforeEach(() => {
    state.account = OWNER;
    state.registry = { jobs: [], loading: false, refresh: vi.fn(), cron, handovers: new Map() };
  });

  it("shows not found for a cancelled id, with a way back and no actions", async () => {
    render(<JobDetail id={42n} />);
    // Still asking the registry: not reported missing yet.
    expect(screen.queryByText("This job doesn't exist")).toBeNull();

    expect(await screen.findByText("This job doesn't exist")).toBeTruthy();
    expect(cron.getJob).toHaveBeenCalledWith(42n);
    for (const name of ["Fund", ...OWNER_ACTIONS]) expect(button(name), name).toBeNull();

    click("Back to jobs");
    expect(window.location.hash).toBe("#/jobs");
  });

  it("shows a job fetched by its id", async () => {
    cron.getJob.mockResolvedValue(job(42));
    render(<JobDetail id={42n} />);
    expect(await screen.findByRole("heading", { name: "Schedule" })).toBeTruthy();
    expect(screen.queryByText("This job doesn't exist")).toBeNull();
  });
});

describe("Job page actions (#420)", () => {
  it("shows the owner every action", async () => {
    await open(BY_STATUS.due, OWNER);
    for (const name of ["Fund", ...OWNER_ACTIONS]) expect(button(name), name).toBeTruthy();
  });

  it.each([
    ["another account", OTHER],
    ["a visitor without a wallet", undefined],
  ])("shows %s only Fund", async (_who, account) => {
    await open(BY_STATUS.due, account);
    expect(button("Fund")).toBeTruthy();
    for (const name of OWNER_ACTIONS) expect(button(name), name).toBeNull();
  });

  it("asks a visitor to connect a wallet before funding", async () => {
    await open(BY_STATUS.due);
    click("Fund");
    expect(state.promptConnect).toHaveBeenCalledOnce();
    expect(screen.queryByRole("dialog")).toBeNull();
  });

  it("lets any account fund the job", async () => {
    await open(BY_STATUS.due, OTHER);
    click("Fund");
    fireEvent.change(dialog().getByLabelText("Amount"), { target: { value: "2.5" } });
    await confirm("Add funds");
    expect(cron.fundJob).toHaveBeenCalledWith(1n, 25_000_000n);
  });

  it("withdraws no more than the job's balance", async () => {
    await open(BY_STATUS.due, OWNER);
    click("Withdraw");
    const amount = dialog().getByLabelText("Amount");
    fireEvent.change(amount, { target: { value: "1.5" } });
    expect((dialog().getByRole("button", { name: "Withdraw" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(amount, { target: { value: "0.5" } });
    await confirm("Withdraw");
    expect(cron.withdrawJobBalance).toHaveBeenCalledWith(1n, 5_000_000n);
  });

  it("disables Withdraw when the balance is zero", async () => {
    await open(BY_STATUS.underfunded, OWNER);
    expect(button("Withdraw")!.disabled).toBe(true);
  });

  it("pauses an active job", async () => {
    await open(BY_STATUS.due, OWNER);
    click("Pause");
    await confirm("Pause job");
    expect(cron.setJobActive).toHaveBeenCalledWith(1n, false);
  });

  it("offers Resume instead of Pause on a paused job", async () => {
    await open(BY_STATUS.paused, OWNER);
    expect(button("Pause")).toBeNull();
    click("Resume");
    await confirm("Resume job");
    expect(cron.setJobActive).toHaveBeenCalledWith(4n, true);
  });

  it("cancels only after confirmation, then goes to My jobs", async () => {
    await open(BY_STATUS.due, OWNER);
    click("Cancel");
    expect(cron.cancelJob).not.toHaveBeenCalled();

    vi.useFakeTimers();
    await confirm("Cancel and refund 1 XLM");
    expect(cron.cancelJob).toHaveBeenCalledWith(1n);
    act(() => void vi.advanceTimersByTime(1_500));
    expect(window.location.hash).toBe("#/my-jobs");
  });
});
