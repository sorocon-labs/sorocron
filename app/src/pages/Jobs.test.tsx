import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import axe from "axe-core";
import { PAGE_SIZE } from "@sorocron/sdk";
import { href, parse } from "../router";
import { BY_STATUS, NOW, OWNER, job } from "../test/fixtures";
import { Jobs, MyJobs } from "./Jobs";

const state = vi.hoisted(() => ({
  registry: {} as Record<string, unknown>,
  account: undefined as string | undefined,
}));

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
  useWallet: () => ({ account: state.account, promptConnect: vi.fn() }),
}));

function makeJobs(count: number, fnPrefix = "tick", overrides: Parameters<typeof job>[1] = {}) {
  return Array.from({ length: count }, (_, i) =>
    job(i + 1, { function: `${fnPrefix}${i + 1}`, ...overrides }),
  );
}

async function setHash(hash: string) {
  await act(async () => {
    window.location.hash = hash;
    window.dispatchEvent(new HashChangeEvent("hashchange"));
  });
}

async function violations(): Promise<string[]> {
  const result = await axe.run(document.body, {
    rules: { "color-contrast": { enabled: false }, region: { enabled: false } },
  });
  return result.violations.map((v) => `${v.id}: ${v.nodes.map((n) => n.target.join(" ")).join(", ")}`);
}

beforeEach(() => {
  window.scrollTo = vi.fn();
  window.history.replaceState(null, "", "/#/jobs");
  state.account = undefined;
});

afterEach(() => {
  cleanup();
  window.history.replaceState(null, "", "/");
});

describe("router paging (#336)", () => {
  it("parses and formats page numbers on jobs and my-jobs", () => {
    expect(parse("#/jobs")).toEqual({ name: "jobs" });
    expect(parse("#/jobs?page=2")).toEqual({ name: "jobs", page: 2 });
    expect(parse("#/jobs/?page=3")).toEqual({ name: "jobs", page: 3 });
    expect(parse("#/my-jobs?page=4")).toEqual({ name: "my-jobs", page: 4 });
    expect(parse("#/jobs/42")).toEqual({ name: "job", id: 42n });

    for (const bad of ["#/jobs?page=1", "#/jobs?page=0", "#/jobs?page=-2", "#/jobs?page=abc", "#/jobs?page=1.5"]) {
      expect(parse(bad), bad).toEqual({ name: "jobs" });
    }

    expect(href({ name: "jobs" })).toBe("#/jobs");
    expect(href({ name: "jobs", page: 1 })).toBe("#/jobs");
    expect(href({ name: "jobs", page: 2 })).toBe("#/jobs?page=2");
    expect(href({ name: "my-jobs", page: 3 })).toBe("#/my-jobs?page=3");
  });
});

