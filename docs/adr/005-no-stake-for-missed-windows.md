# ADR-005: Missing a window never costs stake

- **Status:** Accepted. Supersedes the stake penalty in [ADR-004](004-assigned-keeper-windows.md).
- **Date:** 2026-10-16

## Context

Registry v4 took up to 10% of a keeper's stake when it let its assigned window pass, and paid it to whichever keeper ran the job instead.

KupiaSec reported in October 2026 that this could be exploited. Whether a run can happen during a window depends on things the job's owner controls. An attacker who was also a staked keeper could:

1. create a job assigned to the victim;
2. keep it from running through the victim's window, with a resolver that says no, by pausing the job, by draining its balance, or by adding the victim to the allowlist only after the window;
3. run it the moment the window closed, and collect 10% of the victim's stake on every run.

Even without those tricks, an owner can make a job unprofitable or expensive to run, which keeper bots rightly skip. Not running a job never proves a keeper misbehaved.

## Decision

Since registry v5, missing a window only updates the keeper's record (`missed`, `recent_miss_bps` in `keeper_stats`), and only when the keeper really had its whole window:

- Jobs with a resolver or an `after` dependency never record misses, because either can block a run without leaving a trace.
- The window counts from the latest of the run's due time and the last change that could have blocked it: the owner pausing, resuming, funding, withdrawing from or updating the job, or the admin unpausing the registry or un-halting the target.
- It also restarts when who the run is assigned to changes: a keeper joining the rotation, unbonding or becoming eligible, or the admin changing windows or the minimum stake.

`slash_bps` stays in `Config`, always 0, so stored configs still decode. `set_keeper_windows` takes only the window length, capped at a day. `KeeperSlashed` is replaced by `KeeperMissedWindow`.

## Alternatives considered

- **Keep slashing, but detect owner interference.** Every lever above would need its own detection, and an owner can always make a job not worth running. Each missed lever is a way to steal stake.
- **Slash only for jobs without resolvers or allowlists.** Pausing, draining and updating would still be available to an attacker.

## Consequences

- No owner action can move another keeper's stake.
- Owners judge keepers by their recorded misses and lateness instead, and can pick keepers with an allowlist.
- Someone could stake small amounts to keep restarting windows. That only stops misses from being recorded, and a run whose due-time window has passed stays open to every keeper.
- The testnet registry was upgraded in place from v4 to v5 on 2026-10-16.

## References

- [security.md: missed windows](../security.md#missed-windows)
- Tests: each attack is played in `contracts/registry/src/test_security.rs`; allowlist swaps and rotation changes in `contracts/registry/src/test_review.rs`
- [#144](https://github.com/sorocon-labs/sorocron/pull/144)
