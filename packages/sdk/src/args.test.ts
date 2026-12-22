import { describe, expect, it } from "vitest";
import { Address, scValToNative, StrKey, xdr } from "@stellar/stellar-sdk";
import {
  arg,
  LEDGERS_PER_DAY,
  parseArg,
  ttlGuardianArgs,
  ttlGuardianManyArgs,
  type ArgType,
} from "./args.js";

const CONTRACT = "CBYUUVNSCHQ7Q4X5XCPOP76UBDEXA6LO54F27LLXAZH5VMNXIN73MB7W";
const ACCOUNT = StrKey.encodeEd25519PublicKey(Buffer.alloc(32, 7));

/** The ScVal's type name, such as "scvU32". */
const kind = (v: xdr.ScVal) => v.type;

describe("parseArg", () => {
  // Every ArgType, with the ScVal type it must produce and the native value it decodes to.
  const cases: [ArgType, string, string, unknown][] = [
    ["u32", "7", "scvU32", 7],
    ["i32", "-7", "scvI32", -7],
    ["u64", "18446744073709551615", "scvU64", 18_446_744_073_709_551_615n],
    ["i64", "-9223372036854775808", "scvI64", -9_223_372_036_854_775_808n],
    ["u128", "340282366920938463463374607431768211455", "scvU128", 2n ** 128n - 1n],
    ["i128", "-170141183460469231731687303715884105728", "scvI128", -(2n ** 127n)],
    ["bool", "true", "scvBool", true],
    ["symbol", "hello_1", "scvSymbol", "hello_1"],
    ["string", "any text: even colons", "scvString", "any text: even colons"],
    ["address", CONTRACT, "scvAddress", CONTRACT],
    ["bytes", "deadBEEF", "scvBytes", Uint8Array.from([0xde, 0xad, 0xbe, 0xef])],
  ];

  it("covers every ArgType", () => {
    expect(cases.map(([t]) => t).sort()).toEqual(Object.keys(arg).sort());
  });

  it.each(cases)("encodes %s:%s", (type, raw, scType, native) => {
    const v = parseArg(type, raw);
    expect(kind(v)).toBe(scType);
    expect(scValToNative(v)).toEqual(native);
  });

  it("matches the arg builders", () => {
    expect(parseArg("u64", "5").toXDR("base64")).toBe(arg.u64(5).toXDR("base64"));
    expect(parseArg("address", ACCOUNT).toXDR("base64")).toBe(arg.address(ACCOUNT).toXDR("base64"));
  });

  it("trims surrounding spaces", () => {
    expect(scValToNative(parseArg("u32", " 42 "))).toBe(42);
    expect(scValToNative(parseArg("bool", " false "))).toBe(false);
    expect(scValToNative(parseArg("symbol", " go "))).toBe("go");
  });

  it("encodes empty bytes", () => {
    expect(scValToNative(parseArg("bytes", ""))).toEqual(new Uint8Array(0));
  });

  it("keeps u64 and u32 distinct on-chain", () => {
    expect(kind(parseArg("u32", "1"))).not.toBe(kind(parseArg("u64", "1")));
  });

  describe("rejects invalid input with a readable error", () => {
    it.each([
      ["u32", "1.5", 'u32 needs an integer, got "1.5"'],
      ["i32", "seven", 'i32 needs an integer, got "seven"'],
      ["u64", "", 'u64 needs an integer, got ""'],
      ["i64", "1e3", 'i64 needs an integer, got "1e3"'],
      ["u128", "0x10", 'u128 needs an integer, got "0x10"'],
      ["i128", "1_000", 'i128 needs an integer, got "1_000"'],
      ["bool", "yes", 'bool must be true or false, got "yes"'],
      ["bool", "TRUE", 'bool must be true or false, got "TRUE"'],
      ["bytes", "abc", 'bytes must be hex, got "abc"'],
      ["bytes", "0xdead", 'bytes must be hex, got "0xdead"'],
      ["bytes", "zz", 'bytes must be hex, got "zz"'],
    ] as [ArgType, string, string][])("%s:%s", (type, raw, message) => {
      expect(() => parseArg(type, raw)).toThrow(message);
    });

    it("rejects out-of-range integers", () => {
      expect(() => parseArg("u32", "-1")).toThrow();
      expect(() => parseArg("u32", "4294967296")).toThrow();
      expect(() => parseArg("u64", "-1")).toThrow();
      expect(() => parseArg("i128", (2n ** 127n).toString())).toThrow();
    });

    it("rejects an invalid address", () => {
      expect(() => parseArg("address", "not-an-address")).toThrow();
      expect(() => parseArg("address", CONTRACT.slice(0, -1))).toThrow();
    });
  });
});

describe("ttlGuardianArgs", () => {
  it("defaults to extending to 90 days below 60", () => {
    const args = ttlGuardianArgs(CONTRACT);
    expect(args.map(kind)).toEqual(["scvAddress", "scvU32", "scvU32"]);
    expect(Address.fromScVal(args[0]).toString()).toBe(CONTRACT);
    expect(scValToNative(args[1])).toBe(60 * LEDGERS_PER_DAY);
    expect(scValToNative(args[2])).toBe(90 * LEDGERS_PER_DAY);
  });

  it("takes custom thresholds in days", () => {
    const args = ttlGuardianArgs(CONTRACT, 7, 30);
    expect(scValToNative(args[1])).toBe(7 * 17_280);
    expect(scValToNative(args[2])).toBe(30 * 17_280);
  });

  it("rejects a contract that is not an address", () => {
    expect(() => ttlGuardianArgs("nope")).toThrow();
  });
});

describe("ttlGuardianManyArgs", () => {
  it("encodes a vector of addresses and defaults to 60/90 days", () => {
    const args = ttlGuardianManyArgs([CONTRACT, ACCOUNT]);
    expect(args.map(kind)).toEqual(["scvVec", "scvU32", "scvU32"]);
    expect(scValToNative(args[0])).toEqual([CONTRACT, ACCOUNT]);
    expect(scValToNative(args[1])).toBe(60 * LEDGERS_PER_DAY);
    expect(scValToNative(args[2])).toBe(90 * LEDGERS_PER_DAY);
  });

  it("takes custom thresholds in days", () => {
    const args = ttlGuardianManyArgs([CONTRACT], 7, 30);
    expect(scValToNative(args[1])).toBe(7 * LEDGERS_PER_DAY);
    expect(scValToNative(args[2])).toBe(30 * LEDGERS_PER_DAY);
  });

  it("rejects empty and oversized contract lists", () => {
    expect(() => ttlGuardianManyArgs([])).toThrow("1 to 20 addresses");
    expect(() => ttlGuardianManyArgs(Array.from({ length: 21 }, () => CONTRACT))).toThrow(
      "1 to 20 addresses",
    );
  });

  it("rejects duplicate addresses", () => {
    expect(() => ttlGuardianManyArgs([CONTRACT, CONTRACT])).toThrow("unique addresses");
  });

  it("rejects a threshold greater than the target", () => {
    expect(() => ttlGuardianManyArgs([CONTRACT], 91, 90)).toThrow(
      "thresholdDays must not exceed extendToDays",
    );
  });

  it("rejects invalid addresses", () => {
    expect(() => ttlGuardianManyArgs(["nope"])).toThrow();
  });
});
