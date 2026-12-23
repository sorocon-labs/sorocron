import "dotenv/config";
import { existsSync, readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Asset, Keypair, contract, rpc } from "@stellar/stellar-sdk";
import { LOCAL, MAINNET, SoroCron, TESTNET, type NetworkConfig, type NetworkDefaults } from "@sorocron/sdk";
import { rpcUrlsFrom } from "./endpoints.js";
import { parseAlertFormat, parseBatchSize, parseFeePercentile } from "./settings.js";

const here = dirname(fileURLToPath(import.meta.url));

export const REPO_ROOT = resolve(here, "..", "..");
export const BOT_ROOT = resolve(here, "..");
export const WASM_DIR = resolve(REPO_ROOT, "target", "wasm32v1-none", "release");

export type NetworkName = "testnet" | "mainnet" | "local";

// RPC, passphrase, explorer and Friendbot come from the SDK, so the keeper
// and SDK users cannot drift apart. Mainnet has no public RPC default: set
// STELLAR_RPC_URL to your provider.
const NETWORKS: Record<NetworkName, NetworkDefaults> = { testnet: TESTNET, mainnet: MAINNET, local: LOCAL };

export const NETWORK = (process.env.STELLAR_NETWORK ?? "testnet") as NetworkName;
if (!(NETWORK in NETWORKS)) {
  throw new Error(`STELLAR_NETWORK must be testnet, mainnet or local (got ${NETWORK})`);
}
/**
 * RPC endpoints, most preferred first: STELLAR_RPC_URLS (comma-separated)
 * when set, otherwise STELLAR_RPC_URL or the network default. The keeper
 * fails over between them; scripts use the first.
 */
export const RPC_URLS = rpcUrlsFrom(process.env.STELLAR_RPC_URLS, process.env.STELLAR_RPC_URL || NETWORKS[NETWORK].rpcUrl);
export const RPC_URL = RPC_URLS[0] ?? "";
if (!RPC_URL) throw new Error("Set STELLAR_RPC_URL (or STELLAR_RPC_URLS) for mainnet.");
export const NETWORK_PASSPHRASE = NETWORKS[NETWORK].networkPassphrase;
export const EXPLORER = NETWORKS[NETWORK].explorer;
export const FRIENDBOT_URL = process.env.FRIENDBOT_URL || NETWORKS[NETWORK].friendbot;
export const DEPLOYMENTS_FILE = resolve(REPO_ROOT, "deployments", `${NETWORK}.json`);

export function rpcServer(url: string): rpc.Server {
  return new rpc.Server(url, { allowHttp: url.startsWith("http://") });
}

export const server = rpcServer(RPC_URL);

/** The native XLM SEP-41 wrapper contract id on this network. */
export const NATIVE_TOKEN_CONTRACT_ID = Asset.native().contractId(NETWORK_PASSPHRASE);

export interface Deployment {
  network: string;
  registry: string;
  executor: string;
  ttlGuardian: string;
  counter?: string;
  flagResolver?: string;
  feeToken: string;
  admin: string;
  pendingAdmin?: string;
  deployedAt: string;
  registryVersion?: number;
  registryWasmHash?: string;
  executorWasmHash?: string;
  ttlGuardianWasmHash?: string;
  upgradedAt?: string;
}

/** Contract methods are generated at runtime from the on-chain spec. */
export type ContractMethods = Record<
  string,
  (args?: Record<string, unknown>) => Promise<contract.AssembledTransaction<any>>
>;

export function loadDeployment(): Deployment {
  if (!existsSync(DEPLOYMENTS_FILE)) {
    throw new Error(`No deployment found at ${DEPLOYMENTS_FILE}. Run \`npm run deploy\` first.`);
  }
  return JSON.parse(readFileSync(DEPLOYMENTS_FILE, "utf8")) as Deployment;
}

export function registryId(): string {
  return process.env.SOROCRON_CONTRACT_ID || loadDeployment().registry;
}

/** The SDK's view of this network and deployment, through `rpcUrl`. */
export function networkConfig(rpcUrl = RPC_URL): NetworkConfig {
  const d = existsSync(DEPLOYMENTS_FILE) ? loadDeployment() : undefined;
  return {
    name: NETWORK,
    rpcUrl,
    networkPassphrase: NETWORK_PASSPHRASE,
    explorer: EXPLORER,
    contracts: {
      registry: registryId(),
      executor: d?.executor ?? "",
      ttlGuardian: d?.ttlGuardian ?? "",
      feeToken: d?.feeToken ?? NATIVE_TOKEN_CONTRACT_ID,
      counter: d?.counter,
      flagResolver: d?.flagResolver,
    },
  };
}

/** The staked keeper: receives fees and signs `execute` authorizations. */
export function keypairFromEnv(): Keypair {
  const secret = process.env.STELLAR_SECRET_KEY;
  if (!secret) {
    throw new Error("Set STELLAR_SECRET_KEY in keeper-bot/.env (or run `npm run deploy` to generate one).");
  }
  return Keypair.fromSecret(secret);
}

/**
 * Optional channel accounts (CHANNEL_SECRET_KEYS, comma-separated) that pay
 * for and sequence transactions on the keeper's behalf, so several batches
 * can be in flight at once. Without them the keeper account does it alone.
 */
