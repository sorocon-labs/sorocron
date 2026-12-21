import { describeSchedule, formatAmount, jobStatus, type Job } from "@sorocron/sdk";

/** Column headers of the My jobs export (#235). */
export const CSV_HEADER = ["id", "call", "schedule", "status", "balance_xlm", "runs", "next_run"] as const;

/** Quotes a CSV field when it contains a comma, quote or line break (RFC 4180). */
export function csvField(value: string): string {
  return /[",\r\n]/.test(value) ? `"${value.replace(/"/g, '""')}"` : value;
}

/**
 * One header row, then one row per job: id, call (`contract.function`),
 * schedule in words, status at `now`, balance in XLM, runs (`3 of 10` when
 * limited) and the next run as an ISO 8601 UTC time.
 */
export function jobsToCsv(jobs: Job[], now: bigint): string {
  const rows = jobs.map((j) => [
    j.id.toString(),
    `${j.target}.${j.function}`,
    describeSchedule({ schedule: j.schedule, interval: j.interval }),
    jobStatus(j, now),
    formatAmount(j.balance),
    j.max_runs ? `${j.runs} of ${j.max_runs}` : String(j.runs),
    new Date(Number(j.next_run) * 1000).toISOString(),
  ]);
  return [CSV_HEADER as readonly string[], ...rows].map((r) => r.map(csvField).join(",")).join("\r\n") + "\r\n";
}

/** Saves `csv` as a file through a temporary link. */
export function downloadCsv(csv: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([csv], { type: "text/csv;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}
