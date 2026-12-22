/**
 * Deploys SoroCron contracts.
 *
 * Dev mode (default on testnet or local):
 *   stellar contract build   (from the repo root)
 *   npm run deploy           (from keeper-bot/)
 *
 * Production / mainnet mode (also runnable on testnet with `--production` to rehearse):
 *   STELLAR_NETWORK=mainnet STELLAR_RPC_URL=https://... STELLAR_SECRET_KEY=S... \
 *     npm run deploy -w sorocron-keeper-bot -- \
 *       --wasm-dir /path/to/release --admin G_MULTISIG... \
 *       --min-stake 100 --unbonding-period 86400 --protocol-fee-bps 250 --treasury G_TREASURY...
 */
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { createInterface } from "node:readline/promises";
import { Command } from "commander";
import {
  Asset,
  BASE_FEE,
  Keypair,
  Operation,
  TransactionBuilder,
  contract,
  rpc,
  xdr,
  type Transaction,
} from "@stellar/stellar-sdk";
import { SoroCron, formatAmount } from "@sorocron/sdk";
import {
  BOT_ROOT,
  DEPLOYMENTS_FILE,
  EXPLORER,
  NETWORK,
  NETWORK_PASSPHRASE,
  RPC_URL,
  WASM_DIR,
  XLM,
  clientFor,
  ensureFunded,
  server,
  unwrap,
  type Deployment,
} from "./config.js";
import {
  buildDeploymentRecord,
  confirmationPhrase,
  validateProductionOptions,
  verifyReleaseWasms,
  type ProductionWasmName,
} from "./deployLib.js";

const DEV_MIN_STAKE = XLM(1);
// The end-to-end CI job shortens this so it can test withdrawing stake.
const DEV_UNBONDING_PERIOD_SECONDS = BigInt(process.env.UNBONDING_PERIOD_SECONDS || 3_600);

async function uploadWasmBytes(keypair: Keypair, file: string, wasm: Buffer): Promise<string> {
  const hash = createHash("sha256").update(wasm).digest("hex");
  await submit(keypair, Operation.uploadContractWasm({ wasm }), `Uploading ${file}`);
  console.log(`  uploaded ${file} (${hash.slice(0, 12)}...)`);
  return hash;
}

async function uploadWasm(keypair: Keypair, file: string): Promise<string> {
  const path = resolve(WASM_DIR, file);
  if (!existsSync(path)) {
    throw new Error(`${path} not found. Run \`stellar contract build\` in the repo root.`);
  }
  return uploadWasmBytes(keypair, file, readFileSync(path));
}

/** Simulates, signs and sends a single operation, waiting for it to apply. */
async function submit(keypair: Keypair, op: xdr.Operation, what: string): Promise<string> {
  const account = await server.getAccount(keypair.publicKey());
  const tx: Transaction = new TransactionBuilder(account, { fee: BASE_FEE, networkPassphrase: NETWORK_PASSPHRASE })
    .addOperation(op)
    .setTimeout(60)
    .build();
  const prepared = await server.prepareTransaction(tx);
  prepared.sign(keypair);

  const sent = await server.sendTransaction(prepared);
  if (sent.status === "ERROR") {
    throw new Error(`${what} failed: ${JSON.stringify(sent.errorResult)}`);
  }
  const final = await server.pollTransaction(sent.hash, { attempts: 30 });
  if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
    throw new Error(`${what} failed with status ${final.status}`);
  }
  return sent.hash;
}

/**
 * Testnet and mainnet already have the native XLM token contract; a fresh
 * local network doesn't, so deploy it before the registry needs it.
 */
async function ensureNativeToken(keypair: Keypair, feeToken: string): Promise<void> {
  const hasNativeToken = async (): Promise<boolean> => {
    try {
      await server.getContractData(feeToken, xdr.ScVal.scvLedgerKeyContractInstance(), rpc.Durability.Persistent);
      return true;
    } catch {
      return false;
    }
  };

  if (await hasNativeToken()) return;

  console.log("Deploying the native XLM token contract...");
  try {
    await submit(keypair, Operation.createStellarAssetContract({ asset: Asset.native() }), "Deploying the XLM token");
  } catch (error) {
    if (!(await hasNativeToken())) throw error;
  }
}

