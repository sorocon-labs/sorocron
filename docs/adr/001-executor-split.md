# ADR-001: Targets are called through an executor that holds no funds

- **Status:** Accepted
- **Date:** 2026-09-15

## Context

The registry custodies every job's deposit and every keeper's stake. In Soroban, when contract A calls contract B, `A.require_auth()` succeeds inside B without any signature. If the registry called job targets itself, every target would run with the registry's authority. A job aimed at `token.transfer(registry, attacker, amount)` would drain it.

Any job owner can schedule any call, so the authority a target sees has to be worth nothing.

## Decision

Split the two roles between two contracts:

| Contract | Holds funds | Calls targets |
|---|---|---|
| Registry (`contracts/registry`) | yes | never |
| Executor (`contracts/executor`) | no | yes, and only when the registry asks |

- The executor stores the registry's address at construction, and `execute` begins with `registry.require_auth()`, so nobody else can drive it.
- The registry connects the executor once with `set_executor`. It can never be replaced, so users can check which executor their jobs run through.
- As defence in depth, a job may not target the registry, the executor, or the fee and stake tokens (`ForbiddenTarget`). That is checked when the job is created and again when it runs.

## Alternatives considered

- **The registry calls targets, with a deny-list.** The deny-list would have to name every contract where the registry's authority means something: every token it holds, and any contract a future feature makes it a user of. Missing one loses funds.
- **Keep funds in a separate vault and let the registry call targets.** The registry would still have to authorize transfers out of the vault, so a target could ask the registry for the same thing indirectly.

## Consequences

- Targets only ever see the executor as their invoker, and the executor owns nothing.
- Integrators must never give the executor or the registry a privilege, such as an admin role or an allow-list entry: any job owner could use it. [security.md](../security.md#invoker-authority-and-the-executor-split) says so.
- Every run makes one more cross-contract call, which is in the measured costs in [costs.md](../costs.md).
- `is_due` returns `false` until an executor is connected (`ExecutorNotSet`).

## References

- `contracts/executor/src/lib.rs`
- `contracts/registry/src/executor.rs`
- Tests: `targets_cannot_use_registry_authority` in `contracts/registry/src/test.rs`; the attempts to reach escrowed funds in `contracts/registry/src/test_review.rs`
- [#1](https://github.com/sorocon-labs/sorocron/issues/1), released in v0.2.0
