# ADR-007: Job chaining lives in the registry, not in resolvers

- **Status:** Accepted
- **Date:** 2026-10-07

## Context

Some jobs only make sense after another job has run: harvest rewards, then compound them. The follower should run exactly once per run of its leader.

Resolvers already let a job wait for a condition, so the obvious design is a resolver that checks whether the leader has run. That cannot work. When the registry asks a resolver `should_run`, the resolver cannot call back into the registry to read the leader's state, because Soroban forbids contract re-entry.

## Decision

A job can set `after: Some(leader_id)`. The registry tracks it in the follower's `JobState`:

- `leader_runs` is the leader's run count the last time the follower ran, starting from the leader's count when the link is made, so earlier leader runs do not count.
- The follower is due only when the leader's `runs` is greater than `leader_runs` (`dependency_met`). Otherwise `execute` fails with `AwaitingDependency`.
- If the leader is cancelled, the follower waits until its owner removes or changes the dependency with `update_job`.

## Alternatives considered

- **A resolver that reads the registry.** Re-entry is forbidden, so the call fails.
- **A resolver that keeps its own copy of the leader's progress**, updated by the leader's target. Every leader target would need to know about its followers, and the copy can drift from the registry.
- **Leave ordering to keepers.** Nothing on-chain would stop the follower from running before the leader, or twice.

## Consequences

- Checking the dependency costs one extra read, of the leader's `JobState`, which the registry already owns.
- A job has at most one leader. A chain of three is two links.
- Jobs with an `after` dependency never record missed windows ([ADR-005](005-no-stake-for-missed-windows.md)), since the leader can block them without any trace on the follower.

## References

- `contracts/registry/src/lib.rs`: `dependency_met`
- [Architecture: chaining jobs](../architecture.md#chaining-jobs)
- Released in v0.3.0, with the automation examples in `contracts/examples`