async function deploy(keypair: Keypair, wasmHash: string, args: Record<string, unknown> | null): Promise<string> {
  const tx = await contract.Client.deploy(args, {
    wasmHash,
    format: "hex",
    rpcUrl: RPC_URL,
    allowHttp: RPC_URL.startsWith("http://"),
    networkPassphrase: NETWORK_PASSPHRASE,
    publicKey: keypair.publicKey(),
    ...contract.basicNodeSigner(keypair, NETWORK_PASSPHRASE),
  });
  const { result } = await tx.signAndSend();
  return result.options.contractId;
}

async function verifyOnChainWasmHash(contractId: string, expectedSha256: string, label: string): Promise<void> {
  const wasm = await server.getContractWasmByContractId(contractId);
  const actual = createHash("sha256").update(wasm).digest("hex");
  if (actual !== expectedSha256) {
    throw new Error(`On-chain code hash mismatch for ${label} (${contractId}): expected ${expectedSha256}, got ${actual}`);
  }
}

/**
 * Saves the deployment's settings to keeper-bot/.env, unless one already
 * exists: an existing .env (perhaps holding a key for another network) is
 * never overwritten, and the settings go to .env.<network> instead.
 */
function writeEnv(secret: string, registry: string): string {
  const lines = [
    "# Generated by `npm run deploy`. Never commit this file.",
    `STELLAR_SECRET_KEY=${secret}`,
    `STELLAR_NETWORK=${NETWORK}`,
    `STELLAR_RPC_URL=${RPC_URL}`,
    `SOROCRON_CONTRACT_ID=${registry}`,
    "POLL_INTERVAL_MS=10000",
    "",
  ];
  const envPath = resolve(BOT_ROOT, ".env");
  const path = existsSync(envPath) ? resolve(BOT_ROOT, `.env.${NETWORK}`) : envPath;
  writeFileSync(path, lines.join("\n"));
  return path;
}

async function askConfirmation(network: string, supplied?: string): Promise<void> {
  const expected = confirmationPhrase(network);
  if (supplied !== undefined) {
    if (supplied !== expected) {
      throw new Error(`Confirmation failed: expected "${expected}", got "${supplied}".`);
    }
    return;
  }
  if (!process.stdin.isTTY) {
    throw new Error(
      `Refusing non-interactive ${network} deploy without explicit confirmation (type "${expected}" interactively or pass --confirm "${expected}").`,
    );
  }
  const rl = createInterface({ input: process.stdin, output: process.stdout });
  try {
    const answer = await rl.question(`\nType "${expected}" to proceed: `);
    if (answer.trim() !== expected) {
      throw new Error("Deployment aborted.");
    }
  } finally {
    rl.close();
  }
}

interface DeployCliOpts {
  production?: boolean;
  wasmDir?: string;
  sha256sums?: string;
  admin?: string;
  minStake?: string;
  unbondingPeriod?: string;
  unbondingEpoch?: string;
  upgradeDelay?: string;
  protocolFeeBps?: string;
  treasury?: string;
  windows?: string;
  acceptSigner?: string[];
  out?: string;
  confirm?: string;
}

