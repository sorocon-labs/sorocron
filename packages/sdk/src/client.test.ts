import { contract } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SoroCron } from "./client.js";
import { TESTNET } from "./networks.js";

describe("jobsByOwner", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("uses the registry page limit until a short page is returned", async () => {
    const page = vi.fn(async ({ start }: { start: number }) => ({
      result: start < 4 ? [BigInt(start), BigInt(start + 1)] : [],
    }));
    const client = {
      spec: undefined,
      limits: async () => ({ result: { max_get_jobs_limit: 2 } }),
      jobs_by_owner_page: page,
    };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);

    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.jobsByOwner("GOWNER")).toEqual([0n, 1n, 2n, 3n]);
    expect(page).toHaveBeenCalledTimes(3);
    expect(page).toHaveBeenNthCalledWith(1, { owner: "GOWNER", start: 0, limit: 2 });
    expect(page).toHaveBeenNthCalledWith(2, { owner: "GOWNER", start: 2, limit: 2 });
    expect(page).toHaveBeenNthCalledWith(3, { owner: "GOWNER", start: 4, limit: 2 });
  });

  it("falls back to the compatibility view on older registries", async () => {
    const jobsByOwner = vi.fn(async () => ({ result: [4n, 9n] }));
    const client = { spec: undefined, jobs_by_owner: jobsByOwner };
    vi.spyOn(contract.Client, "from").mockResolvedValue(client as never);

    const cron = await SoroCron.connect({ network: TESTNET });
    expect(await cron.jobsByOwner("GOWNER")).toEqual([4n, 9n]);
    expect(jobsByOwner).toHaveBeenCalledWith({ owner: "GOWNER" });
  });
});
