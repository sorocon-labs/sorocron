# ADR-008: Contracts are kept alive by an ordinary job

- **Status:** Accepted
- **Date:** 2026-09-15

## Context

Stellar archives contract entries whose TTL runs out, and an archived contract stops working until someone restores it. Extending TTL is permissionless, but somebody has to remember to do it, and forgetting breaks production. This is the kind of chore SoroCron exists to automate.

## Decision

`contracts/ttl-guardian` exposes `extend(contract, threshold, extend_to)`, plus `extend_many` for up to 20 contracts. It extends the contract's instance and code TTL to `extend_to` whenever it has dropped below `threshold`, and does nothing otherwise. `extend_to` is capped at the network maximum.

Keeping a contract alive is then an ordinary SoroCron job that targets the guardian, paid from the job's deposit like any other:

```text
target:   <ttl-guardian>
function: extend
args:     [contract_to_protect, threshold_ledgers, extend_to_ledgers]
interval: 86400
```

## Alternatives considered

- **The registry extends every target's TTL on every run.** Every job would pay for it whether it needs it or not, and it still could not reach the target's persistent storage.
- **A bot run by the project.** Someone would have to run and fund it indefinitely, and it would be a single point of failure.

## Consequences

- The protocol never has to run its own bot, and each owner pays for the contracts they want kept alive.
- A contract can extend another contract's instance and code, not its persistent storage. Contracts that need persistent entries kept alive expose their own permissionless `extend_ttl` and schedule that. `contracts/examples/self-extending` shows the pattern, with a test that the data lapses when the job is removed.
- Since protocol 23 archived entries can be restored automatically, but the transaction that touches them pays the restore fee. Keeping them alive is cheaper and does not surprise the next user with that fee.

## References

- `contracts/ttl-guardian/src/lib.rs`
- `contracts/registry/src/test.rs`: `guardian_job_keeps_target_contract_from_being_archived`
- [Architecture: TTL Guardian](../architecture.md#ttl-guardian)
- [#4](https://github.com/sorocon-labs/sorocron/issues/4), released in v0.2.0