async function runProductionDeploy(opts: DeployCliOpts) {
  if (!process.env.STELLAR_SECRET_KEY) {
    throw new Error("STELLAR_SECRET_KEY must be set to a funded deployer key for production/mainnet deployments.");
  }
  const keypair = Keypair.fromSecret(process.env.STELLAR_SECRET_KEY);
  await ensureFunded(keypair);
  const deployer = keypair.publicKey();
  const feeToken = Asset.native().contractId(NETWORK_PASSPHRASE);

  const wasmDir = resolve(opts.wasmDir ?? process.env.WASM_DIR ?? WASM_DIR);
  const sha256SumsPath = resolve(opts.sha256sums ?? process.env.SHA256SUMS_FILE ?? resolve(wasmDir, "SHA256SUMS"));
  const verified = verifyReleaseWasms(wasmDir, sha256SumsPath);
  const wasmByName = Object.fromEntries(verified.map((w) => [w.file, w])) as Record<ProductionWasmName, (typeof verified)[number]>;

  const cfg = validateProductionOptions({
    admin: opts.admin ?? process.env.ADMIN_ADDRESS,
    minStakeXlm: opts.minStake ?? process.env.MIN_STAKE_XLM,
    unbondingPeriodSeconds: opts.unbondingPeriod ?? process.env.UNBONDING_PERIOD_SECONDS,
    unbondingEpochSeconds: opts.unbondingEpoch ?? process.env.UNBONDING_EPOCH_SECONDS,
    upgradeDelaySeconds: opts.upgradeDelay ?? process.env.UPGRADE_DELAY_SECONDS,
    protocolFeeBps: opts.protocolFeeBps ?? process.env.PROTOCOL_FEE_BPS,
    treasury: opts.treasury ?? process.env.TREASURY_ADDRESS,
    keeperWindowsSeconds: opts.windows ?? process.env.KEEPER_WINDOWS_SECONDS,
  });

  const acceptSignerSecrets = [
    ...(opts.acceptSigner ?? []),
    ...(process.env.MULTISIG_SIGNER_SECRETS ?? "")
      .split(",")
      .map((s) => s.trim())
      .filter(Boolean),
  ];
  const acceptSigners = acceptSignerSecrets.map((s) => Keypair.fromSecret(s));
  const outFile = resolve(opts.out ?? DEPLOYMENTS_FILE);

  console.log(`\n=== SoroCron ${NETWORK.toUpperCase()} Production Deployment ===`);
  if (NETWORK === "mainnet") {
    console.log("WARNING: Deploying to Stellar PUBLIC MAINNET with real assets.");
  }
  console.log(`Network:           ${NETWORK} (${RPC_URL})`);
  console.log(`Deployer:          ${deployer}`);
  console.log(`Multisig admin:    ${cfg.admin}`);
  console.log(`Fee / stake token: ${feeToken}`);
  console.log(`Min stake:         ${formatAmount(cfg.minStake)} XLM (${cfg.minStake} stroops)`);
  console.log(`Unbonding period:  ${cfg.unbondingPeriod}s`);
  console.log(`Unbonding epoch:   ${cfg.unbondingEpoch}s`);
  console.log(`Upgrade delay:     ${cfg.upgradeDelay !== undefined ? `${cfg.upgradeDelay}s` : "contract default"}`);
  console.log(`Protocol fee:      ${cfg.protocolFeeBps} bps${cfg.treasury ? ` -> ${cfg.treasury}` : ""}`);
  console.log(`Keeper windows:    ${cfg.keeperWindows}s`);
  console.log(`Output file:       ${outFile}`);
  console.log(`SHA256SUMS:        ${sha256SumsPath}`);
  for (const w of verified) {
    console.log(`  ${w.file.padEnd(28)} ${w.sha256}`);
  }

  await askConfirmation(NETWORK, opts.confirm);
  // Nothing is sent before the operator confirms.
  await ensureNativeToken(keypair, feeToken);

  console.log("\nUploading verified WASMs...");
  const registryHash = await uploadWasmBytes(keypair, "sorocron_registry.wasm", wasmByName["sorocron_registry.wasm"].bytes);
  const executorHash = await uploadWasmBytes(keypair, "sorocron_executor.wasm", wasmByName["sorocron_executor.wasm"].bytes);
  const guardianHash = await uploadWasmBytes(keypair, "sorocron_ttl_guardian.wasm", wasmByName["sorocron_ttl_guardian.wasm"].bytes);

  console.log("Deploying contracts...");
  const registry = await deploy(keypair, registryHash, {
    admin: deployer,
    fee_token: feeToken,
    stake_token: feeToken,
    min_stake: cfg.minStake,
    unbonding_period: cfg.unbondingPeriod,
  });
  console.log(`  registry       ${registry}`);

  const executor = await deploy(keypair, executorHash, { registry });
  console.log(`  executor       ${executor}`);

  const registryClient = await clientFor(registry, keypair);
  unwrap((await (await registryClient.set_executor({ executor })).signAndSend()).result);
  console.log("  executor connected to registry");

  const ttlGuardian = await deploy(keypair, guardianHash, null);
  console.log(`  ttl-guardian   ${ttlGuardian}`);

  const version = Number(unwrap((await registryClient.version()).result));
  console.log(`  registry interface version: v${version}`);

  if (cfg.protocolFeeBps > 0) {
    unwrap(
      (await (await registryClient.set_protocol_fee({ protocol_fee_bps: cfg.protocolFeeBps, treasury: cfg.treasury })).signAndSend()).result,
    );
    console.log(`  protocol fee set: ${cfg.protocolFeeBps} bps -> ${cfg.treasury}`);
  }
  if (cfg.keeperWindows > 0n) {
    const args = version >= 5 ? { grace_period: cfg.keeperWindows } : { grace_period: cfg.keeperWindows, slash_bps: 0 };
    unwrap((await (await registryClient.set_keeper_windows(args)).signAndSend()).result);
    console.log(`  keeper windows set: ${cfg.keeperWindows}s`);
  }
  if (cfg.unbondingEpoch > 0n) {
    unwrap((await (await registryClient.set_unbonding_epoch({ unbonding_epoch: cfg.unbondingEpoch })).signAndSend()).result);
    console.log(`  unbonding epoch set: ${cfg.unbondingEpoch}s`);
  }
  if (cfg.upgradeDelay !== undefined) {
    if (typeof registryClient.set_upgrade_delay !== "function") {
      throw new Error(`--upgrade-delay requires registry interface v5+ (deployed contract is v${version})`);
    }
    unwrap((await (await registryClient.set_upgrade_delay({ upgrade_delay: cfg.upgradeDelay })).signAndSend()).result);
    console.log(`  upgrade delay set: ${cfg.upgradeDelay}s`);
  }

  console.log(`\nProposing multisig admin ${cfg.admin}...`);
  const proposeSent = await (await registryClient.propose_admin({ new_admin: cfg.admin })).signAndSend();
  unwrap(proposeSent.result);
  console.log(`  propose_admin tx: ${proposeSent.sendTransactionResponse?.hash ?? "sent"}`);

  const sdk = await SoroCron.connect({
    network: {
      name: NETWORK,
      rpcUrl: RPC_URL,
      networkPassphrase: NETWORK_PASSPHRASE,
      explorer: EXPLORER,
      contracts: { registry, executor, ttlGuardian, feeToken },
    },
    publicKey: cfg.admin,
  });

  let finalAdmin = deployer;
  let pendingAdmin: string | undefined = cfg.admin;
  const unsignedAccept = await sdk.prepareAcceptAdmin();

  if (acceptSigners.length > 0) {
    console.log(`Accepting admin with ${acceptSigners.length} multisig signer(s)...`);
    const tx = TransactionBuilder.fromXDR(unsignedAccept.xdr, NETWORK_PASSPHRASE);
    for (const signer of acceptSigners) tx.sign(signer);
    const sent = await server.sendTransaction(tx);
    if (sent.status === "ERROR") {
      throw new Error(`accept_admin failed: ${JSON.stringify(sent.errorResult)}`);
    }
    const final = await server.pollTransaction(sent.hash, { attempts: 30 });
    if (final.status !== rpc.Api.GetTransactionStatus.SUCCESS) {
      throw new Error(`accept_admin failed with status ${final.status}`);
    }
    console.log(`  accept_admin tx:  ${sent.hash}`);
    const onChainConfig = await sdk.config();
    const pending = typeof registryClient.pending_admin === "function" ? unwrap((await registryClient.pending_admin()).result) : undefined;
    if (onChainConfig.admin !== cfg.admin || pending) {
      throw new Error(`Admin handover verification failed: on-chain admin is ${onChainConfig.admin}, pending=${String(pending)}`);
    }
    finalAdmin = onChainConfig.admin;
    pendingAdmin = undefined;
    console.log(`  verified on-chain admin: ${finalAdmin}`);
  } else {
    console.log("\nMultisig acceptance required to finish handover.");
    console.log("Have the multisig signers sign and submit this unsigned `accept_admin` transaction XDR:");
    console.log(unsignedAccept.xdr);
  }

  console.log("\nVerifying on-chain contract code hashes...");
  await verifyOnChainWasmHash(registry, registryHash, "registry");
  await verifyOnChainWasmHash(executor, executorHash, "executor");
  await verifyOnChainWasmHash(ttlGuardian, guardianHash, "ttl-guardian");
  console.log("  all on-chain code hashes match SHA256SUMS");

  const deployment = buildDeploymentRecord({
    network: NETWORK,
    registry,
    executor,
    ttlGuardian,
    feeToken,
    admin: finalAdmin,
    pendingAdmin,
    registryVersion: version,
    registryWasmHash: registryHash,
    executorWasmHash: executorHash,
    ttlGuardianWasmHash: guardianHash,
  });
  mkdirSync(dirname(outFile), { recursive: true });
  writeFileSync(outFile, JSON.stringify(deployment, null, 2) + "\n");

  console.log(`\nSaved ${outFile}`);
  if (EXPLORER) console.log(`Explorer: ${EXPLORER}/contract/${registry}`);
}

