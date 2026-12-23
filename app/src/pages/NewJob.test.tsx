import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { TESTNET, describeSchedule, schedule } from "@sorocron/sdk";
import { NewJob } from "./NewJob";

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
    describe: (err: unknown) => String(err),
  };
});
vi.mock("../state/wallet", () => ({ useWallet: () => state.wallet }));

const TARGET = TESTNET.contracts.registry;
let createJob: ReturnType<typeof vi.fn>;
let getJob: ReturnType<typeof vi.fn>;

beforeEach(() => {
  createJob = vi.fn(async () => ({ hash: "abc", result: 42n }));
  getJob = vi.fn(async () => ({ id: 12n }));
  state.registry = { cron: { createJob, getJob }, config: undefined, refresh: vi.fn() };
  state.wallet = { account: "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53", promptConnect: vi.fn() };
});
afterEach(cleanup);

const type = (label: string | RegExp, value: string) => fireEvent.change(screen.getByLabelText(label), { target: { value } });
const next = () => fireEvent.click(screen.getByRole("button", { name: /^Continue/ }));
const onStep = (n: number) => screen.getByText(`Step ${n} of 4`);

describe("New job form", () => {
  it("won't continue past an invalid call", () => {
    render(<NewJob />);
    next();
    onStep(1);
    expect(screen.getByText("Enter a contract address starting with C.")).toBeTruthy();
    expect(screen.getByText("Letters, digits and underscores, up to 32 characters.")).toBeTruthy();

    type("Contract", TARGET);
    type("Function", "increment");
    fireEvent.click(screen.getByRole("button", { name: "Add argument" }));
    type("Argument 0 value", "not a number");
    next();
    onStep(1);

    type("Argument 0 value", "7");
    next();
    onStep(2);
  });

  it("checks the schedule and funding", () => {
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();

    type("Run every", "0");
    next();
    expect(screen.getByText("Enter a number above zero.")).toBeTruthy();
    type("Run every", "2");
    next();
    onStep(3);

    type("Fee per run", "-1");
    type("Runs to prepay", "0");
    next();
    expect(screen.getByText("Prepay at least one run.")).toBeTruthy();
    onStep(3);
  });

  it("rejects a follow-job id that does not exist", async () => {
    getJob.mockResolvedValue(undefined);
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();

    fireEvent.click(screen.getByRole("button", { name: "Run after another job" }));
    type("Job it follows", "999");
    next();

    expect(await screen.findByText("No job exists with that id.")).toBeTruthy();
    expect(onStep(2)).toBeTruthy();
    expect(getJob).toHaveBeenCalledWith(999n);
    expect(createJob).not.toHaveBeenCalled();
  });

  it("schedules the job it reviewed, with the right deposit", async () => {
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    fireEvent.click(screen.getByRole("button", { name: "Add argument" }));
    type("Argument 0 value", "7");
    next();
    type("Run every", "2");
    next();
    type("Fee per run", "0.5");
    type("Runs to prepay", "10");
    next();
    onStep(4);

    const every2h = describeSchedule({ schedule: schedule.interval(), interval: 7_200n });
    expect(screen.getByText(every2h.charAt(0).toUpperCase() + every2h.slice(1))).toBeTruthy();
    expect(screen.getByText("increment(1 argument)")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Schedule job" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Deposit 5 XLM" }));
    });

    expect(createJob).toHaveBeenCalledTimes(1);
    const [params, deposit] = createJob.mock.calls[0];
    expect(deposit).toBe(50_000_000n);
    expect(params).toMatchObject({
      target: TARGET,
      function: "increment",
      interval: 7_200n,
      fee_per_run: 5_000_000n,
      max_fee_per_run: 0n,
      max_runs: 0,
      start_at: 0n,
      end_at: 0n,
    });
    expect(params.args).toHaveLength(1);
    expect(await screen.findByText("Open job #42")).toBeTruthy();
  });

  it("suggests a fee from the call's cost and warns below what a keeper pays (#138)", async () => {
    const suggestFee = vi.fn(async () => ({
      targetStroops: 7_609n,
      overheadStroops: 12_500n,
      inclusionStroops: 100n,
      breakEvenStroops: 2_000_000n,
      suggestedStroops: 3_000_000n,
    }));
    state.registry = { cron: { createJob, suggestFee }, config: undefined, refresh: vi.fn() };
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();
    expect(suggestFee).not.toHaveBeenCalled();
    next();
    onStep(3);
    type("Fee per run", "0.1");

    expect(await screen.findByText(/A run costs a keeper about 0.2 XLM right now/)).toBeTruthy();
    expect(suggestFee).toHaveBeenCalledWith({ target: TARGET, function: "increment", args: [] });
    expect(screen.getByRole("status").textContent).toMatch(/0.1 XLM is below the 0.2 XLM a run costs a keeper/);

    fireEvent.click(screen.getByRole("button", { name: "0.3 XLM" }));
    expect((screen.getByLabelText("Fee per run") as HTMLInputElement).value).toBe("0.3");
    expect(screen.queryByRole("status")).toBeNull();
    expect(suggestFee).toHaveBeenCalledTimes(1);
  });

  it("still works when the call can't be simulated", async () => {
    const suggestFee = vi.fn(async () => {
      throw new Error("Couldn't estimate what the call costs: HostError");
    });
    state.registry = { cron: { createJob, suggestFee }, config: undefined, refresh: vi.fn() };
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();
    next();
    expect(await screen.findByText(/This call couldn't be simulated/)).toBeTruthy();
    type("Fee per run", "0.0001");
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("sends a keeper allowlist, checking each address (#228)", async () => {
    const [A, B] = ["GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53", "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57"];
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();

    fireEvent.click(screen.getByRole("button", { name: "Only let certain keepers run it" }));
    expect(screen.getByText("Any staked keeper can run this job.")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Add keeper" }));
    type("Keeper 1", TARGET);
    next();
    onStep(2);
    expect(screen.getByText("Enter an account address starting with G.")).toBeTruthy();

    type("Keeper 1", A);
    fireEvent.click(screen.getByRole("button", { name: "Add keeper" }));
    type("Keeper 2", A);
    next();
    expect(screen.getByText("This keeper is already on the list.")).toBeTruthy();
    type("Keeper 2", B);
    next();
    onStep(3);

    type("Runs to prepay", "2");
    next();
    expect(screen.getByText("2 keepers on the allowlist")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Schedule job" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: "Deposit 0.2 XLM" }));
    });
    expect(createJob.mock.calls[0][0].keepers).toEqual([A, B]);
  });

  it("allows at most 10 keepers, and none by default (#228)", async () => {
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();
    fireEvent.click(screen.getByRole("button", { name: "Only let certain keepers run it" }));
    const add = screen.getByRole("button", { name: "Add keeper" }) as HTMLButtonElement;
    for (let i = 0; i < 10; i++) fireEvent.click(add);
    expect(screen.getAllByLabelText(/^Keeper \d+$/)).toHaveLength(10);
    expect(add.disabled).toBe(true);
    for (let i = 10; i > 0; i--) fireEvent.click(screen.getByRole("button", { name: `Remove keeper ${i}` }));

    next();
    next();
    onStep(4);
    expect(screen.getByText("Any staked keeper")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Schedule job" }));
    await act(async () => {
      fireEvent.click(screen.getByRole("button", { name: /^Deposit/ }));
    });
    expect(createJob.mock.calls[0][0].keepers).toBeUndefined();
  });

  it.each([3, 12])("allows as many keepers as the registry's limits() says: %i (#386)", (max) => {
    state.registry = { ...state.registry, limits: { max_batch: 20, max_job_keepers: max } };
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();
    fireEvent.click(screen.getByRole("button", { name: "Only let certain keepers run it" }));
    const add = screen.getByRole("button", { name: "Add keeper" }) as HTMLButtonElement;
    for (let i = 0; i < max; i++) {
      expect(add.disabled).toBe(false);
      fireEvent.click(add);
    }
    expect(add.disabled).toBe(true);
    expect(screen.getByText(new RegExp(`up to ${max}\\.`))).toBeTruthy();
    next();
    expect(screen.queryByText(/A job can name at most/)).toBeNull();
  });

  it("rejects a keeper list over the cap of a registry switched to (#386)", () => {
    const { rerender } = render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();
    fireEvent.click(screen.getByRole("button", { name: "Only let certain keepers run it" }));
    for (let i = 0; i < 3; i++) fireEvent.click(screen.getByRole("button", { name: "Add keeper" }));
    state.registry = { ...state.registry, limits: { max_batch: 20, max_job_keepers: 2 } };
    rerender(<NewJob />);
    next();
    onStep(2);
    expect(screen.getByText("A job can name at most 2 keepers.")).toBeTruthy();
  });

  it("asks for a wallet instead of scheduling without one", () => {
    state.wallet = { account: undefined, promptConnect: vi.fn() };
    render(<NewJob />);
    type("Contract", TARGET);
    type("Function", "increment");
    next();
    next();
    next();
    fireEvent.click(screen.getByRole("button", { name: "Connect to schedule" }));
    expect(state.wallet.promptConnect).toHaveBeenCalled();
    expect(createJob).not.toHaveBeenCalled();
  });
});
