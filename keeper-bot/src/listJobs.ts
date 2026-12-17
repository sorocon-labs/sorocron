import type { Job } from "@sorocron/sdk";

export interface JobsListClient {
  allJobs(): Promise<Job[]>;
  jobsByOwner(owner: string): Promise<bigint[]>;
  getJob(id: bigint): Promise<Job | undefined>;
}

/**
 * Load only an owner's jobs via `jobs_by_owner` when filtering by owner,
 * falling back to `allJobs` only when listing the full registry (#206).
 */
export async function loadJobsForList(cron: JobsListClient, owner?: string): Promise<Job[]> {
  if (!owner) return cron.allJobs();
  const ids = await cron.jobsByOwner(owner);
  const jobs = await Promise.all(ids.map((id) => cron.getJob(id)));
  return jobs.filter((job): job is Job => job !== undefined);
}
