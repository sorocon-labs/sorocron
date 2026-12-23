import { useEffect, useId, useMemo, useRef, useState } from "react";
import {
  SoroCron,
  formatAmount,
  formatDuration,
  parseAmount,
  type Config,
  type NetworkConfig,
  type PendingUpgrade,
  type UnsignedTransaction,
} from "@sorocron/sdk";
import { StrKey } from "@stellar/stellar-sdk";
import { Icon } from "../components/Icon";
import { Select, type Option } from "../components/Select";
import { Address, Badge, Button, Card, Facts, Field, Segmented, TextInput, useToast } from "../components/ui";
import { useNetwork } from "../state/network";
import { describe, useRegistry } from "../state/registry";
import { useWallet } from "../state/wallet";

export type AdminAction =
  | "pause"
  | "halt_target"
  | "min_stake"
  | "protocol_fee"
  | "propose_upgrade"
  | "apply_upgrade"
  | "cancel_upgrade"
  | "upgrade_delay";

export type AdminRole = "admin" | "signer" | "none";

const ACTIONS: Option<AdminAction>[] = [
  { value: "pause", label: "Pause or resume registry", hint: "Emergency switch for all jobs" },
  { value: "halt_target", label: "Halt or resume target", hint: "Circuit breaker for one contract" },
  { value: "min_stake", label: "Minimum keeper stake", hint: "Stake required to execute jobs" },
  { value: "protocol_fee", label: "Protocol fee", hint: "Share of each job fee sent to treasury" },
  { value: "propose_upgrade", label: "Propose upgrade", hint: "Announce a new registry WASM hash" },
  { value: "apply_upgrade", label: "Apply upgrade", hint: "Install the pending upgrade after its delay" },
  { value: "cancel_upgrade", label: "Cancel upgrade", hint: "Withdraw the pending upgrade" },
  { value: "upgrade_delay", label: "Upgrade delay", hint: "Minimum wait before applying an upgrade" },
];

const TIMEOUT_OPTIONS: Option<string>[] = [
  { value: "300", label: "5 minutes", hint: "SDK default" },
  { value: "3600", label: "1 hour", hint: "Short multisig turnaround" },
  { value: "86400", label: "24 hours", hint: "Recommended for multisig" },
  { value: "604800", label: "7 days", hint: "Slow or distributed signers" },
];

const MAX_PROTOCOL_FEE_BPS = 1_000;

interface BuiltTx {
  action: AdminAction;
  summary: string;
  filename: string;
  timeoutSeconds: number;
  tx: UnsignedTransaction<unknown>;
}

/**
 * Reads active Ed25519 signers on `admin` from Soroban RPC.
 * Returns an empty list for contract admins or when the lookup fails.
 */
export async function fetchAdminSigners(cron: SoroCron, admin: string): Promise<string[]> {
  if (!StrKey.isValidEd25519PublicKey(admin)) return [];
  const server = cron.server;
  if (!server || typeof server.getAccountEntry !== "function") return [];
  const entry = await server.getAccountEntry(admin);
  const signers: string[] = [];
  for (const signer of entry.signers) {
    if (signer.weight > 0 && signer.key.type === "signerKeyTypeEd25519") {
      signers.push(StrKey.encodeEd25519PublicKey(signer.key.ed25519.value));
    }
  }
  return signers;
}

