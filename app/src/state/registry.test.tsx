import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { pollWhileVisible } from "./registry";

vi.mock("./wallet-kit", () => ({ checkWalletNetwork: vi.fn(), signTx: vi.fn() }));

describe("pollWhileVisible (#234)", () => {
  let visibility: DocumentVisibilityState;
  beforeEach(() => {
    vi.useFakeTimers();
    visibility = "visible";
    vi.spyOn(document, "visibilityState", "get").mockImplementation(() => visibility);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  const setVisibility = (v: DocumentVisibilityState) => {
    visibility = v;
    document.dispatchEvent(new Event("visibilitychange"));
  };

  it("ticks on the interval while visible", () => {
    const tick = vi.fn();
    const stop = pollWhileVisible(tick, 1_000);
    vi.advanceTimersByTime(3_000);
    expect(tick).toHaveBeenCalledTimes(3);
    stop();
  });

  it("doesn't refresh while hidden, and refreshes once on return", () => {
    const tick = vi.fn();
    const stop = pollWhileVisible(tick, 1_000);
    setVisibility("hidden");
    vi.advanceTimersByTime(10_000);
    expect(tick).not.toHaveBeenCalled();

    setVisibility("visible");
    expect(tick).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(1_000);
    expect(tick).toHaveBeenCalledTimes(2);
    stop();
  });

  it("stops ticking and listening after cleanup", () => {
    const tick = vi.fn();
    pollWhileVisible(tick, 1_000)();
    vi.advanceTimersByTime(5_000);
    setVisibility("hidden");
    setVisibility("visible");
    expect(tick).not.toHaveBeenCalled();
  });
});
