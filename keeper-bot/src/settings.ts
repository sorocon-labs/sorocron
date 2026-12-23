/**
 * Parsing for keeper settings where a typo must stop the keeper instead of
 * quietly becoming a default (#385). Unset or empty is the default.
 */
import { WEBHOOK_FORMATS, type WebhookFormat } from "./alerts.js";
import { PERCENTILES, type Percentile } from "./fees.js";

/** The registry's `execute_batch` limit. */
export const MAX_BATCH_SIZE = 20;

function oneOf<T extends string>(name: string, raw: string | undefined, allowed: readonly T[], fallback: T): T {
  const text = raw?.trim() ?? "";
  if (text === "") return fallback;
  const value = allowed.find((a) => a === text.toLowerCase());
  if (!value) throw new Error(`${name} must be one of ${allowed.join(", ")} (got ${text})`);
  return value;
}

/** `FEE_PERCENTILE`: `p70` by default. */
export function parseFeePercentile(raw: string | undefined): Percentile {
  return oneOf("FEE_PERCENTILE", raw, PERCENTILES, "p70");
}

/** `ALERT_FORMAT`, or the option called `name`: `generic` by default. */
export function parseAlertFormat(raw: string | undefined, name = "ALERT_FORMAT"): WebhookFormat {
  return oneOf(name, raw, WEBHOOK_FORMATS, "generic");
}

/** `BATCH_SIZE`: a whole number from 1 to 20, 10 by default. */
export function parseBatchSize(raw: string | undefined): number {
  const text = raw?.trim() ?? "";
  if (text === "") return 10;
  const value = /^\d+$/.test(text) ? Number(text) : NaN;
  if (!(value >= 1 && value <= MAX_BATCH_SIZE)) {
    throw new Error(`BATCH_SIZE must be a whole number from 1 to ${MAX_BATCH_SIZE} (got ${text})`);
  }
  return value;
}
