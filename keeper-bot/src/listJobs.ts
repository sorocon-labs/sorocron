import type { Job } from "@sorocron/sdk";

export interface JobsListClient {
  allJobs(): Promise<Job[]>;
  jobsOf(owner: string): Promise<Job[]>;
}

/**
 * Load only an owner's jobs with the SDK's `jobsOf` (`jobs_by_owner`, then
 * `get_job` with a concurrency cap) when filtering by owner, falling back to
 * `allJobs` only when listing the full registry (#206, #328).
 */
export async function loadJobsForList(cron: JobsListClient, owner?: string): Promise<Job[]> {
  return owner ? cron.jobsOf(owner) : cron.allJobs();
}
