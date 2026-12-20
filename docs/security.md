# Security model

> SoroCron has **not been audited**. Do not use it with real funds on mainnet yet.

## What SoroCron is for

SoroCron automates **functions that are safe for anyone to call at any time**, the kind that only need *someone* to call them:

- `release_vested()` once tokens have vested
- `liquidate(position)` once a position is unhealthy
- `harvest()` / `compound()` / `rebalance()`
- `execute_proposal(id)` once a DAO timelock expires

The target contract itself must enforce whether the call is valid. SoroCron only decides **when** it is called.

## Invoker authority and the executor split

In Soroban, when contract A calls contract B, `A.require_auth()` succeeds inside B automatically. If the registry called targets itself, every job would run with the authority of the contract that custodies all job deposits and keeper stakes. For example, a job targeting `token.transfer(registry → attacker)` would drain it.

SoroCron separates the two roles:

| Contract | Holds funds | Calls targets |
|---|---|---|
| Registry (`contracts/registry`) | yes | never |
| Executor (`contracts/executor`) | no | yes, and only when the registry asks |

Targets only ever see the executor as their invoker, and the executor owns nothing. The test `targets_cannot_use_registry_authority` proves that a job targeting a token the registry holds cannot move it.

The executor is connected once with `set_executor` and can never be swapped, so users can verify which executor their jobs run through.

Consequences for integrators:

