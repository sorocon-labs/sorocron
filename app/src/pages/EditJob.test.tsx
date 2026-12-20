import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import axe from "axe-core";
import { schedule, type Job } from "@sorocron/sdk";
import { xdr } from "@stellar/stellar-sdk";
import { NOW, OWNER, TARGET, job } from "../test/fixtures";
import { JobDetail } from "./JobDetail";

const OTHER = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";
const RESOLVER = "CDYKTISS6TCWDPE2NJ5YVD3FJU6ULCZXLMSQE32XQTIICMCVDDIGHWXO";
const STORED_ARGS = [xdr.ScVal.scvU32(7)];

const state = vi.hoisted(() => ({
  registry: {} as Record<string, unknown>,
  account: undefined as string | undefined,
}));

vi.mock("../state/registry", async () => {
  const { NOW } = await import("../test/fixtures");
  return {
    useRegistry: () => state.registry,
    useNow: () => NOW,
    describe: (err: unknown) => String(err),
  };
});
vi.mock("../state/wallet", () => ({ useWallet: () => ({ account: state.account, promptConnect: vi.fn() }) }));

let cron: { updateJob: ReturnType<typeof vi.fn>; getJobArgs: ReturnType<typeof vi.fn> };

function setup(account: string | undefined, j: Job) {
  cron = {
    updateJob: vi.fn(async () => ({ hash: "h1", result: undefined })),
    getJobArgs: vi.fn(async () => STORED_ARGS),
  };
  state.account = account;
  state.registry = { jobs: [j], loading: false, refresh: vi.fn(), cron, handovers: new Map(), config: undefined };
}

const dialog = () => screen.getByRole("dialog");
const field = (label: string) => within(dialog()).getByLabelText(label) as HTMLInputElement;
const type = (label: string, value: string) => fireEvent.change(field(label), { target: { value } });
const save = () => within(dialog()).getByRole("button", { name: "Save changes" }) as HTMLButtonElement;

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, { rules: { "color-contrast": { enabled: false }, region: { enabled: false } } });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

beforeEach(() => setup(OWNER, job(1)));
afterEach(cleanup);

describe("editing a job (#226)", () => {
  it("changes fee, max fee, schedule, runs, end date and resolver, keeping the call", async () => {
    setup(OWNER, job(1, { runs: 4, end_at: NOW + 86_400n, keepers: [OTHER], after: 3n }));
    render(<JobDetail id={1n} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    // It starts from the job as it is, so there's nothing to save yet.
    expect(field("Fee per run").value).toBe("0.1");
    expect(field("Run every").value).toBe("1");
    expect(save().disabled).toBe(true);

    type("Fee per run", "0.25");
    fireEvent.click(within(dialog()).getByRole("switch", { name: "Pay more when a run is late" }));
    type("Highest fee", "0.5");
    type("Run every", "2");
    fireEvent.click(within(dialog()).getByRole("switch", { name: "Limit the number of runs" }));
    type("Maximum runs", "3");
    expect(within(dialog()).getByText("It has run 4 times already, so allow more than that.")).toBeTruthy();
    expect(save().disabled).toBe(true);
    type("Maximum runs", "10");
    fireEvent.click(within(dialog()).getByRole("button", { name: "Clear Stop after" }));
    type("Resolver contract", RESOLVER);
    expect(await violations()).toEqual([]);

    await act(async () => {
      fireEvent.click(save());
    });
    expect(cron.getJobArgs).toHaveBeenCalledWith(1n);
    expect(cron.updateJob).toHaveBeenCalledWith(1n, {
      function: "job1",
      args: STORED_ARGS,
      interval: 7_200n,
      schedule: schedule.interval(),
      fee_per_run: 2_500_000n,
      max_fee_per_run: 5_000_000n,
      max_runs: 10,
      end_at: 0n,
      resolver: RESOLVER,
      keepers: [OTHER],
      after: 3n,
    });
    expect(await screen.findByText("Job updated")).toBeTruthy();
  });

  it("checks the changes like the New Job form", () => {
    render(<JobDetail id={1n} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));

    type("Fee per run", "abc");
    expect(within(dialog()).getByText('Not an amount: "abc"')).toBeTruthy();
    type("Fee per run", "0.2");
    fireEvent.click(within(dialog()).getByRole("switch", { name: "Pay more when a run is late" }));
    type("Highest fee", "0.1");
    expect(within(dialog()).getByText("Must be at least the fee per run.")).toBeTruthy();
    type("Highest fee", "0.3");
    type("Run every", "0");
    expect(within(dialog()).getByText("Enter a number above zero.")).toBeTruthy();
    type("Run every", "1");
    type("Resolver contract", OTHER);
    expect(within(dialog()).getByText("Enter a contract address starting with C.")).toBeTruthy();
    expect(save().disabled).toBe(true);
    type("Resolver contract", "");
    expect(save().disabled).toBe(false);
  });

  it("keeps a calendar job's time, sending interval 0 as the registry expects", async () => {
    // Calendar jobs store their period in `interval` but send 0 back.
    setup(OWNER, job(1, { schedule: schedule.weekly(2, 9, 30), interval: 604_800n, target: TARGET }));
    render(<JobDetail id={1n} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    expect(within(dialog()).getByRole("tab", { name: "Weekly" }).getAttribute("aria-selected")).toBe("true");
    expect(within(dialog()).getByRole("combobox", { name: "Weekday" }).textContent).toContain("Wednesday");

    type("Fee per run", "0.2");
    await act(async () => {
      fireEvent.click(save());
    });
    expect(cron.updateJob.mock.calls[0][1]).toMatchObject({ schedule: schedule.weekly(2, 9, 30), interval: 0n, fee_per_run: 2_000_000n });
  });

  it("switches a job to a daily time", async () => {
    render(<JobDetail id={1n} />);
    fireEvent.click(screen.getByRole("button", { name: "Edit" }));
    fireEvent.click(within(dialog()).getByRole("tab", { name: "Daily" }));
    await act(async () => {
      fireEvent.click(save());
    });
    expect(cron.updateJob.mock.calls[0][1]).toMatchObject({ schedule: schedule.daily(12, 0), interval: 0n });
  });

  it("is only offered to the owner", () => {
    setup(OTHER, job(1));
    render(<JobDetail id={1n} />);
    expect(screen.queryByRole("button", { name: "Edit" })).toBeNull();
  });
});
