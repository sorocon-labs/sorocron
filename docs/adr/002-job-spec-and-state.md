# ADR-002: A job is stored as a spec and a separate state

- **Status:** Accepted
- **Date:** 2026-10-07

## Context

A job has two kinds of data:

- what the owner set up: target, function, arguments, schedule, fees, limits, resolver, keeper allowlist and leader job;
- what changes on every run: next run time, balance, run count and failure count.

Up to registry v3, both were one `Job` entry, so every run rewrote the whole entry, arguments included. Ledger writes are charged per byte, and `execute` is the call keepers make most often.

## Decision

Store each job as two persistent entries:

- `Job(u64)` holds the `JobSpec`, written when the job is created or updated;
- `JobState(u64)` holds the `JobState`, the only entry a run writes.

Views combine both into the `Job` type, so clients see one job as before.

## Alternatives considered

- **One entry, as before.** Every run pays to rewrite the arguments and the rest of the setup.
- **One entry per field.** Each extra entry adds a ledger read to every run, and ledger reads are charged per entry as well as per byte.

## Consequences

- Measured with `cargo run -p sorocron-bench` (see [costs](../costs.md)), `execute` writes 15% fewer bytes for a one-argument job and the same amount for a job with 1 KB of arguments, and `execute_batch` of five jobs writes 41% less.
- A run reads two entries instead of one.
- The storage layout changed, so v3 deployments were redeployed rather than upgraded. Later layout changes follow the migration policy in [security.md](../security.md#upgrades-and-migrations).
- Every read and write of either entry extends its TTL, so an active job never gets archived.

## References

- `contracts/registry/src/types.rs`: `JobSpec`, `JobState`
- `contracts/registry/src/storage.rs`
- `contracts/bench/src/main.rs`
- [Architecture: data model](../architecture.md#data-model)
- Released in v0.3.0 (registry v4)
