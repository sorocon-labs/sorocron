/// <reference types="node" />
import { readFileSync } from "node:fs";
import { Address, contract, rpc, scValToNative, xdr } from "@stellar/stellar-sdk";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SoroCron } from "./client.js";
import { fetchEvents } from "./events.js";
import { TESTNET } from "./networks.js";
import { decodeTtlExtended } from "./ttlEvents.js";

/**
 * A `TtlExtended` event exactly as the TTL Guardian publishes it, printed
 * from the contract's test environment after
 * `extend(guarded, before + 1_000, before + 5_000)` with a TTL of 4095.
 */
const GUARDED = "CAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAD2KM";
const REAL_TOPICS = ["AAAADwAAAAx0dGxfZXh0ZW5kZWQ=", "AAAAEgAAAAEAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAQ=="];
const REAL_VALUE = "AAAAEQAAAAEAAAACAAAADwAAAAlleHRlbmRfdG8AAAAAAAADAAAjhwAAAA8AAAAJdGhyZXNob2xkAAAAAAAAAwAAE+c=";

const OTHER = "CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4";

/** A raw RPC event from the guardian, as `getEvents` returns it. */
function raw(contract: string, extendTo: number, ledger: number, name = "ttl_extended") {
  const entry = (key: string, val: number) => new xdr.ScMapEntry({ key: xdr.ScVal.scvSymbol(key), val: xdr.ScVal.scvU32(val) });
  return {
    topic: [xdr.ScVal.scvSymbol(name), Address.fromString(contract).toScVal()],
    value: xdr.ScVal.scvMap([entry("extend_to", extendTo), entry("threshold", 100)]),
    ledger,
    ledgerClosedAt: "2026-12-20T00:00:00Z",
    txHash: `tx${ledger}`,
    id: `${ledger}-0`,
  };
}

describe("decodeTtlExtended (#224)", () => {
  it("matches the event in the contract interface snapshot", () => {
    const src = readFileSync(new URL("../../../contracts/interfaces/ttl_guardian.rs", import.meta.url), "utf8");
    const match = /contractevent\(topics = \["(\w+)"\][^\]]*\]\s*#\[derive[^\]]*\]\s*pub struct TtlExtended \{([\s\S]*?)\}/.exec(src);
    expect(match, "TtlExtended is gone from contracts/interfaces/ttl_guardian.rs").not.toBeNull();
    const fields = { topics: [] as string[], data: [] as string[] };
    for (const [, topic, field] of match![2].matchAll(/(#\[topic\]\s*)?pub (\w+):/g)) (topic ? fields.topics : fields.data).push(field);
    expect(match![1]).toBe("ttl_extended");
    expect(fields, "TtlExtended's fields changed: update ttlEvents.ts").toEqual({ topics: ["contract"], data: ["threshold", "extend_to"] });
  });

  it("decodes a real event's XDR", async () => {
    const server = {
      getEvents: async () => ({
        events: [
          {
            topic: REAL_TOPICS.map((t) => xdr.ScVal.fromXDR(t, "base64")),
            value: xdr.ScVal.fromXDR(REAL_VALUE, "base64"),
            ledger: 42,
            ledgerClosedAt: "2026-12-20T05:00:00Z",
            txHash: "abc",
            id: "0042-1",
          },
        ],
        latestLedger: 42,
        cursor: "c",
      }),
    };
    const page = await fetchEvents(server as never, TESTNET.contracts.ttlGuardian, { startLedger: 1 });
    expect(decodeTtlExtended(page.events[0])).toEqual({
      type: "ttl_extended",
      contract: GUARDED,
      threshold: 5_095,
      extendTo: 9_095,
      ledger: 42,
      closedAt: "2026-12-20T05:00:00Z",
      txHash: "abc",
      id: "0042-1",
    });
  });

  it("leaves other and incomplete events undecoded", () => {
    const meta = { ledger: 1, closedAt: "", txHash: "", id: "1" };
    expect(decodeTtlExtended({ name: "job_funded", topics: [3n], data: {}, ...meta })).toBeUndefined();
    expect(decodeTtlExtended({ name: "ttl_extended", topics: [GUARDED], data: { threshold: 1 }, ...meta })).toBeUndefined();
    expect(decodeTtlExtended({ name: "ttl_extended", topics: [], data: { threshold: 1, extend_to: 2 }, ...meta })).toBeUndefined();
  });
});

describe("ttlEvents (#224)", () => {
  async function connect() {
    vi.spyOn(contract.Client, "from").mockResolvedValue({ spec: undefined } as never);
    return SoroCron.connect({ network: TESTNET });
  }

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads the guardian's events for one contract, newest first", async () => {
    const pages = [
      // The server filters by contract, but the client doesn't rely on it.
      [raw(GUARDED, 9_000, 10), raw(OTHER, 1, 11), raw(GUARDED, 9_100, 12, "something_else")],
      [raw(GUARDED, 9_200, 20)],
    ];
    const requests: any[] = [];
    vi.spyOn(rpc.Server.prototype, "getEvents").mockImplementation(async (req: any) => {
      requests.push(req);
      return { events: pages[requests.length - 1] ?? [], latestLedger: 30, cursor: `c${requests.length}` } as never;
    });

    const cron = await connect();
    const extended = await cron.ttlEvents(GUARDED, { pageSize: 3 });

    expect(extended.map((e) => [e.contract, e.extendTo, e.ledger])).toEqual([
      [GUARDED, 9_200, 20],
      [GUARDED, 9_000, 10],
    ]);
    expect(requests).toHaveLength(2);
    expect(requests[0].filters[0].contractIds).toEqual([TESTNET.contracts.ttlGuardian]);
    expect(requests[0]).toMatchObject({ startLedger: 1, limit: 3 });
    expect(requests[1]).toMatchObject({ cursor: "c1", limit: 3 });
    const [name, guarded] = requests[0].filters[0].topics[0].map((t: string) => xdr.ScVal.fromXDR(t, "base64"));
    expect(scValToNative(name)).toBe("ttl_extended");
    expect(Address.fromScVal(guarded).toString()).toBe(GUARDED);
  });

  it("keeps the newest few, and reads another guardian when asked", async () => {
    const getEvents = vi.spyOn(rpc.Server.prototype, "getEvents").mockResolvedValue({
      events: [raw(GUARDED, 1, 10), raw(GUARDED, 2, 20), raw(GUARDED, 3, 30)],
      latestLedger: 30,
      cursor: "c",
    } as never);
    const cron = await connect();
    const latest = await cron.ttlEvents(GUARDED, { limit: 1, guardian: OTHER, startLedger: 5 });
    expect(latest.map((e) => e.extendTo)).toEqual([3]);
    expect(getEvents).toHaveBeenCalledWith(expect.objectContaining({ startLedger: 5, filters: [expect.objectContaining({ contractIds: [OTHER] })] }));
  });
});