async function runDevDeploy() {
  const keypair = process.env.STELLAR_SECRET_KEY
    ? Keypair.fromSecret(process.env.STELLAR_SECRET_KEY)
    : Keypair.random();
  await ensureFunded(keypair);
  const admin = keypair.publicKey();
  const feeToken = Asset.native().contractId(NETWORK_PASSPHRASE);
  await ensureNativeToken(keypair, feeToken);

  console.log(`Deploying SoroCron to ${NETWORK} as ${admin}`);
  console.log("Uploading WASM...");
  const registryHash = await uploadWasm(keypair, "sorocron_registry.wasm");
  const executorHash = await uploadWasm(keypair, "sorocron_executor.wasm");
  const guardianHash = await uploadWasm(keypair, "sorocron_ttl_guardian.wasm");
  const counterHash = await uploadWasm(keypair, "sorocron_example_counter.wasm");
  const resolverHash = await uploadWasm(keypair, "sorocron_example_flag_resolver.wasm");

  console.log("Deploying contracts...");
  const registry = await deploy(keypair, registryHash, {
    admin,
    fee_token: feeToken,
    stake_token: feeToken,
    min_stake: DEV_MIN_STAKE,
    unbonding_period: DEV_UNBONDING_PERIOD_SECONDS,
  });
  console.log(`  registry       ${registry}`);

  const executor = await deploy(keypair, executorHash, { registry });
  console.log(`  executor       ${executor}`);
  const registryClient = await clientFor(registry, keypair);
  unwrap((await (await registryClient.set_executor({ executor })).signAndSend()).result);
  console.log("  executor connected to registry");

  const ttlGuardian = await deploy(keypair, guardianHash, null);
  console.log(`  ttl-guardian   ${ttlGuardian}`);
  const counter = await deploy(keypair, counterHash, null);
  console.log(`  counter        ${counter}`);
  const flagResolver = await deploy(keypair, resolverHash, { admin });
  console.log(`  flag-resolver  ${flagResolver}`);

  const deployment: Deployment = {
    network: NETWORK,
    registry,
    executor,
    ttlGuardian,
    counter,
    flagResolver,
    feeToken,
    admin,
    deployedAt: new Date().toISOString(),
  };
  mkdirSync(dirname(DEPLOYMENTS_FILE), { recursive: true });
  writeFileSync(DEPLOYMENTS_FILE, JSON.stringify(deployment, null, 2) + "\n");
  const envFile = writeEnv(keypair.secret(), registry);

  console.log(`\nSaved ${DEPLOYMENTS_FILE}`);
  if (!envFile.endsWith(".env")) {
    console.log(`keeper-bot/.env already exists and was left alone; this deployment's settings are in ${envFile}.`);
  }
  console.log(`Explorer: ${EXPLORER}/contract/${registry}`);
  console.log("Next: npm run demo");
}

