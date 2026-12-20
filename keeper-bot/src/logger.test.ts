import { describe, expect, it } from "vitest";
import { formatLine } from "./logger.js";

const NOW = new Date("2026-10-07T12:00:00.000Z");

describe("formatLine", () => {
  it("emits one JSON object per line in json mode", () => {
    const line = formatLine("json", "warn", 'balance "low"', NOW);
    expect(JSON.parse(line)).toEqual({ time: "2026-10-07T12:00:00.000Z", level: "warn", msg: 'balance "low"' });
  });

  it("puts fields beside msg in json mode and leaves text lines alone", () => {
    expect(JSON.parse(formatLine("json", "info", "tick", NOW, { due: 2, durationMs: 40 }))).toEqual({
      time: "2026-10-07T12:00:00.000Z",
      level: "info",
      msg: "tick",
      due: 2,
      durationMs: 40,
    });
    expect(formatLine("text", "info", "tick: 2 due", NOW, { due: 2 })).toBe("[2026-10-07T12:00:00.000Z] tick: 2 due");
  });

  it("keeps the readable format otherwise, tagging non-info levels", () => {
    expect(formatLine("text", "info", "job 1: executed", NOW)).toBe("[2026-10-07T12:00:00.000Z] job 1: executed");
    expect(formatLine("text", "error", "tick failed", NOW)).toBe("[2026-10-07T12:00:00.000Z] ERROR tick failed");
  });
});