1. **Never give the executor (or the registry) privileges.** Don't make either an admin, owner, or allow-listed caller of your contract. Any job owner can schedule any call, so a privilege granted to the executor is granted to everyone.
2. **Defence in depth:** jobs still may not target the registry, the executor, or the fee and stake tokens (`ForbiddenTarget`), checked both when a job is created and when it runs (a job created before `set_executor` could otherwise aim at the executor's address).

`test_review.rs` plays the ways a target might try to reach escrowed funds: calling the fee token to transfer, approve or burn the registry's balance, and asking the executor to make that call for it. All fail, and the run is recorded as a failed run paid from the job's own balance. Nobody but the registry can call the executor.

## Other properties

| Property | How |
|---|---|
| No re-entrancy | Soroban forbids contract re-entrancy. The target can't call back into the registry while a run is in progress. |
| Users can always exit | `cancel_job`, `withdraw_job_balance`, `begin_unbonding`, `withdraw_stake` and `withdraw_stakes` work while the registry is paused or a target is halted. |
| Bad resolvers can't break keepers | Resolvers are called with `try_invoke_contract`; failures count as "not ready". |
| Broken targets stop costing keepers | Failed runs are charged and recorded, and a job pauses itself after `max_failures` consecutive failures. |
| Compromised targets can be cut off | `set_target_halted` stops every job calling a contract without pausing the registry. |
| No state archival of live data | TTLs are extended on every read/write. |
| Fee accounting | See the invariant below. |

## Fee accounting invariant

When the fee and stake token are the same:

```text
registry token balance == sum(live job balances) + sum(registered keepers' stakes)
```

Every token that enters (deposits, funding, stake) is credited to exactly one job or keeper, and every token that leaves (keeper fees, protocol fees, refunds, withdrawals) is debited from exactly one of them. `contracts/registry/src/invariants.rs` checks this after every step of random operation sequences: creates, funding, withdrawals, cancellations, single and batched executions (with failing targets and fee ramps), staking, unbonding, epoch settlement and clock jumps, with protocol fees and assigned windows enabled. CI runs 1,000 generated cases on every pull request. The same test fails if any call errors outside the registry's own error codes.

## Missed windows

Up to v4, a keeper that let its assigned window pass lost up to 10% of its stake to whichever keeper ran the job instead. That was exploitable (reported by KupiaSec in October 2026): whether a run is possible during a window depends on things the job's owner controls. An attacker who was also a staked keeper could create a job assigned to a victim, keep it from running through the victim's window (a resolver that says no, pausing the job, draining its balance, or adding the victim to the allowlist only after the window), then run it the moment the window closed and collect 10% of the victim's stake per run. Even without any of those tricks, an owner can make a job unprofitable or expensive to run, which keeper bots rightly skip.

Not running a job never proves a keeper misbehaved, so since v5 missing a window never costs stake. The `slash_bps` setting is gone (the field stays in `Config`, always 0, so stored configs decode), and `set_keeper_windows` takes only the window length, capped at a day.

Misses are still recorded in `keeper_stats` (`missed`, `recent_miss_bps`) so owners can judge keepers, but only when the keeper really had its whole window:

- Jobs with a resolver or an `after` dependency never record misses, since either can block a run without leaving a trace.
- The window counts from the latest of the run's due time and the last change that could have blocked it: the owner pausing, resuming, funding, withdrawing from or updating the job, the admin unpausing the registry or un-halting the target. Per-job timestamps live in temporary storage, which can't be archived, so recording a miss never needs a state restore.
- It also counts from the last change in who a run is assigned to: a keeper joining the rotation, starting to unbond or becoming eligible by staking, or the admin changing windows or the minimum stake. Each reassigns some runs, and a keeper handed a run part way through its window didn't have the whole window. Only miss-counting restarts: a run whose due-time window has passed stays open to every keeper, so nobody can hold jobs back by changing the rotation. Someone could stake small amounts to keep restarting windows, which only stops misses from being recorded.

`test_security.rs` plays each of those attacks and checks that the victim keeps its full stake and record; `test_review.rs` does the same for owners swapping the allowlist and for rotation, eligibility and window changes, and checks that an update mid-window can't strand a job's balance.

## What keepers sign

A keeper signs the transaction its simulation produced, and simulation records every authorization the call asks for. A job's target can ask for the executing keeper's own authorization, for example `token.transfer(keeper, attacker, amount)`, and that request would sit under the keeper's signature, nested inside its authorization of the registry call. The executor split keeps targets away from the registry's authority, but it can't stop them asking the keeper for its own; only the signer can refuse. Legitimate runs need the keeper's authorization for exactly one thing, `registry.execute` or `execute_batch`, so both reference keepers (through the SDK's `checkKeeperAuth`, and `check_auth` in `keeper-rs`) refuse to sign anything else, and any custom keeper must do the same. The same applies to channel accounts, which a target could also ask to pay. `test_security.rs` shows a target emptying a keeper that signs everything, and failing against one that signs only the registry call.

## Batches and bad jobs

A job whose target or resolver exhausts the compute budget, asks for the keeper's authorization, or needs a restore the keeper won't pay for makes the whole `execute_batch` simulation fail (budget errors can't be caught on-chain, by design). Keepers therefore split a failing batch until the job is alone, run the rest, and set the job aside for 30 ticks. Registry-wide errors (paused, keeper not staked) and network errors aren't split.

Inside the registry, a batch runs its jobs in order, each seeing what the ones before it changed (a leader's new run, the keeper's updated stats), and a job that can't run is skipped before anything is written. A property test in `test_review.rs` checks that `execute_batch` leaves exactly the same job states, keeper stats and token balances as the same `execute` calls one after another, over generated jobs with fee ramps, run limits, resolvers, dependencies, allowlists, assigned windows, protocol fees and repeated ids.

## Failure charging

A run whose target fails is still charged, because the keeper did the work and paid the network fee for it, and refusing to pay would leave a broken job due forever, wasting every keeper's simulations. Could a keeper fake a failure to collect fees for free? Soroban makes the two levers unavailable:

- **Starving the call of budget:** running out of CPU or memory budget is not recoverable by `try_call`. The whole transaction fails, including the keeper's fee.
- **Omitting storage from the footprint:** accessing an entry outside the transaction footprint is also non-recoverable.

Both are classified non-recoverable in `soroban-env-host` (`HostError::is_recoverable`). What remains is a target that genuinely fails in the current state, which is the owner's to fix. After `max_failures` consecutive failures the job pauses, which bounds what a broken job can spend.

## Upgrades and migrations

Upgrades are timelocked. The admin announces new code with `propose_upgrade(wasm_hash)`, which emits `UpgradeProposed` with the time it becomes available, and can only install it with `apply_upgrade()` once `upgrade_delay()` seconds have passed. The delay can't be shorter than `unbonding_period + unbonding_epoch`, the longest a keeper can need to unbond and withdraw, so everyone who disagrees with an upgrade can leave before it runs: job owners can cancel or withdraw at any time, keepers can unbond and withdraw within the delay. The admin can lengthen the delay with `set_upgrade_delay` or withdraw the announcement with `cancel_upgrade`. Lengthening the epoch or the delay after an announcement pushes the pending upgrade back, and shortening them again never brings it forward, so keepers who start unbonding after an announcement always get out first. Keepers that were already unbonding under a longer epoch the admin has since shortened aren't covered. Storage and the contract address are kept, and an `Upgraded` event records the new hash and the previous `version()`. The test `upgrade_to_real_wasm_preserves_state` uploads the built WASM, upgrades to it and checks that jobs, keepers and config survive and keep working.

Policy:

- **The admin key must still be a multisig in production.** The delay gives users time to leave, but anyone who doesn't watch for `UpgradeProposed` events could miss it, and the admin's other powers (pausing, halting targets, fees) take effect immediately.
- Every interface change bumps `version()`. Clients check it before relying on new functions.
- Storage layout changes need a migration plan in the upgrade's pull request: either new keys alongside old ones, or a one-off migration function that is removed in the following release. v4 changed the job layout, so v3 deployments are redeployed rather than upgraded.
- Error codes and event fields are only ever appended.

## Known limitations

- **Admin trust:** the admin can pause the registry, halt targets, change `min_stake`, set the protocol fee (capped at 10%), assigned windows (at most a day), unbonding epochs (at most 30 days) and the minimum job interval (at most 30 days), connect the executor once and announce upgrades. The admin cannot move escrowed funds except through an upgrade, and an upgrade can't run until users have had time to withdraw. Handover uses a two-step `propose_admin` / `accept_admin` flow.
- **Rotation size:** every staked keeper takes part in assigned windows. Staking reads every page of the rotation and unbonding rewrites the pages after the keeper, so with thousands of keepers those two calls get expensive; running jobs does not.
- **Keeper costs for jobs paid in other tokens.** When fees aren't in XLM the keeper can't compare them with the network cost, so it relies on `MAX_COST_PER_JOB_STROOPS` instead of a profit check.
- **An owner's job list grows with every job.** `jobs_by_owner` is one entry per owner; an owner with thousands of live jobs makes their own `create_job` and `cancel_job` more expensive. `jobs_by_owner_page` caps each returned page, but the list remains one growing storage entry. It can't be grown by anyone else.
- **Missed windows are a signal, not proof.** An owner can still make a job unprofitable or expensive to run, which keepers skip, and a miss is then recorded. Don't judge a keeper on misses alone.
- **Recent reputation** (`recent_lateness`, `recent_miss_bps`) is a moving average where each run counts for 1/8, not an exact window, and misses are weighed against executions of any job, not only the keeper's assigned runs.

See the [threat model](threat-model.md) for a structured list of threats and open risks.

## Reporting a vulnerability

Please **do not open a public issue**. Use GitHub's private vulnerability reporting (Security tab → "Report a vulnerability") on this repository.
