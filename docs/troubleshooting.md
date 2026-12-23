# Troubleshooting

## Building

**`error: soroban-sdk requires stellar-cli vX.Y.Z+ to build a contract`**
Your Stellar CLI is older than the soroban-sdk in `Cargo.toml` needs. Install the version CI uses (`stellar/stellar-cli@...` in `.github/workflows/ci.yml`): `cargo install --locked stellar-cli --version <version>`.

**`This repository needs Stellar CLI X.Y.Z or newer`, or `xdr value max length exceeded`**
Your Stellar CLI is missing or too old to read the contracts' specs. `scripts/contract-snapshots.sh` prints the `cargo install` command for the version it needs.

**`can't find crate for core` or a missing `wasm32v1-none` target**
Run `rustup target add wasm32v1-none`.

**`No WASM in target/wasm32v1-none/release; run 'stellar contract build' first.`**
`scripts/contract-snapshots.sh` and the upgrade tests read the built WASM. Run `stellar contract build` before them.

**CI fails with "differs from contracts/interfaces"**
A contract's functions, errors or events changed, or a new Stellar CLI prints them differently. If the change is intended, run `stellar contract build && bash scripts/contract-snapshots.sh` and commit the snapshots.

**CI fails the WASM size budget**
A contract is over 60,000 bytes. Long `///` doc comments on exported items are copied into the WASM; see [costs](costs.md#wasm-size-budget) and `python scripts/spec-sizes.py`.

## Running a keeper

Registry errors are shown by name and code. The full list is in [architecture](architecture.md#error-codes). The common ones:

| Error | Why | Fix |
|---|---|---|
| `KeeperNotFound (#11)` | The key never staked | `npm run cli -- keeper stake <amount>` |
| `InsufficientStake (#12)` | Stake below `min_stake` | Stake more, or set `TOPUP_STAKE_TO_XLM` |
| `KeeperUnbonding (#13)` | The keeper started unbonding | Withdraw after the period and stake again |
| `NotAssignedKeeper (#27)` | Inside the grace period only the assigned keeper may run the job | Nothing; it opens to everyone after the window |
| `JobNotDue (#7)` | Another keeper ran it first, or the clock is behind | Nothing |

**The keeper sends nothing and logs `unprofitable`**
The job fees do not cover the network cost by `MIN_PROFIT_STROOPS`. Lower it, or ask job owners to raise `fee_per_run` (`suggestFee` in the SDK gives a fee that covers a keeper's cost).

**A job is skipped every tick for a while**
A batch failed because of that job (a broken target or resolver, a request for the keeper's authorization, or archived state). The keeper sets it aside for 30 ticks. Set `MAX_RESTORE_FEE_STROOPS` to let the keeper restore archived state it needs.

**`/healthz` returns 503**
The last successful tick is older than three poll intervals. Check RPC reachability, or give several endpoints in `STELLAR_RPC_URLS`.

## Local network

**`deploy` hangs or Friendbot fails**
stellar/quickstart takes a minute or two to become healthy. Wait until `curl -s -X POST -H 'Content-Type: application/json' -d '{"jsonrpc":"2.0","id":1,"method":"getHealth"}' http://localhost:8000/rpc` reports `healthy`.

## Dashboard

**Freighter signs on the wrong network**
The dashboard only works on testnet. Switch Freighter to Testnet; the app warns when the passphrase differs.

Still stuck? Open a [bug report](https://github.com/sorocon-labs/sorocron/issues/new?template=bug_report.yml) with the command, the full output and your versions.