/** Saves an unsigned base64 XDR envelope as a downloadable `.xdr` file. */
export function downloadXdr(xdr: string, filename: string): void {
  const url = URL.createObjectURL(new Blob([xdr], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  URL.revokeObjectURL(url);
}

function isAddress(value: string): boolean {
  return StrKey.isValidEd25519PublicKey(value) || StrKey.isValidContract(value);
}

function formatWasmHash(bytes: Uint8Array): string {
  return [...bytes].map((b) => b.toString(16).padStart(2, "0")).join("");
}

function formatUnixTime(seconds: bigint): string {
  return new Date(Number(seconds) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

function defaultActionInputs(config: Config, upgradeDelay?: bigint) {
  return {
    pauseMode: config.paused ? ("resume" as const) : ("pause" as const),
    minStake: formatAmount(config.min_stake),
    protocolFeeBps: String(config.protocol_fee_bps),
    treasury: config.treasury ?? "",
    upgradeDelaySeconds: String(upgradeDelay ?? config.unbonding_period + config.unbonding_epoch),
  };
}

/** Determines whether the connected wallet is the registry admin or one of its signers. */
function useAdminRole(account: string | undefined, config: Config | undefined, cron: SoroCron | undefined): AdminRole {
  const [checked, setChecked] = useState<{ key: string; isSigner: boolean }>();
  const lookupKey = account && config && cron ? `${config.admin}|${account}|${cron.contractId}` : "";

  useEffect(() => {
    if (!account || !config || !cron || account === config.admin) return;
    if (!StrKey.isValidEd25519PublicKey(config.admin)) return;
    let cancelled = false;
    fetchAdminSigners(cron, config.admin)
      .then((signers) => {
        if (!cancelled) setChecked({ key: lookupKey, isSigner: signers.includes(account) });
      })
      .catch(() => {
        if (!cancelled) setChecked({ key: lookupKey, isSigner: false });
      });
    return () => {
      cancelled = true;
    };
  }, [account, config, cron, lookupKey]);

  if (!account || !config) return "none";
  if (account === config.admin) return "admin";
  return checked?.key === lookupKey && checked.isSigner ? "signer" : "none";
}

/**
 * Returns a SoroCron client whose `publicKey` is `admin` so `prepare*` builds
 * the transaction with the admin as source. Never attaches `signTransaction`.
 */
async function resolveAdminClient(
  cron: SoroCron,
  network: NetworkConfig,
  admin: string,
  cache: React.MutableRefObject<{ key: string; client: SoroCron } | undefined>,
): Promise<SoroCron> {
  if (cron.publicKey === admin) return cron;
  const key = `${network.networkPassphrase}|${network.rpcUrl}|${cron.contractId}|${admin}`;
  if (cache.current?.key === key) return cache.current.client;
  const client = await SoroCron.connect({
    network,
    contractId: cron.contractId,
    publicKey: admin,
  });
  cache.current = { key, client };
  return client;
}

export function RegistryAdmin() {
  const { config, cron, pendingUpgrade, upgradeDelay } = useRegistry();
  const { account } = useWallet();
  const { network } = useNetwork();
  const role = useAdminRole(account, config, cron);

  if (role === "none" || !config || !cron) return null;

  return (
    <AdminBuilder
      key={`${network.name}|${cron.contractId}|${config.admin}`}
      role={role}
      config={config}
      cron={cron}
      network={network}
      pendingUpgrade={pendingUpgrade}
      upgradeDelay={upgradeDelay}
    />
  );
}

function AdminBuilder({
  role,
  config,
  cron,
  network,
  pendingUpgrade,
  upgradeDelay,
}: {
  role: Exclude<AdminRole, "none">;
  config: Config;
  cron: SoroCron;
  network: NetworkConfig & { name: string };
  pendingUpgrade?: PendingUpgrade;
  upgradeDelay?: bigint;
}) {
  const toast = useToast();
  const ids = {
    target: useId(),
    minStake: useId(),
    feeBps: useId(),
    treasury: useId(),
    wasmHash: useId(),
    upgradeDelay: useId(),
    xdr: useId(),
  };

  const defaults = useMemo(() => defaultActionInputs(config, upgradeDelay), [config, upgradeDelay]);
  const [action, setAction] = useState<AdminAction>("pause");
  const [timeout, setTimeoutValue] = useState("86400");
  const [pauseMode, setPauseMode] = useState<"pause" | "resume">(defaults.pauseMode);
  const [target, setTarget] = useState("");
  const [haltMode, setHaltMode] = useState<"halt" | "resume">("halt");
  const [minStake, setMinStake] = useState(defaults.minStake);
  const [protocolFeeBps, setProtocolFeeBps] = useState(defaults.protocolFeeBps);
  const [treasury, setTreasury] = useState(defaults.treasury);
  const [wasmHash, setWasmHash] = useState("");
  const [upgradeDelaySeconds, setUpgradeDelaySeconds] = useState(defaults.upgradeDelaySeconds);

  const [building, setBuilding] = useState(false);
  const [buildError, setBuildError] = useState<string>();
  const [built, setBuilt] = useState<BuiltTx>();
  const [copied, setCopied] = useState(false);
  const adminClientRef = useRef<{ key: string; client: SoroCron }>(undefined);

  const clearOutput = () => {
    setBuilt(undefined);
    setBuildError(undefined);
    setCopied(false);
  };

  const validation = useMemo(() => {
    const errors: Record<string, string> = {};
    if (action === "halt_target") {
      const value = target.trim();
      if (!value) errors.target = "Enter a target contract address starting with C.";
      else if (!StrKey.isValidContract(value)) errors.target = "Enter a valid contract address starting with C.";
    } else if (action === "min_stake") {
      try {
        parseAmount(minStake);
      } catch (err) {
        errors.minStake = describe(err);
      }
    } else if (action === "protocol_fee") {
      const trimmedBps = protocolFeeBps.trim();
      const bps = /^\d+$/.test(trimmedBps) ? Number(trimmedBps) : NaN;
      if (!Number.isInteger(bps) || bps < 0 || bps > MAX_PROTOCOL_FEE_BPS) {
        errors.feeBps = `Enter a whole number between 0 and ${MAX_PROTOCOL_FEE_BPS} (at most 10%).`;
      }
      const trimmedTreasury = treasury.trim();
      if (Number.isInteger(bps) && bps > 0 && !trimmedTreasury) {
        errors.treasury = "A non-zero protocol fee requires a treasury address.";
      } else if (trimmedTreasury && !isAddress(trimmedTreasury)) {
        errors.treasury = "Enter an account (G…) or contract (C…) address.";
      }
    } else if (action === "propose_upgrade") {
      if (!/^[0-9a-fA-F]{64}$/.test(wasmHash.trim())) {
        errors.wasmHash = "Enter the uploaded WASM's 64-character hex hash.";
      }
    } else if (action === "upgrade_delay") {
      const minDelay = config.unbonding_period + config.unbonding_epoch;
      const trimmed = upgradeDelaySeconds.trim();
      if (!/^\d+$/.test(trimmed)) {
        errors.upgradeDelay = "Enter a whole number of seconds.";
      } else if (BigInt(trimmed) < minDelay) {
        errors.upgradeDelay = `Must be at least ${minDelay.toString()}s (${formatDuration(minDelay)}, unbonding period + epoch).`;
      }
    }
    return errors;
  }, [action, config.unbonding_epoch, config.unbonding_period, minStake, protocolFeeBps, target, treasury, upgradeDelaySeconds, wasmHash]);

  const hasErrors = Object.keys(validation).length > 0;
  const parsedBps = /^\d+$/.test(protocolFeeBps.trim()) ? Number(protocolFeeBps.trim()) : undefined;

  const build = async () => {
    if (hasErrors || building) return;
    setBuilding(true);
    setBuildError(undefined);
    setCopied(false);
    try {
      const client = await resolveAdminClient(cron, network, config.admin, adminClientRef);
      const timeoutSeconds = Number(timeout);
      client.adminTimeout = timeoutSeconds;

      let tx: UnsignedTransaction<unknown>;
      let summary: string;
      let slug: string;

      if (action === "pause") {
        const paused = pauseMode === "pause";
        tx = await client.prepareSetPaused(paused);
        summary = paused ? "set_paused(true) — pause registry" : "set_paused(false) — resume registry";
        slug = paused ? "pause-registry" : "resume-registry";
      } else if (action === "halt_target") {
        const halted = haltMode === "halt";
        const addr = target.trim();
        tx = await client.prepareSetTargetHalted(addr, halted);
        summary = `set_target_halted(${addr}, ${halted})`;
        slug = halted ? "halt-target" : "resume-target";
      } else if (action === "min_stake") {
        const amount = parseAmount(minStake);
        tx = await client.prepareSetMinStake(amount);
        summary = `set_min_stake(${formatAmount(amount)} XLM)`;
        slug = "set-min-stake";
      } else if (action === "protocol_fee") {
        const bps = Number(protocolFeeBps.trim());
        const treasuryAddr = treasury.trim() || undefined;
        tx = await client.prepareSetProtocolFee(bps, treasuryAddr);
        summary = bps > 0 ? `set_protocol_fee(${bps / 100}% -> ${treasuryAddr})` : "set_protocol_fee(0%) — disable protocol fee";
        slug = "set-protocol-fee";
      } else if (action === "propose_upgrade") {
        const hash = wasmHash.trim().toLowerCase();
        tx = await client.prepareProposeUpgrade(hash);
        summary = `propose_upgrade(${hash.slice(0, 12)}…)`;
        slug = "propose-upgrade";
      } else if (action === "apply_upgrade") {
        tx = await client.prepareApplyUpgrade();
        summary = "apply_upgrade()";
        slug = "apply-upgrade";
      } else if (action === "cancel_upgrade") {
        tx = await client.prepareCancelUpgrade();
        summary = "cancel_upgrade()";
        slug = "cancel-upgrade";
      } else {
        const delay = BigInt(upgradeDelaySeconds.trim());
        tx = await client.prepareSetUpgradeDelay(delay);
        summary = `set_upgrade_delay(${formatDuration(delay)})`;
        slug = "set-upgrade-delay";
      }

      setBuilt({
        action,
        summary,
        filename: `sorocron-${slug}-${network.name}.xdr`,
        timeoutSeconds,
        tx,
      });
    } catch (err) {
      setBuilt(undefined);
      setBuildError(describe(err));
    } finally {
      setBuilding(false);
    }
  };

  const copyXdr = () => {
    if (!built) return;
    void navigator.clipboard?.writeText(built.tx.xdr).then(() => {
      setCopied(true);
      toast("ok", "Unsigned XDR copied");
      setTimeout(() => setCopied(false), 1_600);
    });
  };

  return (
    <Card
      title="Admin transactions"
      className="span-3"
      action={<Badge tone={role === "admin" ? "blue" : "green"}>{role === "admin" ? "Admin" : "Multisig signer"}</Badge>}
    >
      <p className="card-text">
        Build and simulate an unsigned transaction with the registry admin (<Address value={config.admin} />) as source. This page never signs or
        submits transactions on your behalf.
      </p>

      <div className="form">
        <div className="grid-2">
          <div className="field">
            <span className="field-label">Action</span>
            <Select
              label="Admin action"
              value={action}
              options={ACTIONS}
              onChange={(next) => {
                setAction(next);
                clearOutput();
              }}
            />
          </div>
          <div className="field">
            <span className="field-label">Transaction validity</span>
            <Select
              label="Transaction validity"
              value={timeout}
              options={TIMEOUT_OPTIONS}
              onChange={(next) => {
                setTimeoutValue(next);
                clearOutput();
              }}
            />
            <span className="field-hint">How long signers have before the envelope expires.</span>
          </div>
        </div>

        {action === "pause" && (
          <div className="field">
            <span className="field-label">Registry state</span>
            <Segmented
              label="Registry pause state"
              value={pauseMode}
              onChange={(next) => {
                setPauseMode(next);
                clearOutput();
              }}
              options={[
                { value: "pause", label: "Pause registry" },
                { value: "resume", label: "Resume registry" },
              ]}
            />
            <span className="field-hint">
              Currently {config.paused ? "paused" : "running"}. While paused, no jobs execute or accept new deposits; withdrawals and cancellations keep
              working.
            </span>
          </div>
        )}

        {action === "halt_target" && (
          <div className="grid-2">
            <Field label="Target contract" htmlFor={ids.target} error={validation.target} hint="Stops or resumes every job calling this contract.">
              <TextInput
                id={ids.target}
                mono
                placeholder="C…"
                value={target}
                onChange={(next) => {
                  setTarget(next);
                  clearOutput();
                }}
              />
            </Field>
            <div className="field">
              <span className="field-label">Target state</span>
              <Segmented
                label="Target halt state"
                value={haltMode}
                onChange={(next) => {
                  setHaltMode(next);
                  clearOutput();
                }}
                options={[
                  { value: "halt", label: "Halt target" },
                  { value: "resume", label: "Resume target" },
                ]}
              />
            </div>
          </div>
        )}

        {action === "min_stake" && (
          <Field
            label="Minimum stake"
            htmlFor={ids.minStake}
            error={validation.minStake}
            hint={`Current minimum: ${formatAmount(config.min_stake)} XLM.`}
          >
            <TextInput
              id={ids.minStake}
              inputMode="decimal"
              suffix="XLM"
              value={minStake}
              onChange={(next) => {
                setMinStake(next);
                clearOutput();
              }}
            />
          </Field>
        )}

        {action === "protocol_fee" && (
          <div className="grid-2">
            <Field
              label="Protocol fee (bps)"
              htmlFor={ids.feeBps}
              error={validation.feeBps}
              hint={
                parsedBps !== undefined && parsedBps <= MAX_PROTOCOL_FEE_BPS
                  ? `${parsedBps / 100}% of each job execution fee (0 disables).`
                  : "Basis points, 0 to 1000 (0% to 10%)."
              }
            >
              <TextInput
                id={ids.feeBps}
                inputMode="numeric"
                suffix="bps"
                value={protocolFeeBps}
                onChange={(next) => {
                  setProtocolFeeBps(next);
                  clearOutput();
                }}
              />
            </Field>
            <Field
              label="Treasury address"
              htmlFor={ids.treasury}
              error={validation.treasury}
              hint="Account (G…) or contract (C…) receiving the protocol fee. Leave blank when fee is 0."
            >
              <TextInput
                id={ids.treasury}
                mono
                placeholder="G… or C…"
                value={treasury}
                onChange={(next) => {
                  setTreasury(next);
                  clearOutput();
                }}
              />
            </Field>
          </div>
        )}

        {action === "propose_upgrade" && (
          <Field
            label="WASM hash"
            htmlFor={ids.wasmHash}
            error={validation.wasmHash}
            hint={`64-character hex SHA-256 hash of the uploaded registry WASM.${upgradeDelay !== undefined ? ` Wait period: ${formatDuration(upgradeDelay)}.` : ""}`}
          >
            <TextInput
              id={ids.wasmHash}
              mono
              placeholder="64 hex characters"
              value={wasmHash}
              onChange={(next) => {
                setWasmHash(next);
                clearOutput();
              }}
            />
          </Field>
        )}

        {(action === "apply_upgrade" || action === "cancel_upgrade") && (
          <p className="note admin-note">
            <Icon name="info" size={15} />
            {pendingUpgrade ? (
              <span>
                Pending upgrade <span className="mono wrap">{formatWasmHash(pendingUpgrade.wasm_hash)}</span>, available from{" "}
                {formatUnixTime(pendingUpgrade.available_at)}.
              </span>
            ) : (
              <span>No upgrade is currently announced on-chain. Simulation will reject unless one is pending.</span>
            )}
          </p>
        )}

        {action === "upgrade_delay" && (
          <Field
            label="Upgrade delay (seconds)"
            htmlFor={ids.upgradeDelay}
            error={validation.upgradeDelay}
            hint={`Minimum allowed: ${formatDuration(config.unbonding_period + config.unbonding_epoch)} (${(config.unbonding_period + config.unbonding_epoch).toString()}s).`}
          >
            <TextInput
              id={ids.upgradeDelay}
              inputMode="numeric"
              suffix="s"
              value={upgradeDelaySeconds}
              onChange={(next) => {
                setUpgradeDelaySeconds(next);
                clearOutput();
              }}
            />
          </Field>
        )}

        <div className="admin-actions">
          <Button variant="primary" icon="code" disabled={hasErrors || building} onClick={() => void build()}>
            {building ? "Building…" : "Build unsigned XDR"}
          </Button>
        </div>

        {buildError && (
          <div className="callout warning" role="alert">
            <Icon name="alert" size={16} />
            <span>{buildError}</span>
          </div>
        )}

        {built && (
          <div className="admin-output" aria-live="polite">
            <Facts
              items={[
                ["Action", <span key="a" className="mono wrap">{built.summary}</span>],
                ["Source account", <Address key="s" value={config.admin} />],
                ["Estimated resource fee", `${formatAmount(built.tx.resourceFee)} XLM`],
                ["Valid for", formatDuration(built.timeoutSeconds)],
                ...(built.action === "propose_upgrade" && typeof built.tx.result === "bigint"
                  ? ([["Available from", formatUnixTime(built.tx.result)]] as [string, React.ReactNode][])
                  : []),
                ...(built.tx.signers.length > 0
                  ? ([
                      [
                        "Additional auth signers",
                        <span key="signers" className="mono wrap">
                          {built.tx.signers.join(", ")}
                        </span>,
                      ],
                    ] as [string, React.ReactNode][])
                  : []),
              ]}
            />

            <Field label="Unsigned transaction XDR" htmlFor={ids.xdr}>
              <textarea
                id={ids.xdr}
                className="input mono admin-xdr"
                readOnly
                rows={4}
                value={built.tx.xdr}
                onFocus={(e) => e.currentTarget.select()}
              />
            </Field>

            <div className="admin-actions">
              <Button icon={copied ? "check" : "copy"} onClick={copyXdr}>
                {copied ? "Copied" : "Copy XDR"}
              </Button>
              <Button icon="download" onClick={() => downloadXdr(built.tx.xdr, built.filename)}>
                Download .xdr
              </Button>
            </div>

            <div className="note admin-steps">
              <Icon name="info" size={15} />
              <div>
                <strong>Next steps (not yet signed or submitted):</strong>
                <ol>
                  <li>
                    Share this unsigned XDR with the required multisig signers so each can sign it in{" "}
                    <a href="https://lab.stellar.org/transaction/sign" target="_blank" rel="noreferrer">
                      Stellar Lab
                    </a>
                    , a hardware wallet, or with <span className="mono">stellar tx sign</span>.
                  </li>
                  <li>
                    Once the envelope has enough signature weight, submit it to the network with Stellar Lab or{" "}
                    <span className="mono">stellar tx send</span>.
                  </li>
                  <li>
                    The envelope uses the admin account&apos;s current sequence number and expires after {formatDuration(built.timeoutSeconds)}.
                    Rebuild if another admin transaction lands first.
                  </li>
                </ol>
              </div>
            </div>
          </div>
        )}
      </div>
    </Card>
  );
}