describe("Jobs page pagination (#336)", () => {
  it("pages 50 rows at a time with keyboard-accessible previous/next controls and no axe violations", async () => {
    state.registry = { jobs: makeJobs(120), loading: false, refresh: vi.fn() };
    render(<Jobs />);

    expect(screen.getAllByRole("listitem")).toHaveLength(PAGE_SIZE);
    expect(screen.getByText(`Showing 1–50 of 120`)).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Job 120,/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Job 71,/ })).toBeTruthy();
    expect(screen.queryByRole("link", { name: /^Job 70,/ })).toBeNull();

    const nav = screen.getByRole("navigation", { name: "Pagination" });
    const prev = within(nav).getByRole("button", { name: "Previous" }) as HTMLButtonElement;
    const next = within(nav).getByRole("button", { name: "Next" }) as HTMLButtonElement;
    expect(prev.disabled).toBe(true);
    expect(next.disabled).toBe(false);
    expect(await violations()).toEqual([]);

    fireEvent.click(next);
    await waitFor(() => expect(window.location.hash).toBe("#/jobs?page=2"));
    expect(screen.getAllByRole("listitem")).toHaveLength(PAGE_SIZE);
    expect(screen.getByText("Showing 51–100 of 120")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Job 70,/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Job 21,/ })).toBeTruthy();
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(false);

    fireEvent.click(next);
    await waitFor(() => expect(window.location.hash).toBe("#/jobs?page=3"));
    expect(screen.getAllByRole("listitem")).toHaveLength(20);
    expect(screen.getByText("Showing 101–120 of 120")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Job 20,/ })).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Job 1,/ })).toBeTruthy();
    expect(prev.disabled).toBe(false);
    expect(next.disabled).toBe(true);

    fireEvent.click(prev);
    await waitFor(() => expect(window.location.hash).toBe("#/jobs?page=2"));
    expect(screen.getByText("Showing 51–100 of 120")).toBeTruthy();
  });

  it("hides pagination when all visible jobs fit on one page", () => {
    state.registry = { jobs: makeJobs(PAGE_SIZE), loading: false, refresh: vi.fn() };
    render(<Jobs />);
    expect(screen.getAllByRole("listitem")).toHaveLength(PAGE_SIZE);
    expect(screen.queryByRole("navigation", { name: "Pagination" })).toBeNull();
  });

  it("keeps filter and search across pages and resets to page 1 when they change", async () => {
    const due = makeJobs(75, "harvest");
    const scheduled = Array.from({ length: 60 }, (_, i) =>
      job(100 + i + 1, { function: `compound${i + 1}`, next_run: NOW + 600n }),
    );
    state.registry = { jobs: [...due, ...scheduled], loading: false, refresh: vi.fn() };
    render(<Jobs />);

    fireEvent.click(screen.getByRole("tab", { name: /^Due/ }));
    expect(screen.getByText("Showing 1–50 of 75")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(window.location.hash).toBe("#/jobs?page=2"));
    expect(screen.getByText("Showing 51–75 of 75")).toBeTruthy();
    expect(screen.getByRole("tab", { name: /^Due/ }).getAttribute("aria-selected")).toBe("true");

    // Changing filter goes back to page 1.
    fireEvent.click(screen.getByRole("tab", { name: /^Scheduled/ }));
    await waitFor(() => expect(window.location.hash).toBe("#/jobs"));
    expect(screen.getByText("Showing 1–50 of 60")).toBeTruthy();

    // Search is preserved across pages, and changing search goes back to page 1.
    fireEvent.click(screen.getByRole("tab", { name: /^All/ }));
    const search = screen.getByRole("textbox", { name: "Search jobs" });
    fireEvent.change(search, { target: { value: "harvest" } });
    expect(screen.getByText("Showing 1–50 of 75")).toBeTruthy();

    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(window.location.hash).toBe("#/jobs?page=2"));
    expect((search as HTMLInputElement).value).toBe("harvest");
    expect(screen.getByText("Showing 51–75 of 75")).toBeTruthy();

    fireEvent.change(search, { target: { value: "compound" } });
    await waitFor(() => expect(window.location.hash).toBe("#/jobs"));
    expect(screen.getByText("Showing 1–50 of 60")).toBeTruthy();
  });

  it("survives a reload even while jobs are still loading, and follows back/forward hash changes", async () => {
    window.history.replaceState(null, "", "/#/jobs?page=2");
    state.registry = { jobs: [], loading: true, refresh: vi.fn() };
    const { rerender } = render(<Jobs />);
    expect(window.location.hash).toBe("#/jobs?page=2");

    state.registry = { jobs: makeJobs(120), loading: false, refresh: vi.fn() };
    rerender(<Jobs />);
    expect(screen.getByText("Showing 51–100 of 120")).toBeTruthy();
    expect(screen.getByRole("link", { name: /^Job 70,/ })).toBeTruthy();

    await setHash("#/jobs?page=3");
    expect(screen.getByText("Showing 101–120 of 120")).toBeTruthy();

    await setHash("#/jobs?page=2");
    expect(screen.getByText("Showing 51–100 of 120")).toBeTruthy();
  });

  it("clamps an out-of-range page in the URL to the last available page", () => {
    window.history.replaceState(null, "", "/#/jobs?page=99");
    state.registry = { jobs: makeJobs(120), loading: false, refresh: vi.fn() };
    render(<Jobs />);
    expect(screen.getByText("Showing 101–120 of 120")).toBeTruthy();
  });

  it("pages My jobs under its own hash route", async () => {
    window.history.replaceState(null, "", "/#/my-jobs");
    state.account = OWNER;
    state.registry = { jobs: [], myJobs: makeJobs(65), incomingJobs: [], loading: false, refresh: vi.fn() };
    render(<MyJobs />);

    expect(screen.getByText("Showing 1–50 of 65")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Next" }));
    await waitFor(() => expect(window.location.hash).toBe("#/my-jobs?page=2"));
    expect(screen.getByText("Showing 51–65 of 65")).toBeTruthy();
  });
});

describe("Jobs filters and search (#230)", () => {
  const cases = [
    ["All", [1, 2, 3, 4, 5, 6, 7], 7],
    ["Due", [1], 1],
    ["Scheduled", [2], 1],
    ["Attention", [3, 5, 6], 3],
    ["Inactive", [4, 7], 2],
  ] as const;

  function visibleIds() {
    return within(screen.getByRole("list", { name: "Jobs" }))
      .getAllByRole("link")
      .map((link) => Number(link.getAttribute("aria-label")?.match(/^Job (\d+),/)?.[1]));
  }

  it.each(cases)("filters %s jobs and reports the expected counts", (filter, ids, count) => {
    state.registry = { jobs: Object.values(BY_STATUS), loading: false, refresh: vi.fn() };
    render(<Jobs />);

    const tab = screen.getByRole("tab", { name: new RegExp(`^${filter}`) });
    expect(tab.textContent).toContain(String(count));
    if (filter !== "All") fireEvent.click(tab);
    expect(visibleIds()).toEqual([...ids].sort((a, b) => b - a));
  });

  it("searches by job id and function name", () => {
    state.registry = { jobs: Object.values(BY_STATUS), loading: false, refresh: vi.fn() };
    render(<Jobs />);
    const search = screen.getByRole("textbox", { name: "Search jobs" });

    fireEvent.change(search, { target: { value: "#5" } });
    expect(visibleIds()).toEqual([5]);
    fireEvent.change(search, { target: { value: "job2" } });
    expect(visibleIds()).toEqual([2]);
  });

  it("shows helpful empty states for no jobs and no search matches", () => {
    state.registry = { jobs: [], loading: false, refresh: vi.fn() };
    const { rerender } = render(<Jobs />);
    expect(screen.getByText("No jobs yet")).toBeTruthy();

    state.registry = { jobs: Object.values(BY_STATUS), loading: false, refresh: vi.fn() };
    rerender(<Jobs />);
    fireEvent.change(screen.getByRole("textbox", { name: "Search jobs" }), { target: { value: "does-not-exist" } });
    expect(screen.getByText("No jobs match")).toBeTruthy();
  });
});
