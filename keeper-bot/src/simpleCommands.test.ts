import { afterEach, describe, expect, it, vi } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import { SoroCron } from "@sorocron/sdk";
import { program } from "./cli.js";

async function runCli(argv: string[], registry: Record<string, unknown>) {
  const connectSpy = vi.spyOn(SoroCron, "connect").mockResolvedValue(registry as never);
  const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});
  const saved = process.env.STELLAR_SECRET_KEY;
  process.env.STELLAR_SECRET_KEY = Keypair.random().secret();
  try {
    await program.parseAsync(["node", "sorocron", ...argv]);
    return logSpy.mock.calls.map((c) => c.join(" ")).join("\n");
  } finally {
    connectSpy.mockRestore();
    logSpy.mockRestore();
    if (saved === undefined) delete process.env.STELLAR_SECRET_KEY;
    else process.env.STELLAR_SECRET_KEY = saved;
  }
}

describe("job commands without an amount", () => {
  afterEach(() => vi.restoreAllMocks());

  it("jobs cancel reports success instead of treating commander's options as an amount", async () => {
    const cancelJob = vi.fn(async () => ({ hash: "h", result: undefined }));
    const output = await runCli(["jobs", "cancel", "3"], { cancelJob });
    expect(cancelJob).toHaveBeenCalledWith(3n);
    expect(output).toContain("Cancelled job #3");
  });

  it("jobs fund still parses its amount", async () => {
    const fundJob = vi.fn(async () => ({ hash: "h", result: 0n }));
    const output = await runCli(["jobs", "fund", "3", "1.5"], { fundJob });
    expect(fundJob).toHaveBeenCalledWith(3n, 15_000_000n);
    expect(output).toContain("Funded job #3");
  });
});
