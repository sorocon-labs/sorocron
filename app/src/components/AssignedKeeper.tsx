import { useEffect, useState } from "react";
import { formatDuration, type Job } from "@sorocron/sdk";
import { useRegistry } from "../state/registry";
import { Icon } from "./Icon";
import { Address, relative } from "./ui";

/**
 * Who may run the job's next run (#233). With assigned windows on
 * (`config.grace_period > 0`), only `assigned_keeper(job_id)` can run it for
 * `grace_period` seconds after it is due; then any keeper can. Renders nothing
 * when windows are off, so owners only see it when it explains a wait.
 */
export function AssignedKeeper({ job, now }: { job: Job; now: bigint }) {
  const { cron, config } = useRegistry();
  const grace = config?.grace_period ?? 0n;
  const [assigned, setAssigned] = useState<{ key: string; keeper?: string }>();
  // The assignment depends on the job's run count, so refetch after each run.
  const key = `${job.id}:${job.runs}:${job.next_run}`;

  useEffect(() => {
    if (grace === 0n || typeof cron?.assignedKeeper !== "function") return;
    let live = true;
    cron.assignedKeeper(job.id).then(
      (keeper) => live && setAssigned({ key, keeper }),
      () => live && setAssigned({ key, keeper: undefined }),
    );
    return () => {
      live = false;
    };
    // `key` stands for the job id, run count and next run.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, grace, cron]);

  if (grace === 0n || assigned?.key !== key) return null;

  const windowEnds = job.next_run + grace;
  let text;
  if (!assigned.keeper) {
    text = <>Assigned windows are on, but no keeper is reserved for this job's next run, so any staked keeper can run it.</>;
  } else if (now < job.next_run) {
    text = (
      <>
        The next run is reserved for <Address value={assigned.keeper} /> for {formatDuration(grace)} after it's due, until{" "}
        {relative(windowEnds, now)}. After that, any keeper can run it.
      </>
    );
  } else if (now < windowEnds) {
    text = (
      <>
        Only <Address value={assigned.keeper} /> can run this job until its window ends {relative(windowEnds, now)}. Then any keeper can.
      </>
    );
  } else {
    text = (
      <>
        <Address value={assigned.keeper} />
        's window for this run ended {relative(windowEnds, now)}, so any keeper can run it now.
      </>
    );
  }

  return (
    <div className="callout" role="region" aria-label="Assigned keeper">
      <Icon name="shield" size={16} />
      <span>{text}</span>
    </div>
  );
}
