import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { BY_STATUS, job } from "../test/fixtures";
import { Jobs } from "./Jobs";

const state = vi.hoisted(() => ({ registry: {} as Record<string, unknown> }));

vi.mock("../state/registry", async () => {
  const { TESTNET } = await import("@sorocron/sdk");
  const { NOW } = await import("../test/fixtures");
  return {
    NETWORK: TESTNET,
    useRegistry: () => state.registry,
    useNow: () => NOW,
    describe: (err: unknown) => String(err),
  };
});

vi.mock("../state/wallet", () => ({
  useWallet: () => ({ account: undefined, promptConnect: vi.fn() }),
}));

afterEach(cleanup);

function visibleJobIds(): string[] {
  return screen
    .queryAllByRole("link", { name: /^Job \d+,/ })
    .map((el) => el.getAttribute("aria-label")!.match(/^Job (\d+),/)![1]);
}

describe("Jobs page filters, search, counts and empty state", () => {
  it("shows the right count on every filter tab", () => {
    state.registry = { jobs: Object.values(BY_STATUS), loading: false, refresh: vi.fn() };
    render(<Jobs />);

    const expectedCounts: Record<string, number> = {
      All: 7,
      Due: 1,
      Scheduled: 1,
      Attention: 3,
      Inactive: 2,
    };

    for (const [label, count] of Object.entries(expectedCounts)) {
      const tab = screen.getByRole("tab", { name: new RegExp(`^${label}`) });
      expect(tab.textContent).toContain(String(count));
    }
  });

  it("filters jobs by each status tab and sorts by id descending", () => {
    state.registry = { jobs: Object.values(BY_STATUS), loading: false, refresh: vi.fn() };
    render(<Jobs />);

    expect(visibleJobIds()).toEqual(["7", "6", "5", "4", "3", "2", "1"]);

    fireEvent.click(screen.getByRole("tab", { name: /^Due/ }));
    expect(visibleJobIds()).toEqual([String(BY_STATUS.due.id)]);

    fireEvent.click(screen.getByRole("tab", { name: /^Scheduled/ }));
    expect(visibleJobIds()).toEqual([String(BY_STATUS.scheduled.id)]);

    fireEvent.click(screen.getByRole("tab", { name: /^Attention/ }));
    expect(visibleJobIds()).toEqual([
      String(BY_STATUS.expired.id),
      String(BY_STATUS.failing.id),
      String(BY_STATUS.underfunded.id),
    ]);

    fireEvent.click(screen.getByRole("tab", { name: /^Inactive/ }));
    expect(visibleJobIds()).toEqual([
      String(BY_STATUS.completed.id),
      String(BY_STATUS.paused.id),
    ]);

    fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
    expect(visibleJobIds()).toEqual(["7", "6", "5", "4", "3", "2", "1"]);
  });

  it("searches by id, #id, function name, target and owner", () => {
    const customOwner = "GDVEU3DD4KOFECV66VIHWEZOYX4ZKR3WV27L464SIIPOU2IUI3JCZA57";
    const customTarget = "CCUSTOMTARGETADDRESS000000000000000000000000000000000000";
    state.registry = {
      jobs: [
        BY_STATUS.due,
        job(12, { function: "settle_batch", owner: customOwner }),
        job(25, { function: "harvest_rewards", target: customTarget }),
      ],
      loading: false,
      refresh: vi.fn(),
    };
    render(<Jobs />);

    const search = screen.getByLabelText("Search jobs");

    fireEvent.change(search, { target: { value: "12" } });
    expect(visibleJobIds()).toEqual(["12"]);

    fireEvent.change(search, { target: { value: " #25 " } });
    expect(visibleJobIds()).toEqual(["25"]);

    fireEvent.change(search, { target: { value: "SETTLE" } });
    expect(visibleJobIds()).toEqual(["12"]);

    fireEvent.change(search, { target: { value: customOwner.slice(0, 10).toLowerCase() } });
    expect(visibleJobIds()).toEqual(["12"]);

    fireEvent.change(search, { target: { value: "customtarget" } });
    expect(visibleJobIds()).toEqual(["25"]);

    fireEvent.change(search, { target: { value: "" } });
    expect(visibleJobIds()).toEqual(["25", "12", "1"]);
  });

  it("combines filter and search", () => {
    state.registry = { jobs: Object.values(BY_STATUS), loading: false, refresh: vi.fn() };
    render(<Jobs />);

    fireEvent.click(screen.getByRole("tab", { name: /^Attention/ }));
    const search = screen.getByLabelText("Search jobs");

    fireEvent.change(search, { target: { value: "job6" } });
    expect(visibleJobIds()).toEqual(["6"]);

    fireEvent.change(search, { target: { value: "job1" } });
    expect(visibleJobIds()).toEqual([]);
    expect(screen.getByText("No jobs match")).toBeTruthy();
  });

  it("shows empty states for no jobs and for no matching jobs", () => {
    state.registry = { jobs: [], loading: false, refresh: vi.fn() };
    const { rerender } = render(<Jobs />);

    expect(screen.getByText("No jobs yet")).toBeTruthy();
    expect(screen.getByText("Scheduled jobs will show up here.")).toBeTruthy();

    state.registry = { jobs: [BY_STATUS.due], loading: false, refresh: vi.fn() };
    rerender(<Jobs />);

    fireEvent.click(screen.getByRole("tab", { name: /^Inactive/ }));
    expect(screen.getByText("No jobs match")).toBeTruthy();
    expect(screen.getByText("Try another filter or search term.")).toBeTruthy();

    fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
    fireEvent.change(screen.getByLabelText("Search jobs"), { target: { value: "nonexistent" } });
    expect(screen.getByText("No jobs match")).toBeTruthy();
  });
});
