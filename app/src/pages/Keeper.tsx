import { useEffect, useMemo, useState } from "react";
import { decodeEvent, formatAmount, formatDuration, jobStatus, type Job, type RegistryEvent } from "@sorocron/sdk";
import { LEADERBOARD_RUNS, SoroCronProvider, useLeaderboard } from "@sorocron/react";
import { Icon } from "../components/Icon";
import { Address, Badge, Button, Card, Empty, Facts, PageHeader, Skeleton, Stat, relative } from "../components/ui";
import { AmountModal, ConfirmModal } from "../modals";
import { Link } from "../router";
import { useAllJobs } from "../state/jobs";
import { describe, useNow, useRegistry } from "../state/registry";
import { useWallet } from "../state/wallet";

type Dialog = { kind: "stake" | "unbond" | "withdraw" | "settle" } | { kind: "execute"; job: Job } | null;
type SettlementCandidate = { address: string; withdrawableAt: bigint };

const NODE_SETUP = `git clone https://github.com/sorocon-labs/sorocron
cd sorocron/keeper-bot
npm install
cp .env.example .env   # set STELLAR_SECRET_KEY
npm run keeper`;

export function Keeper() {
  const { cron, config, keeper, keeperStats } = useRegistry();
  // Due jobs can belong to anyone, so this page needs the full list (#335).
  const { jobs, loading } = useAllJobs();
  const { account, promptConnect } = useWallet();
  const now = useNow();
  const [dialog, setDialog] = useState<Dialog>(null);
  const [copied, setCopied] = useState(false);
  const [settlementCandidates, setSettlementCandidates] = useState<SettlementCandidate[]>([]);
  const [settledAmount, setSettledAmount] = useState<bigint>();

  const due = jobs.filter((j) => jobStatus(j, now) === "due").sort((a, b) => Number(a.next_run - b.next_run));
  const waiting = due.reduce((sum, j) => sum + j.fee_per_run, 0n);
  const unbondingAt = keeper?.unbonding_at ?? undefined;
  const eligible = !!keeper && unbondingAt === undefined && !!config && keeper.stake >= config.min_stake;
  useEffect(() => {
    let cancelled = false;
    if (!cron) {
      setSettlementCandidates([]);
      return () => { cancelled = true; };
    }
    void cron.events({ names: ["keeper_unbonding", "keeper_withdrawn"] }).then(async ({ events }) => {
      const pending = new Map<string, bigint>();
      for (const raw of events as RegistryEvent[]) {
        const event = decodeEvent(raw);
        if (!event) continue;
        if (event.type === "keeper_unbonding") pending.set(event.keeper, event.withdrawableAt);
        if (event.type === "keeper_withdrawn") pending.delete(event.keeper);
      }
      const candidates = await Promise.all(
        [...pending].map(async ([address, withdrawableAt]) => {
          const record = await cron.getKeeper(address);
          return record && record.unbonding_at !== undefined && record.unbonding_at <= withdrawableAt
            ? { address, withdrawableAt }
            : undefined;
        }),
      );
      if (!cancelled) setSettlementCandidates(candidates.filter((candidate): candidate is SettlementCandidate => candidate !== undefined));
    }).catch(() => {
      if (!cancelled) setSettlementCandidates([]);
    });
    return () => { cancelled = true; };
  }, [cron]);
  const readyToSettle = useMemo(
    () => settlementCandidates.filter(({ withdrawableAt }) => now >= withdrawableAt),
    [settlementCandidates, now],
  );
  const settle = async () => {
    if (!cron || readyToSettle.length === 0) return { hash: "", result: [] as bigint[] };
    const released: bigint[] = [];
    let hash = "";
    for (let i = 0; i < readyToSettle.length; i += 20) {
      const sent = await cron.withdrawStakes(readyToSettle.slice(i, i + 20).map(({ address }) => address));
      hash = sent.hash;
      released.push(...sent.result);
    }
    setSettledAmount(released.reduce((sum, amount) => sum + amount, 0n));
    setSettlementCandidates((current) => current.filter(({ address }) => !readyToSettle.some((candidate) => candidate.address === address)));
    return { hash, result: released };
  };

  const status = !account
    ? null
    : keeper === undefined
      ? { tone: "gray" as const, label: "Checking…" }
      : keeper === null
        ? { tone: "gray" as const, label: "Not staked" }
        : unbondingAt !== undefined
          ? { tone: "yellow" as const, label: now >= unbondingAt ? "Ready to withdraw" : "Unbonding" }
          : eligible
            ? { tone: "green" as const, label: "Active" }
            : { tone: "red" as const, label: "Below minimum stake" };

  return (
    <>
      <PageHeader
        title="Keeper"
        description="Stake XLM to execute due jobs and earn their fees. The first keeper to land a run is paid for it."
        actions={
          account ? (
            unbondingAt === undefined ? (
              <Button variant="primary" icon="plus" onClick={() => setDialog({ kind: "stake" })}>
                {keeper ? "Add stake" : "Stake"}
              </Button>
            ) : null
          ) : (
            <Button variant="primary" icon="wallet" onClick={promptConnect}>
              Connect
            </Button>
          )
        }
      />

      <div className="stats-row">
        <Stat icon="clock" label="Jobs due" value={loading ? "—" : due.length} />
        <Stat icon="coin" label="Fees waiting" value={loading ? "—" : `${formatAmount(waiting)} XLM`} />
        <Stat icon="shield" label="Minimum stake" value={config ? `${formatAmount(config.min_stake)} XLM` : "—"} />
        <Stat icon="calendar" label="Unbonding period" value={config ? formatDuration(config.unbonding_period) : "—"} />
      </div>

      {(readyToSettle.length > 0 || settledAmount !== undefined) && (
        <Card title="Ready to settle" className="span-3">
          {readyToSettle.length > 0 && <>
            <p className="card-text">
              {readyToSettle.length} keeper{readyToSettle.length === 1 ? " has" : "s have"} finished unbonding and can be paid out.
            </p>
            <ul className="list">
              {readyToSettle.map(({ address }) => (
                <li key={address} className="list-row static"><Address value={address} /></li>
              ))}
            </ul>
            <div className="card-actions">
              <Button variant="primary" onClick={() => setDialog({ kind: "settle" })}>Settle {readyToSettle.length} keeper{readyToSettle.length === 1 ? "" : "s"}</Button>
            </div>
          </>}
          {settledAmount !== undefined && <p className="note">Released {formatAmount(settledAmount)} XLM.</p>}
        </Card>
      )}

      <div className="bento">
        <Card title="Execution queue" className="span-2">
          {loading ? (
            <Skeleton rows={3} height={44} />
          ) : due.length === 0 ? (
            <Empty icon="check" title="Nothing due">
              Every job is up to date. Due jobs appear here as their time comes.
            </Empty>
          ) : (
            <ul className="list">
              {due.map((job) => (
                <li key={job.id.toString()} className="list-row static">
                  <Link to={{ name: "job", id: job.id }} className="job-id">
                    #{job.id.toString()}
                  </Link>
                  <span className="mono grow">{job.function}</span>
                  <span className="queue-meta">
                    <span className="muted-cell when">due {relative(job.next_run, now)}</span>
                    <span className="mono">{formatAmount(job.fee_per_run)} XLM</span>
                  </span>
                  <Button
                    size="sm"
                    icon="bolt"
                    disabled={!!account && !eligible}
                    onClick={() => (account ? setDialog({ kind: "execute", job }) : promptConnect())}
                  >
                    Execute
                  </Button>
                </li>
              ))}
            </ul>
          )}
          {account && !eligible && due.length > 0 && keeper !== undefined && (
            <p className="note">
              <Icon name="info" size={15} />
              Stake at least {config ? formatAmount(config.min_stake) : "the minimum"} XLM to execute jobs.
            </p>
          )}
        </Card>

        <Card title="Your keeper" className="fill-md" action={status && <Badge tone={status.tone}>{status.label}</Badge>}>
          {!account ? (
            <Empty icon="wallet" title="No wallet connected" action={<Button onClick={promptConnect}>Connect Freighter</Button>} />
          ) : keeper ? (
            <>
              <Facts
                items={[
                  ["Stake", `${formatAmount(keeper.stake)} XLM`],
                  ["Jobs executed", keeper.executions.toString()],
                  [
                    "Average lateness",
                    keeper.executions > 0 ? formatDuration((keeper.total_lateness ?? 0n) / BigInt(keeper.executions)) : "—",
                  ],
                  ["Missed windows", String(keeper.missed ?? 0)],
                  // Recent figures need a v5 registry.
                  ...(keeperStats?.recent_lateness !== undefined
                    ? ([
                        ["Recent lateness", formatDuration(keeperStats.recent_lateness)],
                        ["Recent misses", `${(keeperStats.recent_miss_bps ?? 0) / 100}%`],
                      ] as [string, string][])
                    : []),
                  // Only keepers slashed before v5 removed slashing.
                  ...(keeper.slashed
                    ? ([["Slashed before v5", `${formatAmount(keeper.slashed)} XLM`]] as [string, string][])
                    : []),
                  ...(unbondingAt !== undefined
                    ? ([["Withdrawable", now >= unbondingAt ? "Now" : relative(unbondingAt, now)]] as [string, string][])
                    : []),
                ]}
              />
              <div className="card-actions">
                {unbondingAt === undefined ? (
                  <Button onClick={() => setDialog({ kind: "unbond" })}>Begin unbonding</Button>
                ) : (
                  <Button variant="primary" disabled={now < unbondingAt} onClick={() => setDialog({ kind: "withdraw" })}>
                    Withdraw stake
                  </Button>
                )}
              </div>
            </>
          ) : (
            <p className="card-text">Stake at least {config ? formatAmount(config.min_stake) : "the minimum"} XLM to register as a keeper.</p>
          )}
        </Card>

        <Leaderboard account={account} />

        <Card title="Run a keeper node" className="span-3">
          <div className="node">
            <div>
              <p className="card-text">
                The reference node polls the registry, simulates every due job, and submits the ones that pay more than their network fee.
                It exposes Prometheus metrics and a health endpoint, and ships with a Dockerfile.
              </p>
              <a className="card-link" href="https://github.com/sorocon-labs/sorocron/tree/main/keeper-bot" target="_blank" rel="noreferrer">
                Keeper documentation <Icon name="external" size={13} />
              </a>
            </div>
            <div className="code">
              <button
                type="button"
                className="icon-btn icon-btn-xs code-copy"
                aria-label={copied ? "Copied" : "Copy commands"}
                onClick={() =>
                  void navigator.clipboard?.writeText(NODE_SETUP).then(() => {
                    setCopied(true);
                    setTimeout(() => setCopied(false), 1_400);
                  })
                }
              >
                <Icon name={copied ? "check" : "copy"} size={14} />
              </button>
              <pre>
                <code>{NODE_SETUP}</code>
              </pre>
            </div>
          </div>
        </Card>
      </div>

      {cron && (
        <>
          <AmountModal
            open={dialog?.kind === "stake"}
            onClose={() => setDialog(null)}
            title={keeper ? "Add stake" : "Become a keeper"}
            description={`Stake is locked while you're a keeper. Withdrawing takes a ${config ? formatDuration(config.unbonding_period) : ""} unbonding period.`}
            action="Stake"
            success="Stake added"
            send={(amount) => cron.stake(amount)}
          />
          <ConfirmModal
            open={dialog?.kind === "unbond"}
            onClose={() => setDialog(null)}
            title="Begin unbonding?"
            description={`You stop being able to execute jobs immediately. Your stake can be withdrawn after ${config ? formatDuration(config.unbonding_period) : "the unbonding period"}.`}
            action="Begin unbonding"
            success="Unbonding started"
            send={() => cron.beginUnbonding()}
          />
          <ConfirmModal
            open={dialog?.kind === "settle"}
            onClose={() => setDialog(null)}
            title="Settle finished unbondings?"
            description={`This pays ${readyToSettle.length} keeper${readyToSettle.length === 1 ? "" : "s"} whose unbonding period has ended. Large lists are submitted in batches of 20.`}
            action="Settle keepers"
            success="Unbondings settled"
            send={settle}
          />
          <ConfirmModal
            open={dialog?.kind === "withdraw"}
            onClose={() => setDialog(null)}
            title="Withdraw stake?"
            description={`${keeper ? formatAmount(keeper.stake) : ""} XLM returns to your account and you stop being a keeper.`}
            action="Withdraw stake"
            success="Stake withdrawn"
            send={() => cron.withdrawStake()}
          />
          {dialog?.kind === "execute" && (
            <ConfirmModal
              open
              onClose={() => setDialog(null)}
              title={`Execute job #${dialog.job.id}?`}
              description={`Calls ${dialog.job.function}() now and pays you ${formatAmount(dialog.job.fee_per_run)} XLM. If another keeper runs it first, the transaction fails and costs only the network fee.`}
              action="Execute"
              success={`Job #${dialog.job.id} executed`}
              send={() => cron.execute(dialog.job.id)}
            />
          )}
        </>
      )}
    </>
  );
}

