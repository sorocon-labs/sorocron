import { afterEach, describe, expect, it } from "vitest";
import { stroops } from "./config.js";

const NAME = "MIN_PROFIT_STROOPS";

afterEach(() => {
  delete process.env[NAME];
});

describe("stroops", () => {
  it("uses the fallback when unset or empty", () => {
    expect(stroops(NAME, 0n)).toBe(0n);
    process.env[NAME] = "";
    expect(stroops(NAME, 42n)).toBe(42n);
  });

  it("accepts non-negative whole numbers", () => {
    process.env[NAME] = "0";
    expect(stroops(NAME, 99n)).toBe(0n);
    process.env[NAME] = "12345678901234567890";
    expect(stroops(NAME, 0n)).toBe(12345678901234567890n);
  });

  it.each(["-1", "1.5", "1e7", "0x10", "+5", " 5", "abc"])("rejects %s with the variable name and value", (raw) => {
    process.env[NAME] = raw;
    expect(() => stroops(NAME, 0n)).toThrow(`${NAME} must be a whole number of stroops (got ${raw})`);
  });
});
