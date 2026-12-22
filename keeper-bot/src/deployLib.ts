import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { StrKey } from "@stellar/stellar-sdk";
import { parseAmount } from "@sorocron/sdk";
import type { Deployment } from "./config.js";

export const PRODUCTION_WASMS = [
  "sorocron_registry.wasm",
  "sorocron_executor.wasm",
  "sorocron_ttl_guardian.wasm",
] as const;

export type ProductionWasmName = (typeof PRODUCTION_WASMS)[number];

export interface VerifiedWasm {
  file: ProductionWasmName;
  path: string;
  sha256: string;
  bytes: Buffer;
}

export interface ProductionOptionsInput {
  admin?: string;
  minStakeXlm?: string;
  unbondingPeriodSeconds?: string;
  unbondingEpochSeconds?: string;
  upgradeDelaySeconds?: string;
  protocolFeeBps?: string;
  treasury?: string;
  keeperWindowsSeconds?: string;
}

export interface ValidatedProductionOptions {
  admin: string;
  minStake: bigint;
  unbondingPeriod: bigint;
  unbondingEpoch: bigint;
  upgradeDelay?: bigint;
  protocolFeeBps: number;
  treasury?: string;
  keeperWindows: bigint;
}

const MAX_BPS = 1_000;
const MAX_GRACE_PERIOD = 86_400n;
const MAX_UNBONDING_EPOCH = 30n * 86_400n;

export function confirmationPhrase(network: string): string {
  return `deploy ${network}`;
}

/**
 * Parses a standard `sha256sum` file (`<hex>  <filename>` or `<hex> *<filename>`).
 * Normalizes leading `./` on filenames and rejects malformed lines or conflicting duplicates.
 */
export function parseSha256Sums(content: string): Map<string, string> {
  const sums = new Map<string, string>();
  for (const [index, rawLine] of content.split(/\r?\n/).entries()) {
    const line = rawLine.trim();
    if (!line || line.startsWith("#")) continue;
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line);
    if (!match) {
      throw new Error(`Malformed SHA256SUMS line ${index + 1}: "${rawLine}"`);
    }
    const hash = match[1].toLowerCase();
    const file = match[2].trim().replace(/^\.\//, "");
    const existing = sums.get(file);
    if (existing !== undefined && existing !== hash) {
      throw new Error(`Conflicting SHA256SUMS entries for ${file}`);
    }
    sums.set(file, hash);
  }
  return sums;
}

/**
 * Verifies every required release WASM on disk against `SHA256SUMS` before any
 * transaction is built or submitted.
 */
export function verifyReleaseWasms(
  wasmDir: string,
  sha256SumsPath: string,
  files: readonly ProductionWasmName[] = PRODUCTION_WASMS,
): VerifiedWasm[] {
  if (!existsSync(sha256SumsPath)) {
    throw new Error(`SHA256SUMS not found at ${sha256SumsPath}. Download the release checksums first.`);
  }
  const sums = parseSha256Sums(readFileSync(sha256SumsPath, "utf8"));
  const verified: VerifiedWasm[] = [];

  for (const file of files) {
    const expected = sums.get(file);
    if (!expected) {
      throw new Error(`${file} is missing from ${sha256SumsPath}`);
    }
    const path = resolve(wasmDir, file);
    if (!existsSync(path)) {
      throw new Error(`${path} not found`);
    }
    const bytes = readFileSync(path);
    const actual = createHash("sha256").update(bytes).digest("hex");
    if (actual !== expected) {
      throw new Error(`SHA-256 mismatch for ${file}: expected ${expected}, got ${actual}`);
    }
    verified.push({ file, path, sha256: actual, bytes });
  }

  return verified;
}

function parseWholeBigInt(raw: string, label: string): bigint {
  if (!/^\d+$/.test(raw.trim())) {
    throw new Error(`${label} must be a non-negative integer (got "${raw}")`);
  }
  return BigInt(raw.trim());
}

