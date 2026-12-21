# Chain two jobs with `after`

Some work only makes sense after other work: harvest a vault's rewards, *then* compound them. SoroCron chains jobs in the registry itself. A job created with `after: <leader job>` runs only once its leader has run again. This tutorial schedules the example
[`auto-compound`](../../contracts/examples/auto-compound) vault's `harvest` on an interval and `compound` as its follower. It then covers what happens to the follower when the leader stops.

```mermaid
flowchart LR
    K[Keeper] -- "execute(harvest job)" --> R[SoroCron registry]
    K -- "execute(compound job)" --> R
    R -- "harvest()" --> V[(auto-compound vault)]
    R -- "compound(), only after a new harvest" --> V
```

Why the registry and not a resolver: when the registry asks a resolver `should_run`, the resolver can't call back into the registry to read the leader's state, because Soroban forbids contract re-entry. See [ADR 007](../adr/007-chaining-in-the-registry.md).

## Prerequisites

- [Stellar CLI](https://developers.stellar.org/docs/tools/cli) 25.2+
- This repository with `npm ci` run at the root
- A funded testnet identity: `stellar keys generate me --network testnet --fund`
- The CLI configured for it:

  ```bash
  export STELLAR_NETWORK=testnet          # or local, for stellar/quickstart on :8000
  export STELLAR_SECRET_KEY=$(stellar keys secret me)
  ```

  The registry address comes from [`deployments/testnet.json`](../../deployments/testnet.json). On a local network, run `npm run deploy` first and it writes `deployments/local.json`.

## 1. Deploy the vault

```bash
stellar contract build --package sorocron-example-auto-compound
VAULT=$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/sorocron_example_auto_compound.wasm \
  --source me --network testnet)
echo $VAULT
```

`harvest()` adds 100 to the vault's `rewards`. `compound()` moves all rewards into `principal`. Both are permissionless and take no arguments.

## 2. Schedule the leader: `harvest`

```bash
npm run cli -- jobs create --target $VAULT --function harvest \
  --every 1h --fee 0.02 --runs 24
```

```text
A run costs a keeper about 0.0077257 XLM; suggested fee 0.012 XLM.
Created job #3, deposit 0.48 XLM.
```

Note the job id; it's `HARVEST` below. The CLI warns you if the fee is below what a run costs a keeper.

## 3. Schedule the follower: `compound`, `--after` the harvest

```bash
HARVEST=3
npm run cli -- jobs create --target $VAULT --function compound \
  --every 1h --fee 0.02 --runs 24 --after $HARVEST
npm run cli -- jobs show 4
```

```text
Job          #4
Call         C….compound(0 args)
Schedule     every 1h
Follows job  #3
```

The follower still has its own schedule: it must be due by time **and** have a new leader run to follow. Give it an interval no longer than the leader's. Otherwise it falls behind and skips leader runs (see below).

`jobs show` reports a follower as `due` once its time comes, even while it waits for the leader. The registry has the final say: until the leader runs again, `execute` on the follower fails with `AwaitingDependency` and a keeper simply skips it.

## 4. Watch them run

Keepers pick up both jobs. Follow each one as it runs:

```bash
npm run cli -- jobs watch $HARVEST    # each harvest
npm run cli -- jobs watch 4           # each compound, always after a harvest
```

Check the vault itself:

```bash
stellar contract invoke --id $VAULT --network testnet -- harvest_count
stellar contract invoke --id $VAULT --network testnet -- compound_count
stellar contract invoke --id $VAULT --network testnet -- principal
```

`compound_count` never exceeds `harvest_count`.

## How following works

The registry keeps one number per follower: the leader's run count when the follower last ran (`leader_runs`). It starts at the leader's count **when the link is made**, so leader runs from before you created the follower don't count.

- The follower is due only when the leader's `runs` is **greater** than that number. When the follower runs, the number moves up to the leader's current count.
- So the follower runs **at most once per leader run**, and never before the leader. With matching intervals that is exactly once per harvest.
- If the leader runs twice before the follower gets a turn, for example because the follower's interval is longer or it ran out of funds for a while, the follower runs **once** and catches up. It doesn't run twice to make up. For auto-compound that's harmless, because `compound()` moves *all* accrued rewards.

## When the leader stops

Per [ADR 007](../adr/007-chaining-in-the-registry.md), the follower depends only on the leader actually running.

| The leader is… | What the follower does |
|---|---|
| **Paused** (`jobs pause $HARVEST`) | Waits. Each attempt fails with `AwaitingDependency` and costs the follower nothing. After `jobs resume $HARVEST` and the next harvest, it runs again. |
| **Out of funds** | Same as paused. The leader can't run, so the follower waits, then resumes after `jobs fund $HARVEST <xlm>` and the next harvest. The follower needs its *own* balance too: funding the leader doesn't fund the follower. |
| **Cancelled** (`jobs cancel $HARVEST`) | Waits **indefinitely** (`AwaitingDependency`) with its balance intact. Remove the link with `jobs update 4 --after none` to make it an ordinary interval job, point it at a new leader with `--after <id>`, or `jobs cancel 4` for a refund. |

A follower never records missed keeper windows, because the leader can block it without any trace on the follower ([ADR 005](../adr/005-no-stake-for-missed-windows.md)).

## Longer chains

A job has at most one leader, so a chain of three is two links: `harvest` → `compound` (after harvest) → `report` (after compound). Each link behaves as described above.

## Clean up

```bash
npm run cli -- jobs cancel 4
npm run cli -- jobs cancel $HARVEST
```

Each cancel refunds the job's remaining balance.
