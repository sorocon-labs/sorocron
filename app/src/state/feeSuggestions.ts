import type { FeeSuggestion, Job, SoroCron } from "@sorocron/sdk";

/** How long an estimate is reused; network costs move, so it can't be kept for the whole visit. */
const MAX_AGE_MS = 10 * 60_000;

const cache = new WeakMap<SoroCron, Map<string, { at: number; request: Promise<FeeSuggestion> }>>();

async function estimate(cron: SoroCron, job: Job): Promise<FeeSuggestion> {
  // `job.args` are decoded and have lost their types; simulate the call exactly as stored.
  const args = await cron.getJobArgs(job.id);
  if (!args) throw new Error(`Job #${job.id} no longer exists.`);
  return cron.suggestFee({ target: job.target, function: job.function, args });
}

/** What running `job` costs a keeper now. Cached per registry and job; a failed estimate is retried. */
export function cachedFeeSuggestion(cron: SoroCron, job: Job): Promise<FeeSuggestion> {
  let jobs = cache.get(cron);
  if (!jobs) cache.set(cron, (jobs = new Map()));
  const key = `${job.id}:${job.target}:${job.function}`;
  const known = jobs.get(key);
  if (known && Date.now() - known.at < MAX_AGE_MS) return known.request;
  const request = estimate(cron, job);
  jobs.set(key, { at: Date.now(), request });
  request.catch(() => jobs.delete(key));
  return request;
}