export function channelKeypairsFromEnv(): Keypair[] {
  return (process.env.CHANNEL_SECRET_KEYS ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => Keypair.fromSecret(s));
}

/**
 * An SDK client sending from `source` (default: the keeper itself). When the
 * source is a channel account, the keeper still signs its own auth entry.
 */
export function connect(keeper: Keypair, source: Keypair = keeper, rpcUrl = RPC_URL): Promise<SoroCron> {
  return SoroCron.connect({
    network: networkConfig(rpcUrl),
    publicKey: source.publicKey(),
    signTransaction: contract.basicNodeSigner(source, NETWORK_PASSPHRASE).signTransaction,
    signAuthEntry: contract.basicNodeSigner(keeper, NETWORK_PASSPHRASE).signAuthEntry,
  });
}

/** Raw generated contract client, for contracts without an SDK (deploy scripts). */
export function clientFor(contractId: string, keypair: Keypair) {
  return contract.Client.from<ContractMethods>({
    contractId,
    rpcUrl: RPC_URL,
    networkPassphrase: NETWORK_PASSPHRASE,
    publicKey: keypair.publicKey(),
    allowHttp: RPC_URL.startsWith("http://"),
    ...contract.basicNodeSigner(keypair, NETWORK_PASSPHRASE),
  });
}

/** Creates and funds the account via Friendbot if it doesn't exist yet (testnet and local only). */
export async function ensureFunded(keypair: Keypair): Promise<void> {
  try {
    await server.getAccount(keypair.publicKey());
  } catch {
    if (NETWORK === "mainnet") {
      throw new Error(`Account ${keypair.publicKey()} does not exist on mainnet. Fund it first.`);
    }
    console.log(`Funding ${keypair.publicKey()} with Friendbot...`);
    await server.fundAddress(keypair.publicKey(), FRIENDBOT_URL);
  }
}

/** Unwraps a Rust-style `Result` returned by the contract client, or passes plain values through. */
export function unwrap<T>(value: any): T {
  if (value && typeof value.isErr === "function") {
    if (value.isErr()) throw new Error(`Contract error: ${value.unwrapErr().message}`);
    return value.unwrap() as T;
  }
  return value as T;
}

export const XLM = (amount: number): bigint => BigInt(Math.round(amount * 10_000_000));

function num(name: string, fallback: number): number {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  const value = Number(raw);
  if (!Number.isFinite(value)) throw new Error(`${name} must be a number (got ${raw})`);
  return value;
}

/** A non-negative whole number of stroops from the environment. */
export function stroops(name: string, fallback: bigint): bigint {
  const raw = process.env[name];
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw)) {
    throw new Error(`${name} must be a whole number of stroops (got ${raw})`);
  }
  return BigInt(raw);
}

/** Keeper node settings from the environment; see .env.example. */
export const settings = {
  pollIntervalMs: num("POLL_INTERVAL_MS", 10_000),
  minBalanceXlm: num("MIN_BALANCE_XLM", 5),
  minProfitStroops: stroops("MIN_PROFIT_STROOPS", 0n),
  /** Jobs per execute_batch transaction (registry maximum 20). */
  batchSize: parseBatchSize(process.env.BATCH_SIZE),
  metricsPort: num("METRICS_PORT", 0),
  /** Inclusion fee percentile to bid: p10 … p99 of recent Soroban fees. */
  feePercentile: parseFeePercentile(process.env.FEE_PERCENTILE),
  /** Never bid more than this inclusion fee, in stroops. */
  maxInclusionFee: num("MAX_INCLUSION_FEE", 100_000),
  /** Reload every job from scratch every N ticks, as a safety net for the event index. */
  resyncEveryTicks: num("RESYNC_EVERY_TICKS", 360),
  alertWebhookUrl: process.env.ALERT_WEBHOOK_URL ?? "",
  alertFormat: parseAlertFormat(process.env.ALERT_FORMAT),
  alertCooldownMs: num("ALERT_COOLDOWN_MS", 3_600_000),
  /**
   * When jobs pay in a token other than XLM, skip batches whose network cost
   * per job is above this, in stroops (default 1 XLM). 0 sends any batch.
   */
  maxCostPerJob: BigInt(num("MAX_COST_PER_JOB_STROOPS", 10_000_000)),
  /** Restore archived state for jobs when the restore's resource fee is at most this. 0 turns restores off. */
  maxRestoreFee: BigInt(num("MAX_RESTORE_FEE_STROOPS", 0)),
  /** Largest loss accepted, once per interval, for the registry's periodic TTL rent (2 XLM). 0 turns it off. */
  maxRentSubsidyStroops: stroops("MAX_RENT_SUBSIDY_STROOPS", 20_000_000n),
  /** Minimum seconds between TTL rent subsidies. */
  rentSubsidyIntervalSeconds: BigInt(num("RENT_SUBSIDY_INTERVAL_SECONDS", 86_400)),
  /** Stake to hold: the keeper stakes up to this whenever it holds less. 0 turns top-ups off. */
  topUpStakeTo: XLM(num("TOPUP_STAKE_TO_XLM", 0)),
};