async function main() {
  const program = new Command()
    .name("deploy")
    .description("Deploy SoroCron contracts")
    .option("--production", "run the SHA256SUMS-verified multisig deployment flow (always used on mainnet)")
    .option("--wasm-dir <dir>", "directory holding release .wasm files and SHA256SUMS")
    .option("--sha256sums <path>", "path to SHA256SUMS file (defaults to <wasm-dir>/SHA256SUMS)")
    .option("--admin <address>", "target multisig admin public key (G...)")
    .option("--min-stake <xlm>", "minimum keeper stake in XLM (default 100)")
    .option("--unbonding-period <seconds>", "keeper unbonding period in seconds (default 86400)")
    .option("--unbonding-epoch <seconds>", "keeper unbonding epoch in seconds (default 0)")
    .option("--upgrade-delay <seconds>", "upgrade timelock delay in seconds (v5+)")
    .option("--protocol-fee-bps <bps>", "protocol fee in basis points, 0..1000 (default 0)")
    .option("--treasury <address>", "protocol fee treasury address (required if protocol-fee-bps > 0)")
    .option("--windows <seconds>", "assigned keeper window length in seconds (default 0)")
    .option(
      "--accept-signer <secret>",
      "multisig signer secret key to sign accept_admin (repeatable)",
      (val, acc: string[] = []) => [...acc, val],
    )
    .option("--out <path>", "output deployment JSON path (defaults to deployments/<network>.json)")
    .option("--confirm <phrase>", "non-interactive confirmation phrase (`deploy <network>`)")
    .parse(process.argv);

  const opts = program.opts<DeployCliOpts>();
  if (NETWORK === "mainnet" || opts.production) {
    await runProductionDeploy(opts);
  } else {
    await runDevDeploy();
  }
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
