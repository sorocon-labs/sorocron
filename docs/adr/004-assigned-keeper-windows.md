# ADR-004: Each run has an assigned keeper, chosen by hash

- **Status:** Accepted. The stake penalty for a missed window is superseded by [ADR-005](005-no-stake-for-missed-windows.md).
- **Date:** 2026-10-07

## Context

With first come, first served, the fastest bot wins every fee. Every other keeper simulates the same due jobs and loses the race, so it pays for simulations that never earn anything. Keepers that cannot win have no reason to stay, and a network with one keeper is one outage from no keepers.

## Decision

`set_keeper_windows(grace_period)` turns on assigned windows (`grace_period = 0`, the default, keeps first come, first served):

1. Each run of each job has an assigned keeper: `sha256(job_id, runs) % n` over the job's keeper allowlist, or over the rotation if it has none. The rotation holds staked keepers in staking order, up to 64.
2. For `grace_period` seconds after `next_run`, only the assigned keeper may execute (`NotAssignedKeeper`).
3. After the window, anyone may.
4. An assigned keeper that cannot execute (unbonding, or below `min_stake`) is skipped, and the run is open to everyone.

`assigned_keeper(job_id)` returns the keeper for the next run, so each keeper knows ahead of time which runs are its own.

As first shipped, a keeper that let its window pass lost up to `slash_bps` of its stake (at most 10%) to the keeper that ran the job instead. [ADR-005](005-no-stake-for-missed-windows.md) removed that.

## Alternatives considered

- **Keep first come, first served.** Still available, and still the default.
- **Ledger randomness (`env.prng()`).** The choice would only be known inside the transaction, so keepers could not tell in advance which runs to simulate. A hash of the job id and run count is known as soon as the previous run lands.
- **A per-job round-robin counter.** Needs another write on every run. The run count that already exists does the same job.

## Consequences

- Fees spread across keepers, and each keeper simulates only its own runs plus overdue ones.
- The assignment is deterministic and public, so anyone can check who should have run a job.
- The rotation is capped at 64 keepers. Later keepers can still run any job after its window.
- A window is at most a day, so a job never waits more than a day past its due time for a keeper.

## References

- `contracts/registry/src/lib.rs`: `assigned_keeper_for`, `assigned_keeper`, `set_keeper_windows`
- [Architecture: assigned windows](../architecture.md#assigned-windows)
- Released in v0.3.0 (registry v4)
