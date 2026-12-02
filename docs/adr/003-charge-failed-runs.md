# ADR-003: A run whose target fails is charged and recorded

- **Status:** Accepted
- **Date:** 2026-10-07

## Context

Before registry v4, a failing target made `execute` return `TargetFailed` and nothing was written. A job whose target always failed stayed due forever. Every keeper kept simulating it and finding it failed, and the keeper that submitted it paid the network fee and earned nothing.

Charging for failed runs raises a question: could a keeper fake a failure to collect fees without doing the work?

## Decision

The registry calls the executor with `try_execute`. If the target fails, the run still counts:

- the fee is charged and paid to the keeper;
- the schedule advances;
- the job's consecutive failure count goes up;
- the `JobExecuted` receipt records `success = false` and a hash of the error.

After `max_failures` consecutive failures (3 by default, `0` disables it), the job pauses itself with a `JobDeactivated` event. A successful run resets the count, and so does the owner resuming the job.

A keeper cannot fake a failure, because Soroban gives it no lever to cause one:

- Starving the call of CPU or memory budget is not recoverable by `try_call`. The whole transaction fails, including the keeper's fee.
- Leaving an entry out of the transaction footprint is also not recoverable.

Both are classified as non-recoverable by `HostError::is_recoverable` in `soroban-env-host`. What remains is a target that genuinely fails in the current state, which is the owner's to fix.

## Alternatives considered

- **Revert, as before v4.** Leaves broken jobs due forever and keepers unpaid for the work.
- **Charge, but never pause.** A job that will never succeed would spend its whole balance on failures.
- **Pay keepers for failures from a protocol fund.** Moves the cost of a broken job from its owner to everyone else.

## Consequences

- A broken job costs its owner at most `max_failures` fees before it stops.
- `TargetFailed` (23) is no longer returned. Error codes are only ever appended, so it stays in the list.
- In `execute_batch`, a failed target is recorded the same way and the rest of the batch runs. A property test checks that a batch leaves the same state as the same `execute` calls in order.
- The owner alerts in `sorocron jobs monitor` fire once when a job pauses itself after failures.

## References

- `contracts/registry/src/lib.rs`: the run path and the receipt
- [security.md: failure charging](../security.md#failure-charging)
- [Architecture: failures and receipts](../architecture.md#failures-and-receipts)
- Released in v0.3.0 (registry v4)
