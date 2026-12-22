import { useEffect, useState } from "react";
import type { Job } from "@sorocron/sdk";
import { useRegistry } from "./registry";

/**
 * The full job list, for pages that show registry-wide data (#335). Mounting
 * this asks the registry provider to load every job; while no page uses it,
 * polls only load the connected account's jobs.
 */
export function useAllJobs(): { jobs: Job[]; loading: boolean } {
  const { cron, jobs, loading, allJobsLoaded, watchAllJobs } = useRegistry();
  useEffect(() => watchAllJobs?.(), [watchAllJobs]);
  // Without a registry (e.g. a local network with no deployment) the list
  // never arrives, so there is nothing to wait for.
  return { jobs, loading: loading || (cron !== undefined && allJobsLoaded === false) };
}

/**
 * One job by id (#335): taken from whatever list already holds it, otherwise
 * fetched with `get_job` and fetched again after each registry refresh, so a
 * job page doesn't need the full list.
 */
export function useJob(id: bigint): { job?: Job; loading: boolean } {
  const { jobs, myJobs, incomingJobs, cron, updatedAt, loading } = useRegistry();
  const listed = [jobs, myJobs ?? [], incomingJobs ?? []].flat().find((j) => j.id === id);
  // `null` once the registry has said there is no such job.
  const [fetched, setFetched] = useState<{ id: bigint; job: Job | null }>();
  const canFetch = !listed && typeof cron?.getJob === "function";

  useEffect(() => {
    if (!canFetch || !cron) return;
    let cancelled = false;
    cron
      .getJob(id)
      .then((job) => !cancelled && setFetched({ id, job: job ?? null }))
      .catch(() => !cancelled && setFetched((prev) => (prev?.id === id ? prev : { id, job: null })));
    return () => {
      cancelled = true;
    };
  }, [canFetch, cron, id, updatedAt]);

  if (listed) return { job: listed, loading: false };
  const mine = fetched?.id === id ? fetched : undefined;
  return { job: mine?.job ?? undefined, loading: canFetch ? !mine : loading };
}