export function validateProductionOptions(input: ProductionOptionsInput): ValidatedProductionOptions {
  const admin = input.admin?.trim() ?? "";
  if (!StrKey.isValidEd25519PublicKey(admin)) {
    throw new Error(`--admin must be a valid Stellar account public key (G...), got "${admin}"`);
  }

  const minStake = parseAmount(input.minStakeXlm ?? "100");
  if (minStake <= 0n) {
    throw new Error("--min-stake must be greater than 0 XLM for a production deployment");
  }

  const unbondingPeriod = parseWholeBigInt(input.unbondingPeriodSeconds ?? "86400", "--unbonding-period");
  if (unbondingPeriod <= 0n) {
    throw new Error("--unbonding-period must be greater than 0 seconds for a production deployment");
  }

  const unbondingEpoch = parseWholeBigInt(input.unbondingEpochSeconds ?? "0", "--unbonding-epoch");
  if (unbondingEpoch > MAX_UNBONDING_EPOCH) {
    throw new Error(`--unbonding-epoch cannot exceed ${MAX_UNBONDING_EPOCH} seconds (30 days)`);
  }

  let upgradeDelay: bigint | undefined;
  if (input.upgradeDelaySeconds !== undefined && input.upgradeDelaySeconds !== "") {
    upgradeDelay = parseWholeBigInt(input.upgradeDelaySeconds, "--upgrade-delay");
    const minDelay = unbondingPeriod + unbondingEpoch;
    if (upgradeDelay < minDelay) {
      throw new Error(`--upgrade-delay (${upgradeDelay}s) must be at least unbonding_period + unbonding_epoch (${minDelay}s)`);
    }
  }

  const feeRaw = input.protocolFeeBps ?? "0";
  if (!/^\d+$/.test(feeRaw.trim())) {
    throw new Error(`--protocol-fee-bps must be an integer between 0 and ${MAX_BPS} (got "${feeRaw}")`);
  }
  const protocolFeeBps = Number(feeRaw.trim());
  if (protocolFeeBps < 0 || protocolFeeBps > MAX_BPS) {
    throw new Error(`--protocol-fee-bps must be between 0 and ${MAX_BPS} (got ${protocolFeeBps})`);
  }

  const treasury = input.treasury?.trim() || undefined;
  if (protocolFeeBps > 0 && !treasury) {
    throw new Error("--treasury is required when --protocol-fee-bps is greater than 0");
  }
  if (treasury && !StrKey.isValidEd25519PublicKey(treasury) && !StrKey.isValidContract(treasury)) {
    throw new Error(`--treasury must be a valid Stellar account (G...) or contract (C...) address, got "${treasury}"`);
  }

  const keeperWindows = parseWholeBigInt(input.keeperWindowsSeconds ?? "0", "--windows");
  if (keeperWindows > MAX_GRACE_PERIOD) {
    throw new Error(`--windows cannot exceed ${MAX_GRACE_PERIOD} seconds (24 hours)`);
  }

  return {
    admin,
    minStake,
    unbondingPeriod,
    unbondingEpoch,
    upgradeDelay,
    protocolFeeBps,
    treasury,
    keeperWindows,
  };
}

export function buildDeploymentRecord(params: {
  network: string;
  registry: string;
  executor: string;
  ttlGuardian: string;
  feeToken: string;
  admin: string;
  pendingAdmin?: string;
  registryVersion?: number;
  registryWasmHash: string;
  executorWasmHash: string;
  ttlGuardianWasmHash: string;
  deployedAt?: string;
}): Deployment {
  return {
    network: params.network,
    registry: params.registry,
    executor: params.executor,
    ttlGuardian: params.ttlGuardian,
    feeToken: params.feeToken,
    admin: params.admin,
    ...(params.pendingAdmin ? { pendingAdmin: params.pendingAdmin } : {}),
    deployedAt: params.deployedAt ?? new Date().toISOString(),
    ...(params.registryVersion !== undefined ? { registryVersion: params.registryVersion } : {}),
    registryWasmHash: params.registryWasmHash,
    executorWasmHash: params.executorWasmHash,
    ttlGuardianWasmHash: params.ttlGuardianWasmHash,
  };
}
