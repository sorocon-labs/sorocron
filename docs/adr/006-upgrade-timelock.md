# ADR-006: Upgrades wait longer than it takes to leave

- **Status:** Accepted
- **Date:** 2026-10-10

## Context

v0.3.0 added `upgrade` ([#11](https://github.com/sorocon-labs/sorocron/issues/11)), which let the admin install new code at once. The registry holds every job's deposit and every keeper's stake, so new code could change what happens to them before anyone had a chance to react.

Not being able to upgrade at all is not an option either: v5 shipped a security fix ([ADR-005](005-no-stake-for-missed-windows.md)) to the existing testnet registry in place.

## Decision

Upgrades are announced and then wait:

1. `propose_upgrade(wasm_hash)` emits `UpgradeProposed` with the time the code becomes available.
2. `apply_upgrade()` installs it once `upgrade_delay()` seconds have passed.
3. `cancel_upgrade()` withdraws the announcement.

`upgrade_delay()` is never shorter than `unbonding_period + unbonding_epoch`, the longest a keeper can need to unbond and withdraw. Job owners can cancel or withdraw at any time, so everyone who disagrees with an upgrade can leave before it runs.

The admin can lengthen the delay with `set_upgrade_delay`. Lengthening the epoch or the delay after an announcement pushes the pending upgrade back, and shortening them again never brings it forward.

## Alternatives considered

- **Immediate upgrades, as in v0.3.0.** Users find out after the fact.
- **No upgrades.** Every fix would mean a new registry, and every owner and keeper would have to move their jobs and stake.
- **A fixed delay.** A delay shorter than the unbonding period would let new code run while keepers are still locked in.

## Consequences

- An emergency fix also waits the delay. The admin's immediate powers, pausing the registry and halting a target, are what covers the time in between.
- The admin key must still be a multisig in production: the delay protects only people who watch for `UpgradeProposed`, and the admin's other powers take effect at once.
- The reference keeper raises an `upgrade_announced` alert, so keeper operators see announcements.
- Keepers that were already unbonding under a longer epoch that the admin has since shortened are not covered.
- `upgrade_to_real_wasm_preserves_state` uploads the built WASM, upgrades to it and checks that jobs, keepers and config survive.

## References

- `contracts/registry/src/lib.rs`: `propose_upgrade`, `apply_upgrade`, `cancel_upgrade`, `upgrade_delay`, `upgrade_delay_for`
- `contracts/registry/src/test_v4.rs`: `upgrade_to_real_wasm_preserves_state`
- [security.md: upgrades and migrations](../security.md#upgrades-and-migrations)
- [#109](https://github.com/sorocon-labs/sorocron/issues/109), [#126](https://github.com/sorocon-labs/sorocron/pull/126)
