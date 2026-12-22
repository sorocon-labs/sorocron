import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { Keypair } from "@stellar/stellar-sdk";
import {
  PRODUCTION_WASMS,
  buildDeploymentRecord,
  confirmationPhrase,
  parseSha256Sums,
  validateProductionOptions,
  verifyReleaseWasms,
} from "./deployLib.js";

const dirs: string[] = [];

function makeTempDir() {
  const dir = mkdtempSync(join(tmpdir(), "sorocron-deploy-test-"));
  dirs.push(dir);
  return dir;
}

function sha256(buf: Buffer): string {
  return createHash("sha256").update(buf).digest("hex");
}

afterEach(() => {
  while (dirs.length > 0) {
    rmSync(dirs.pop()!, { recursive: true, force: true });
  }
});

describe("SHA256SUMS verification (#121)", () => {
  it("parses standard sha256sum output including ./ prefixes and binary markers", () => {
    const a = "a".repeat(64);
    const b = "b".repeat(64);
    const c = "c".repeat(64);
    const parsed = parseSha256Sums([
      "# release checksums",
      `${a}  sorocron_registry.wasm`,
      `${b} *./sorocron_executor.wasm`,
      `${c.toUpperCase()}  sorocron_ttl_guardian.wasm`,
      "",
    ].join("\n"));

    expect(parsed.get("sorocron_registry.wasm")).toBe(a);
    expect(parsed.get("sorocron_executor.wasm")).toBe(b);
    expect(parsed.get("sorocron_ttl_guardian.wasm")).toBe(c);
  });

  it("rejects malformed lines and conflicting duplicates", () => {
    expect(() => parseSha256Sums("not-a-hash  sorocron_registry.wasm")).toThrow(/Malformed/);
    expect(() =>
      parseSha256Sums(`${"a".repeat(64)}  sorocron_registry.wasm\n${"b".repeat(64)}  sorocron_registry.wasm`),
    ).toThrow(/Conflicting/);
  });

  it("verifies all three production WASMs against SHA256SUMS", () => {
    const dir = makeTempDir();
    const lines: string[] = [];
    for (const file of PRODUCTION_WASMS) {
      const content = Buffer.from(`wasm:${file}`);
      writeFileSync(join(dir, file), content);
      lines.push(`${sha256(content)}  ${file}`);
    }
    const sumsPath = join(dir, "SHA256SUMS");
    writeFileSync(sumsPath, lines.join("\n"));

    const verified = verifyReleaseWasms(dir, sumsPath);
    expect(verified.map((v) => v.file)).toEqual([...PRODUCTION_WASMS]);
    expect(verified[0].sha256).toBe(sha256(Buffer.from("wasm:sorocron_registry.wasm")));
  });

  it("fails before deploying when a WASM hash mismatches or is missing", () => {
    const dir = makeTempDir();
    const lines: string[] = [];
    for (const file of PRODUCTION_WASMS) {
      const content = Buffer.from(`wasm:${file}`);
      writeFileSync(join(dir, file), content);
      lines.push(`${sha256(content)}  ${file}`);
    }
    const sumsPath = join(dir, "SHA256SUMS");
    writeFileSync(sumsPath, lines.join("\n"));

    // Tamper with registry WASM
    writeFileSync(join(dir, "sorocron_registry.wasm"), Buffer.from("tampered"));
    expect(() => verifyReleaseWasms(dir, sumsPath)).toThrow(/SHA-256 mismatch for sorocron_registry\.wasm/);

    // Missing SHA256SUMS
    expect(() => verifyReleaseWasms(dir, join(dir, "NOPE"))).toThrow(/SHA256SUMS not found/);
  });
});

describe("production options and deployment record (#121)", () => {
  const admin = Keypair.random().publicKey();
  const treasury = Keypair.random().publicKey();

  it("validates valid production options", () => {
    const cfg = validateProductionOptions({
      admin,
      minStakeXlm: "250",
      unbondingPeriodSeconds: "86400",
      unbondingEpochSeconds: "86400",
      upgradeDelaySeconds: "172800",
      protocolFeeBps: "250",
      treasury,
      keeperWindowsSeconds: "30",
    });

    expect(cfg).toEqual({
      admin,
      minStake: 2_500_000_000n,
      unbondingPeriod: 86_400n,
      unbondingEpoch: 86_400n,
      upgradeDelay: 172_800n,
      protocolFeeBps: 250,
      treasury,
      keeperWindows: 30n,
    });
  });

  it("rejects invalid admin, missing treasury, or unsafe limits", () => {
    expect(() => validateProductionOptions({ admin: "bad" })).toThrow(/valid Stellar account/);
    expect(() => validateProductionOptions({ admin, minStakeXlm: "0" })).toThrow(/min-stake/);
    expect(() => validateProductionOptions({ admin, unbondingPeriodSeconds: "0" })).toThrow(/unbonding-period/);
    expect(() => validateProductionOptions({ admin, protocolFeeBps: "250" })).toThrow(/--treasury is required/);
    expect(() => validateProductionOptions({ admin, protocolFeeBps: "1001", treasury })).toThrow(/0 and 1000/);
    expect(() => validateProductionOptions({ admin, keeperWindowsSeconds: "86401" })).toThrow(/24 hours/);
    expect(() =>
      validateProductionOptions({
        admin,
        unbondingPeriodSeconds: "86400",
        unbondingEpochSeconds: "86400",
        upgradeDelaySeconds: "100000",
      }),
    ).toThrow(/at least unbonding_period \+ unbonding_epoch/);
  });

  it("builds confirmation phrases and deployment records", () => {
    expect(confirmationPhrase("mainnet")).toBe("deploy mainnet");
    expect(confirmationPhrase("testnet")).toBe("deploy testnet");

    const record = buildDeploymentRecord({
      network: "mainnet",
      registry: "CREG",
      executor: "CEXE",
      ttlGuardian: "CTTL",
      feeToken: "CFEE",
      admin,
      registryVersion: 7,
      registryWasmHash: "11".repeat(32),
      executorWasmHash: "22".repeat(32),
      ttlGuardianWasmHash: "33".repeat(32),
      deployedAt: "2026-12-21T00:00:00.000Z",
    });

    expect(record).toEqual({
      network: "mainnet",
      registry: "CREG",
      executor: "CEXE",
      ttlGuardian: "CTTL",
      feeToken: "CFEE",
      admin,
      deployedAt: "2026-12-21T00:00:00.000Z",
      registryVersion: 7,
      registryWasmHash: "11".repeat(32),
      executorWasmHash: "22".repeat(32),
      ttlGuardianWasmHash: "33".repeat(32),
    });
  });
});
