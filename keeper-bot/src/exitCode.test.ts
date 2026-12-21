import { describe, expect, it } from "vitest";
import { keeperExitCode } from "./exitCode.js";

describe("keeper --once exit code (#318)", () => {
  it("is 1 after a failed --once pass and 0 after a good one", () => {
    expect(keeperExitCode(true, 1)).toBe(1);
    expect(keeperExitCode(true, 0)).toBe(0);
  });

  it("leaves the long-running keeper's exit code alone", () => {
    expect(keeperExitCode(false, 0)).toBe(0);
    expect(keeperExitCode(false, 5)).toBe(0);
  });
});