/**
 * Keepers ranked by runs over the events the RPC server still holds (about
 * a week on testnet), from `JobExecuted` receipts.
 */
function Leaderboard({ account }: { account?: string }) {
  const { cron } = useRegistry();
  if (!cron) {
    return (
      <Card title="Leaderboard" className="span-3" action={<span className="card-note">Last 7 days</span>}>
        <Skeleton rows={3} height={40} />
      </Card>
    );
  }
  return (
    <SoroCronProvider client={cron}>
      <LeaderboardRows account={account} />
    </SoroCronProvider>
  );
}

function LeaderboardRows({ account }: { account?: string }) {
  const { rows, truncated, error } = useLeaderboard();
  // On a busy registry only the newest runs are ranked; say so rather than
  // implying the whole week was counted.
  const note = truncated ? `Newest ${LEADERBOARD_RUNS.toLocaleString("en-US")} runs` : "Last 7 days";
  return (
    <Card title="Leaderboard" className="span-3" action={<span className="card-note">{note}</span>}>
      {error ? (
        <Empty icon="alert" title="Couldn't load executions">
          {describe(error)}
        </Empty>
      ) : rows === undefined ? (
        <Skeleton rows={3} height={40} />
      ) : rows.length === 0 ? (
        <Empty icon="keeper" title="No executions this week">
          Keepers appear here as they run jobs.
        </Empty>
      ) : (
        <div className="table compact leaderboard" role="table" aria-label="Keeper leaderboard">
          <div className="table-head" role="row">
            <span role="columnheader">#</span>
            <span role="columnheader">Keeper</span>
            <span role="columnheader" className="num">
              Runs
            </span>
            <span role="columnheader" className="num">
              Failed
            </span>
            <span role="columnheader" className="num">
              Avg. lateness
            </span>
            <span role="columnheader" className="num">
              Earned
            </span>
          </div>
          {rows.slice(0, 10).map((row, i) => (
            <div key={row.keeper} className="table-row static board-row" role="row">
              <span role="cell" className="rank">
                {i + 1}
              </span>
              <span role="cell">
                <Address value={row.keeper} />
                {row.keeper === account && <span className="tag">You</span>}
              </span>
              <span role="cell" className="num">
                {row.runs}
              </span>
              <span role="cell" className="num muted-cell">
                {row.failedRuns}
              </span>
              <span role="cell" className="num muted-cell">
                {formatDuration(row.averageLateness)}
              </span>
              <span role="cell" className="num mono">
                {formatAmount(row.earned)} XLM
              </span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
