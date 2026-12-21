/**
 * Exit code of a keeper run (#318). With `--once` the process reports whether
 * its single pass worked, so cron, CI and Kubernetes CronJobs can see a
 * failed pass: 1 after a failed tick, 0 after a good one. The long-running
 * keeper keeps going after failed ticks, so it is unaffected.
 */
export function keeperExitCode(once: boolean, failedTicks: number): 0 | 1 {
  return once && failedTicks > 0 ? 1 : 0;
}
