# Module: examples

Label: `module:examples`

Example targets and resolvers that show what to automate with SoroCron, plus the Soroswap integration replays and the tutorials built on them.

## Paths

| Path | What it holds |
|---|---|
| `contracts/examples/<name>` | 14 example contracts, each a workspace member with its own tests |
| `contracts/examples/README.md` | What each example calls or checks, and how to schedule it |
| `integration-tests/soroswap` | Replays of the `dca` and `limit-order` examples against real Soroswap router WASM (a separate Cargo workspace) |
| `docs/tutorials/dca.md`, `docs/tutorials/limit-order.md`, `docs/tutorials/liquidation.md`, `docs/tutorials/ttl-guardian.md` | Step-by-step tutorials |

Targets: `counter`, `vesting`, `dca`, `subscription`, `limit-order`, `liquidation-position`, `timelock`, `self-extending`.
Resolvers: `flag-resolver`, `price-resolver`, `oracle-trigger`, `composite-resolver`, `rebalance-resolver`, `timelock-resolver`, `nft-floor-trigger`.

## Build and test

```bash
cargo test -p sorocron-example-price-resolver     # one example
stellar contract build                            # all WASM

# Soroswap replays (needs the dca and limit-order WASM copied in first, as CI does)
cargo test --manifest-path integration-tests/soroswap/Cargo.toml
```

Every example test goes through a real registry, executor and keeper using [`contracts/testkit`](../../contracts/testkit).

## Adding an example

1. Create `contracts/examples/<name>` with `Cargo.toml` and `src/lib.rs`, and add it to `members` and `default-members` in the root `Cargo.toml`.
2. Test it through `testkit` so the job runs end to end.
3. Add a row to the table in `contracts/examples/README.md`.
4. Run `stellar contract build && bash scripts/contract-snapshots.sh` and commit the new interface snapshot.
