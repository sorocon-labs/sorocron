# Module: contracts

Label: `module:contracts`

The on-chain core of SoroCron: the job registry, the executor that performs target calls, and the TTL Guardian.

## Paths

| Path | What it holds |
|---|---|
| `contracts/registry/src/lib.rs` | The `SoroCron` registry contract: jobs, scheduling, keeper staking, fees, admin and upgrades |
| `contracts/registry/src/schedule.rs` | Pure schedule math: interval and calendar (`Daily`, `Weekly`) next-run times, fee ramps |
| `contracts/registry/src/storage.rs` | Storage keys and TTL helpers; every persistent read or write extends its TTL here |
| `contracts/registry/src/types.rs` | `JobParams`, `Job`, `JobState`, `JobUpdate`, `Keeper`, `KeeperStats`, `Config` |
| `contracts/registry/src/errors.rs` | Contract error codes (append-only) |
| `contracts/registry/src/events.rs` | Typed `#[contractevent]` events, mirrored by `packages/sdk/src/registryEvents.ts` |
| `contracts/registry/src/executor.rs` | The registry's client for the executor contract |
| `contracts/registry/src/test*.rs`, `proptests.rs`, `invariants.rs` | Unit, security, property and invariant tests |
| `contracts/executor/src/lib.rs` | Fund-less executor: only the registry may call `execute(target, function, args)` |
| `contracts/ttl-guardian/src/lib.rs` | `extend` and `extend_many`, which extend a contract's instance and code TTL |
| `contracts/testkit/src/lib.rs` | Test harness that sets up a registry, executor and staked keeper in one call |
| `contracts/bench` | Resource cost benchmarks against the built WASM (`cargo run -p sorocron-bench --release`) |
| `contracts/interfaces/*.rs` | Generated interface snapshots, checked in CI |
| `contracts/wasm-sizes.txt` | WASM sizes, checked against a 60,000 byte budget |

## Build and test

```bash
cargo test                                   # all contracts
cargo test -p sorocron-registry              # one crate
PROPTEST_CASES=2048 cargo test -p sorocron-registry proptest
stellar contract build                       # release WASM
bash scripts/contract-snapshots.sh --check   # interfaces unchanged
```

## Rules

- Error codes in `errors.rs` are append-only. Never renumber or reuse one.
- A change to a function, error or event changes its snapshot. Rebuild, rerun `scripts/contract-snapshots.sh` and commit the result.
- Doc comments (`///`) on exported items are copied into the WASM. Keep them to one sentence; see [costs](../costs.md#wasm-size-budget).
- Checks, then effects, then interactions. Storage is updated before any cross-contract call or transfer.

## Further reading

- [Architecture](../architecture.md): data model, scheduling, fees, keepers, windows, failures, resolvers and error codes
- [Security model](../security.md) and [threat model](../threat-model.md)
- [Resource costs](../costs.md)
