import { ERRORS, formatAmount, formatDuration, type Config } from "@sorocron/sdk";
import { Icon, type IconName } from "../components/Icon";
import { Address, Badge, Card, Facts, PageHeader, Skeleton } from "../components/ui";
import { DOCS_URL, NETWORK, REPO_URL, useRegistry } from "../state/registry";

const CONTRACTS: [string, string | undefined, string][] = [
  ["Registry", NETWORK.contracts.registry, "Jobs, escrow, keeper stakes and admin"],
  ["Executor", NETWORK.contracts.executor, "Makes every target call; holds no funds"],
  ["TTL Guardian", NETWORK.contracts.ttlGuardian, "Extends contract TTLs on schedule"],
];

const EXAMPLES: [string, string | undefined, string][] = [
  ["Example counter", NETWORK.contracts.counter, "Demo job target"],
  ["Example resolver", NETWORK.contracts.flagResolver, "Demo should_run condition"],
];

/** Contracts from the deployment file that this network has. */
function deployed(rows: [string, string | undefined, string][]): [string, React.ReactNode, string][] {
  return rows.filter(([, addr]) => addr).map(([name, addr, purpose]) => [name, <Address value={addr!} />, purpose]);
}

/** The tokens and treasury the registry itself is configured with, so they can't drift from deployments/testnet.json. */
function configRows(config: Config | undefined): [string, React.ReactNode, string][] {
  const address = (value: string | null | undefined, unset: string) =>
    value ? <Address value={value} /> : config ? unset : "…";
  return [
    ["Fee token", address(config?.fee_token ?? NETWORK.contracts.feeToken, "…"), "Job fees and deposits are paid in this token"],
    ["Stake token", address(config?.stake_token, "…"), "Keepers stake this token"],
    ["Treasury", address(config?.treasury, "None"), "Receives the protocol fee"],
  ];
}

const LINKS: [IconName, string, string, string][] = [
  ["book", "Architecture", "How scheduling, resolvers and the TTL Guardian work", `${DOCS_URL}architecture.html`],
  ["shield", "Security model", "Why targets are called through a fund-less executor", `${DOCS_URL}security.html`],
  ["code", "TypeScript SDK", "Typed client used by this app", `${DOCS_URL}reference/sdk.html`],
  ["keeper", "Keeper node", "Run your own keeper", `${DOCS_URL}reference/keeper.html`],
];

export function Registry() {
  const { config, version, cron, pendingUpgrade, upgradeDelay } = useRegistry();

  return (
    <>
      <PageHeader title="Registry" description="Configuration, deployed contracts and reference for the SoroCron registry on testnet." />

      <div className="bento">
        <Card title="Configuration" className="span-2">
          {config ? (
            <Facts
              items={[
                ["Status", config.paused ? <Badge tone="red">Paused</Badge> : <Badge tone="green">Running</Badge>],
                ["Interface version", `v${version ?? "…"}`],
                ["Admin", <Address key="a" value={config.admin} />],
                ["Minimum keeper stake", `${formatAmount(config.min_stake)} XLM`],
                ["Unbonding period", formatDuration(config.unbonding_period)],
                ["Minimum interval", config.min_interval > 0n ? formatDuration(config.min_interval) : "None"],
                ["Maximum arguments", config.max_args > 0 ? config.max_args.toString() : "No limit"],
                [
                  "Protocol fee",
                  config.protocol_fee_bps ? `${config.protocol_fee_bps / 100}% of each fee` : "None",
                ],
                [
                  "Assigned keeper windows",
                  config.grace_period ? `${formatDuration(config.grace_period)}, misses recorded` : "Off",
                ],
                ["Pause after failures", config.max_failures ? `${config.max_failures} in a row` : "Never"],
                ["Unbonding epochs", config.unbonding_epoch ? formatDuration(config.unbonding_epoch) : "Off"],
                ["Executor", config.executor ? <Address key="e" value={config.executor} /> : "Not connected"],
                ...((version ?? 0) >= 5
                  ? ([
                      ["Upgrade delay", upgradeDelay !== undefined ? formatDuration(upgradeDelay) : "…"],
                      [
                        "Announced upgrade",
                        pendingUpgrade ? (
                          <span key="u" className="mono wrap">
                            {[...pendingUpgrade.wasm_hash].map((b) => b.toString(16).padStart(2, "0")).join("")}, from{" "}
                            {new Date(Number(pendingUpgrade.available_at) * 1000).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" })}
                          </span>
                        ) : (
                          "None"
                        ),
                      ],
                    ] as [string, React.ReactNode][])
                  : []),
              ]}
            />
          ) : (
            <Skeleton rows={5} height={24} />
          )}
        </Card>

        <Card title="Network" className="fill-md">
          <Facts
            items={[
              ["Network", "Stellar testnet"],
              ["RPC", <span key="r" className="mono wrap">{NETWORK.rpcUrl.replace("https://", "")}</span>],
              ["Connected to", cron ? <Address key="c" value={cron.contractId} /> : "…"],
            ]}
          />
          <p className="note">
            <Icon name="info" size={15} />
            <span>
              Testnet is reset periodically; the current addresses are always in{" "}
              <a className="mono" href={`${REPO_URL}/blob/main/deployments/testnet.json`} target="_blank" rel="noreferrer">
                deployments/testnet.json
              </a>
              .
            </span>
          </p>
        </Card>

        <Card title="Contracts" className="span-3">
          <div className="table compact" role="table" aria-label="Contracts">
            {[
              ...deployed(CONTRACTS),
              ...configRows(config),
              ...deployed(EXAMPLES),
            ].map(([name, cell, purpose]) => (
              <div key={name} className="table-row static three" role="row">
                <span role="cell">
                  <strong>{name}</strong>
                </span>
                <span role="cell" className="muted-cell">
                  {purpose}
                </span>
                <span role="cell">{cell}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card title="Error codes" className="span-2">
          <div className="errors-table">
            {Object.entries(ERRORS).map(([code, [name, message]]) => (
              <div key={code} className="error-row">
                <span className="mono code-n">{code}</span>
                <span className="mono">{name}</span>
                <span className="muted-cell">{message}</span>
              </div>
            ))}
          </div>
        </Card>

        <Card title="Learn more" className="fill-md">
          <ul className="links">
            {LINKS.map(([icon, title, body, href]) => (
              <li key={title}>
                <a href={href} target="_blank" rel="noreferrer">
                  <span className="choice-icon">
                    <Icon name={icon} size={16} />
                  </span>
                  <span>
                    <strong>{title}</strong>
                    <small>{body}</small>
                  </span>
                  <Icon name="external" size={14} />
                </a>
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
