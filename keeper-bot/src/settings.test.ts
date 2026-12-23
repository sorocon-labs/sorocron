import { describe, expect, it } from "vitest";
import { WEBHOOK_FORMATS } from "./alerts.js";
import { PERCENTILES } from "./fees.js";
import { parseAlertFormat, parseBatchSize, parseFeePercentile } from "./settings.js";

describe("settings that refuse unknown values", () => {
  it("keeps the defaults when unset or empty", () => {
    for (const raw of [undefined, "", "  "]) {
      expect(parseFeePercentile(raw)).toBe("p70");
      expect(parseAlertFormat(raw)).toBe("generic");
      expect(parseBatchSize(raw)).toBe(10);
    }
  });

  it("accepts every documented value", () => {
    for (const p of PERCENTILES) expect(parseFeePercentile(p)).toBe(p);
    for (const f of WEBHOOK_FORMATS) expect(parseAlertFormat(f)).toBe(f);
    expect(parseFeePercentile(" P95 ")).toBe("p95");
    expect(parseAlertFormat(" Slack ")).toBe("slack");
    expect(parseBatchSize("1")).toBe(1);
    expect(parseBatchSize(" 20 ")).toBe(20);
  });

  it("names FEE_PERCENTILE, the accepted values and the bad one", () => {
    expect(() => parseFeePercentile("p75")).toThrow(
      "FEE_PERCENTILE must be one of p10, p20, p30, p40, p50, p60, p70, p80, p90, p95, p99 (got p75)",
    );
    expect(() => parseFeePercentile("70")).toThrow("FEE_PERCENTILE");
  });

  it("names ALERT_FORMAT, or the option it came from", () => {
    expect(() => parseAlertFormat("dicord")).toThrow("ALERT_FORMAT must be one of discord, slack, generic (got dicord)");
    expect(() => parseAlertFormat("teams", "--format")).toThrow("--format must be one of");
  });

  it("refuses a BATCH_SIZE outside 1 to 20 instead of clamping it", () => {
    for (const raw of ["0", "21", "50", "-1", "1.5", "1e1", "ten"]) {
      expect(() => parseBatchSize(raw), raw).toThrow(`BATCH_SIZE must be a whole number from 1 to 20 (got ${raw})`);
    }
  });
});
