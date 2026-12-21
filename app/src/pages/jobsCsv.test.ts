import { describe, expect, it } from "vitest";
import { NOW, TARGET, job } from "../test/fixtures";
import { CSV_HEADER, csvField, jobsToCsv } from "./jobsCsv";

describe("My jobs CSV export (#235)", () => {
  it("has a header row and one row per job", () => {
    const csv = jobsToCsv([job(1), job(2, { max_runs: 10, runs: 3, next_run: NOW + 600n, balance: 25_000_000n })], NOW);
    const lines = csv.trimEnd().split("\r\n");
    expect(lines).toHaveLength(3);
    expect(lines[0]).toBe("id,call,schedule,status,balance_xlm,runs,next_run");
    expect(lines[0].split(",")).toEqual([...CSV_HEADER]);

    const [id, call, schedule, status, balance, runs, next] = lines[2].split(",");
    expect(id).toBe("2");
    expect(call).toBe(`${TARGET}.job2`);
    expect(schedule).toBe("every 1h");
    expect(status).toBe("scheduled");
    expect(balance).toBe("2.5");
    expect(runs).toBe("3 of 10");
    expect(next).toBe(new Date(Number(NOW + 600n) * 1000).toISOString());
    expect(lines[1].split(",")[3]).toBe("due");
    expect(lines[1].split(",")[5]).toBe("0");
  });

  it("is just the header for no jobs", () => {
    expect(jobsToCsv([], NOW)).toBe("id,call,schedule,status,balance_xlm,runs,next_run\r\n");
  });

  it("quotes fields with commas, quotes or line breaks", () => {
    expect(csvField("plain")).toBe("plain");
    expect(csvField("every day, at 09:00")).toBe('"every day, at 09:00"');
    expect(csvField('say "hi"')).toBe('"say ""hi"""');
    expect(csvField("a\nb")).toBe('"a\nb"');
  });
});
