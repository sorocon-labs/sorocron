import { useEffect, useState } from "react";
import { formatAmount, formatDuration, type Execution, type Job } from "@sorocron/sdk";
import { describe, useRegistry } from "../state/registry";
import { Address, Badge, Card, Empty, Skeleton } from "./ui";

/** How many of a job's most recent runs the table shows (#227). */
export const RUN_HISTORY_LIMIT = 20;

// Run, time, keeper, fee, lateness, outcome.
const COLUMNS = { gridTemplateColumns: "4rem minmax(9rem, 1.2fr) minmax(8rem, 1fr) 7rem 7rem 6rem" };

/** "on time", or how late the run was. */
export function lateness(seconds: bigint): string {
  return seconds <= 0n ? "on time" : `${formatDuration(seconds)} late`;
}

/**
 * A job's last runs from its `JobExecuted` receipts: keeper, time, fee,
 * lateness and outcome. Refetched after each new run.
 */
export function RunHistory({ job }: { job: Job }) {
  const { cron } = useRegistry();
  const [state, setState] = useState<{ key: string; runs?: Execution[]; error?: unknown }>();
  const key = `${job.id}:${job.runs}:${job.failures ?? 0}`;
  const available = typeof cron?.jobExecutions === "function";

  useEffect(() => {
    if (!available) return;
    let live = true;
    cron!.jobExecutions(job.id, { limit: RUN_HISTORY_LIMIT }).then(
      (runs) => live && setState({ key, runs }),
      (error: unknown) => live && setState({ key, error }),
    );
    return () => {
      live = false;
    };
    // `key` stands for the job id and how many times it has run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, available, cron]);

  const current = state?.key === key ? state : undefined;
  const runs = current?.runs?.slice(0, RUN_HISTORY_LIMIT);

  return (
    <Card title="Runs" className="span-2" action={<span className="card-note">Last {RUN_HISTORY_LIMIT}</span>}>
      {!available ? (
        <Empty icon="alert" title="Run history isn't available">
          Connect to a registry to load this job's receipts.
        </Empty>
      ) : current?.error !== undefined ? (
        <Empty icon="alert" title="Couldn't load runs">
          {describe(current.error)}
        </Empty>
      ) : runs === undefined ? (
        <Skeleton rows={3} height={40} />
      ) : runs.length === 0 ? (
        <Empty icon="calendar" title="No runs yet">
          Runs appear here once a keeper executes this job. Only runs inside the RPC server's event retention window are shown.
        </Empty>
      ) : (
        <div className="table compact" role="table" aria-label="Run history">
          <div className="table-head" role="row" style={COLUMNS}>
            <span role="columnheader">Run</span>
            <span role="columnheader">Time</span>
            <span role="columnheader">Keeper</span>
            <span role="columnheader" className="num">
              Fee
            </span>
            <span role="columnheader" className="num">
              Lateness
            </span>
            <span role="columnheader">Outcome</span>
          </div>
          {runs.map((run) => (
            <div key={`${run.txHash}:${run.run}`} className="table-row static" role="row" style={COLUMNS}>
              <span role="cell" className="mono">
                #{run.run}
              </span>
              <span role="cell">{run.closedAt ? new Date(run.closedAt).toLocaleString() : `Ledger ${run.ledger}`}</span>
              <span role="cell">
                <Address value={run.keeper} />
              </span>
              <span role="cell" className="num mono">
                {formatAmount(run.fee)} XLM
              </span>
              <span role="cell" className="num muted-cell">
                {lateness(run.lateness)}
              </span>
              <span role="cell">{run.success ? <Badge tone="green">Succeeded</Badge> : <Badge tone="red">Failed</Badge>}</span>
            </div>
          ))}
        </div>
      )}
    </Card>
  );
}
