# SoroCron

**SoroCron gives Soroban developers scheduled and conditional contract calls, run by an open network of staked keepers, so a protocol does not need its own cron server. It builds on the official Stellar tooling (the Stellar CLI, `@stellar/stellar-sdk`, Stellar RPC) and adds the automation layer they do not provide.**

[![CI](https://github.com/sorocon-labs/sorocron/actions/workflows/ci.yml/badge.svg)](https://github.com/sorocon-labs/sorocron/actions/workflows/ci.yml)
[![Coverage](https://img.shields.io/endpoint?url=https%3A%2F%2Fsorocon-labs.github.io%2Fsorocron%2Fcoverage.json)](https://github.com/sorocon-labs/sorocron/actions/workflows/ci.yml)
[![Security](https://github.com/sorocon-labs/sorocron/actions/workflows/security.yml/badge.svg)](https://github.com/sorocon-labs/sorocron/actions/workflows/security.yml)
[![Docs](https://img.shields.io/badge/docs-mdBook-informational)](https://sorocon-labs.github.io/sorocron/docs/)
![Soroban SDK](https://img.shields.io/badge/soroban--sdk-30.0.0-blue)
![Version](https://img.shields.io/badge/version-0.3.0-orange)
![License: MIT](https://img.shields.io/badge/license-MIT-green)

Soroban contracts can't run themselves: nothing happens on-chain until someone sends a transaction. Every protocol that needs recurring or conditional actions (vesting releases, liquidations, rebalancing, subscription charges, DAO execution, keeping state from being archived) ends up running its own private cron server, which becomes a centralized single point of failure.

SoroCron replaces those servers with an open network:

- **Job owners** schedule contract calls and prepay a fee per run in any SEP-41 token.
- **Keepers** stake tokens, watch for due jobs, execute them, and earn the fee.
- **Resolvers** let a job run only when an on-chain condition holds.
- **TTL Guardian** keeps any contract from being archived, as an ordinary scheduled job.

## Features

| | |
|---|---|
| ⏱️ **Flexible schedules** | Fixed intervals or calendar times (daily at 09:00 UTC, weekly on Mondays), start and end times, max runs; runs stay on their grid and missed runs never fire back-to-back |
| 🧠 **Conditional jobs** | Resolver contracts decide `should_run(job_id)`; broken resolvers block instead of breaking keepers |
| 🔗 **Job chaining** | A job can follow another and run once per leader run (harvest, then compound) |
| 🛡️ **Fund-less executor** | Targets are called by a contract that owns nothing, so jobs can never borrow the registry's authority |
| 🧊 **State archival protection** | TTL Guardian extends a contract's instance and code TTL on schedule |
| 🔒 **Keeper economics** | Staking with unbonding epochs, rotating assigned windows that record missed runs, an optional protocol fee, and fees that rise while a run waits |
| 🩺 **Failure handling** | Failed target calls are charged and counted; jobs pause after repeated failures; the admin can halt one target without pausing the registry |
| ⏸️ **Owner controls** | Fund, update, pause, resume or cancel jobs; refunds always available |
| 📦 **Batching** | Register up to 20 jobs with one transfer; keepers run up to 20 due jobs per transaction, skipping failures |
| 🚨 **Safe administration** | Emergency pause that never blocks exits; two-step admin handover; upgrades announced on-chain and delayed until keepers can unbond and leave |
| 🤖 **Keepers in TypeScript and Rust** | Event-indexed job tracking, channel accounts, fee bidding, webhook alerts and Prometheus metrics; Docker, systemd, Kubernetes and Helm ([guide](docs/guides/keeper-deployment.md)) |
| ⌨️ **CLI** | Create and manage jobs, stake and check keeper status from the terminal ([`keeper-bot`](keeper-bot/README.md)) |
| 🖥️ **Web dashboard** | Browse jobs, schedule and manage your own with Varial (formerly Freighter), xBull, Albedo, Lobstr or another Stellar wallet, stake as a keeper ([`app/`](app)) |
| 🧰 **TypeScript SDK and React hooks** | Typed client, schedule and argument builders, readable errors, event reading ([`@sorocron/sdk`](packages/sdk), [`@sorocron/react`](packages/react)) |
| 📚 **Docs, tutorials and examples** | A [documentation site](https://sorocon-labs.github.io/sorocron/docs/), DCA and limit-order tutorials, and 14 example contracts ([`contracts/examples`](contracts/examples)) |

## Live on testnet

The source of truth for these addresses is [`deployments/testnet.json`](deployments/testnet.json). The [release workflow](.github/workflows/release.yml) redeploys testnet on every release and whenever Stellar resets it, and opens a pull request with the new addresses.

| Contract | Address |
|---|---|
| Registry | [`CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4`](https://stellar.expert/explorer/testnet/contract/CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4) |
| Executor | [`CA7YGKMX4OZYNRMQWTLYZSG2WC52OWOCSV4XIQ75SX5LIRISTQIWMLCV`](https://stellar.expert/explorer/testnet/contract/CA7YGKMX4OZYNRMQWTLYZSG2WC52OWOCSV4XIQ75SX5LIRISTQIWMLCV) |
| TTL Guardian | [`CB7GKJSFY7PIESJW7JEPH4HHOAJ5XOCESWJPPWDGZ4REEQ2Y72YCDFGP`](https://stellar.expert/explorer/testnet/contract/CB7GKJSFY7PIESJW7JEPH4HHOAJ5XOCESWJPPWDGZ4REEQ2Y72YCDFGP) |
| Example target (counter) | [`CBYUUVNSCHQ7Q4X5XCPOP76UBDEXA6LO54F27LLXAZH5VMNXIN73MB7W`](https://stellar.expert/explorer/testnet/contract/CBYUUVNSCHQ7Q4X5XCPOP76UBDEXA6LO54F27LLXAZH5VMNXIN73MB7W) |
| Example resolver (flag) | [`CDYKTISS6TCWDPE2NJ5YVD3FJU6ULCZXLMSQE32XQTIICMCVDDIGHWXO`](https://stellar.expert/explorer/testnet/contract/CDYKTISS6TCWDPE2NJ5YVD3FJU6ULCZXLMSQE32XQTIICMCVDDIGHWXO) |

Fee and stake token: native XLM. Min keeper stake: 1 XLM. Unbonding: 1 hour.

On-chain proof:
[scheduled job executed](https://stellar.expert/explorer/testnet/tx/306d0f2fe8df1d19114d2a3a8a9eed3c06257151bf8fa2efaa09a2a41d3a5d06) ·
[TTL Guardian job executed](https://stellar.expert/explorer/testnet/tx/4c153924f97346e98eb4957608d7fbad9f5fcd95ef1e124053be1857245ade6a) ·
[keeper node executing autonomously](https://stellar.expert/explorer/testnet/tx/3c8d106d827518a4f9ec5fe355a2c4f92597ea12b86b509ebeed19e4ddbaf377)

Stellar resets testnet periodically; the current addresses are always in [`deployments/testnet.json`](deployments/testnet.json), which the SDK, CLI, keepers and dashboard read. The [release workflow](.github/workflows/release.yml) redeploys testnet on every release tag, checks weekly that the registry still exists, and opens a pull request updating that file whenever it redeploys.

## How it works

```mermaid
flowchart LR
    O[Job owner] -- "create_job + deposit" --> R[(Registry<br/>holds funds)]
    K[Keeper node] -- stake --> R
    K -- "is_due? (simulated)" --> R
    K -- execute --> R
    R -- "should_run(job_id)?" --> V[Resolver<br/>optional]
    R -- "execute(target, fn, args)" --> E[Executor<br/>holds nothing]
    E -- "fn(args)" --> T[Target contract]
    R -- fee_per_run --> K
```

1. An owner calls `create_job` with a target contract, function, arguments, interval and fee per run, and deposits enough of the fee token to cover some runs.
2. Keepers poll `is_due(job_id)`, which is a free simulation.
3. The first keeper to land `execute` makes the registry check the schedule and resolver, advance the job, call the target **through the executor**, and pay that keeper `fee_per_run`.

Why the executor? Inside a called contract, the caller's `require_auth()` passes automatically. If the registry called targets itself, a malicious job could spend the registry's escrowed funds. The executor owns nothing, so there's nothing to steal. [Read the security model →](docs/security.md)

### Protecting a contract from archival

```text
target:   <TTL Guardian>
function: extend
args:     [<your contract>, 5_184_000 (threshold), 7_776_000 (extend_to)]
interval: 86400
```

Keepers check daily and extend your contract's instance and code TTL whenever it drops below the threshold. [Details and limitations →](docs/architecture.md#ttl-guardian)

## Modules

| Module | Paths | Docs |
|---|---|---|
| contracts | `contracts/registry`, `executor`, `ttl-guardian`, `testkit`, `bench` | [docs/modules/contracts.md](docs/modules/contracts.md) |
| examples | `contracts/examples`, `integration-tests` | [docs/modules/examples.md](docs/modules/examples.md) |
| keeper | `keeper-bot`, `keeper-rs` | [docs/modules/keeper.md](docs/modules/keeper.md) |
| sdk | `packages/sdk`, `packages/react` | [docs/modules/sdk.md](docs/modules/sdk.md) |
| app | `app` | [docs/modules/app.md](docs/modules/app.md) |
| deploy | `deploy`, `deployments`, keeper Docker image | [docs/modules/deploy.md](docs/modules/deploy.md) |
| devx | `.github`, `scripts`, `book`, `docs` | [docs/modules/devx.md](docs/modules/devx.md) |

Each module has a `module:<name>` label on issues and PRs.

## Quick start

The full walkthrough is in [docs/install.md](docs/install.md).

**Requirements:** [Rust](https://rustup.rs) (stable), the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) v30+ and Node.js 20+.

```bash
rustup target add wasm32v1-none
# Stellar CLI v30+ builds the contract WASM (soroban-sdk 30 requires it)
cargo install --locked stellar-cli

# Contracts: test and build
cargo test
stellar contract build

# TypeScript workspace: SDK, React hooks, keeper, CLI and dashboard
npm install

# Deploy your own copy to testnet (generates and funds a key in keeper-bot/.env)
npm run deploy -w sorocron-keeper-bot

# Stake, schedule counter.increment(1) every 30s and a daily TTL Guardian job, run both once
npm run demo -w sorocron-keeper-bot

# Run a keeper that executes due jobs until stopped (Ctrl+C)
npm run keeper

# Manage jobs from the terminal
npm run cli -- jobs list
npm run cli -- jobs create --target C... --function increment --arg u32:1 --every 1h --fee 0.1 --runs 24
npm run cli -- jobs watch 0            # follow a job's runs live
npm run cli -- --json jobs list        # JSON for scripts
```

Run the web dashboard (reads the testnet registry; connect a wallet such as [Varial, formerly Freighter](https://varialwallet.com), on Testnet to sign):

```bash
npm run dev   # http://localhost:5173
```

### On a local network

Everything above also runs against a private network in Docker, which is
what CI's end-to-end job does on every pull request:

```bash
docker run -d -p 8000:8000 stellar/quickstart --local
export STELLAR_NETWORK=local
npm run deploy -w sorocron-keeper-bot
npm run demo -w sorocron-keeper-bot
```

`deploy` never overwrites an existing `keeper-bot/.env`; when you already
have one, the new deployment's settings go to `keeper-bot/.env.local`.

### Running a keeper

To run just the keeper node in Docker: copy `keeper-bot/.env.example` to
`keeper-bot/.env`, fill it in (`npm run deploy` above can generate the key), then
from the repository root:

```bash
docker compose -f keeper-bot/docker-compose.yml up --build
```

Prefer Rust? [`keeper-rs`](keeper-rs) is a standalone keeper that reads the same
environment variables. For systemd, Kubernetes and Helm setups, alerting and
key management, see [Running a keeper in production](docs/guides/keeper-deployment.md).

### Configuration

The keepers, CLI and scripts read environment variables, usually from `keeper-bot/.env`. The ones you will set first:

| Variable | Default | Purpose |
|---|---|---|
| `STELLAR_SECRET_KEY` | none | The staked keeper's key; receives fees and signs |
| `STELLAR_NETWORK` | `testnet` | `testnet`, `mainnet` or `local` |
| `STELLAR_RPC_URL` / `STELLAR_RPC_URLS` | public testnet RPC | One endpoint, or several with failover |
| `SOROCRON_CONTRACT_ID` | from `deployments/<network>.json` | Registry address |
| `POLL_INTERVAL_MS` | `10000` | Time between keeper ticks |
| `BATCH_SIZE` | `10` | Jobs per `execute_batch` (1 to 20) |
| `MIN_PROFIT_STROOPS` | `0` | Skip batches whose fees do not cover the network cost |
| `METRICS_PORT` | `9464` | Prometheus `/metrics` and `/healthz` |

Every variable, including channel accounts, fee bidding, restores, stake top-ups and alerts, is in [docs/configuration.md](docs/configuration.md).

No Stellar CLI is needed; the scripts use `@stellar/stellar-sdk`. With the [Stellar CLI](https://developers.stellar.org/docs/tools/cli) you can call the registry directly:

```bash
stellar contract invoke --id CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4 --network testnet -- job_count
```

A `stellar contract invoke` example for every registry function is in [docs/cli.md](docs/cli.md).

## Contract API

### Registry

| Function | Who | Description |
|---|---|---|
| `create_job(owner, params, deposit) -> u64` | anyone | Register a job and escrow its fee deposit |
| `create_jobs(owner, jobs, deposits) -> Vec<u64>` | anyone | Register up to 20 jobs in one transfer, all or nothing |
| `update_job(job_id, update)` | job owner | Change the call, schedule, fees, limits, resolver, dependency or keeper allowlist; keeps balance |
| `fund_job(from, job_id, amount) -> i128` | anyone | Top up a job's balance |
| `set_job_active(job_id, active)` | job owner | Pause or resume a job |
| `withdraw_job_balance(job_id, amount) -> i128` | job owner | Withdraw part of a job's balance without cancelling it |
| `cancel_job(job_id) -> i128` | job owner | Delete the job and refund the balance |
| `propose_job_owner(job_id, new_owner)` / `accept_job_owner(job_id)` | job owner / proposed owner | Two-step handover of a job, keeping its id, balance and history |
| `execute(keeper, job_id)` | staked keeper | Run a due job and collect its fee |
| `execute_batch(keeper, job_ids) -> Vec<bool>` | staked keeper | Run every due job in the list, skip the rest, collect all fees in one transfer |
| `stake(keeper, amount) -> i128` | anyone | Become a keeper / add stake |
| `begin_unbonding(keeper) -> u64` | keeper | Stop executing; start the withdrawal timer |
| `withdraw_stake(keeper) -> i128` / `withdraw_stakes(keepers)` | keeper / anyone | Withdraw stake after unbonding; settle a whole unbonding epoch at once |
| `set_executor(executor)` | admin, once | Connect the executor contract |
| `propose_admin(new_admin)` / `cancel_admin_proposal()` / `accept_admin()` | admin / admin / proposed admin | Two-step admin handover |
| `set_paused(bool)` / `set_target_halted(target, bool)` | admin | Emergency pause of the registry / of every job calling one target |
| `set_min_stake`, `set_min_interval`, `set_max_args`, `set_max_failures`, `set_unbonding_epoch` | admin | Keeper and job limits |
| `set_keeper_windows(grace_period)` | admin | Rotating assigned windows of up to a day; a keeper that lets its whole window pass gets a recorded miss, never a slash |
| `set_protocol_fee(bps, treasury)` | admin | Share of each fee sent to a treasury (at most 10%) |
| `propose_upgrade(wasm_hash) -> u64` / `cancel_upgrade()` | admin | Announce new registry code, or withdraw the announcement |
| `apply_upgrade()` | admin | Install the announced code once `upgrade_delay()` has passed, keeping storage and address |
| `set_upgrade_delay(seconds)` | admin | Lengthen the wait; never shorter than `unbonding_period + unbonding_epoch` |
| `is_due`, `due_jobs(start, limit)`, `current_fee`, `assigned_keeper`, `get_job`, `get_job_state`, `get_jobs(start, limit)`, `jobs_by_owner`, `jobs_by_owner_page(owner, start, limit)`, `job_count`, `get_keeper`, `keeper_stats`, `active_keepers`, `is_target_halted`, `config`, `limits`, `pending_admin`, `pending_job_owner`, `pending_upgrade`, `upgrade_delay`, `version` | anyone | Read-only views |

`JobParams`: `target`, `function`, `args`, `schedule` (`Interval`, `Daily(hour, minute)`, `Weekly(weekday, hour, minute)` or `Monthly(day, hour, minute)`, UTC), `interval` (seconds; `0` for calendar schedules), `start_at` (unix time, `0` = now), `fee_per_run`, `max_fee_per_run` (`0` = flat fee), `max_runs` (`0` = unlimited), `end_at` (unix time, `0` = never), `resolver`, `after` (a job to follow) and `keepers` (an allowlist), the last three optional. Monthly days past the end of a month run on that month's last day.

`limits()` returns `max_get_jobs_limit`, `max_batch`, `max_job_keepers`, `max_active_keepers`, `max_grace_period`, `max_unbonding_epoch` and `max_bps`. `max_active_keepers` is `0`, which means the rotation has no cap.

A resolver is any contract exposing `should_run(job_id: u64) -> bool`. The full interface of every contract, as generated from the built WASM, is in [`contracts/interfaces`](contracts/interfaces); CI fails if it changes without the snapshot being updated.

### Executor

| Function | Who | Description |
|---|---|---|
| `execute(target, function, args) -> Val` | registry only | Perform a job's target call |
| `registry() -> Address` | anyone | The registry this executor serves |

### TTL Guardian

| Function | Who | Description |
|---|---|---|
| `extend(contract, threshold, extend_to) -> u32` | anyone | Extend `contract`'s instance and code TTL if below `threshold` |
| `extend_many(contracts, threshold, extend_to) -> Vec<u32>` | anyone | Same, for up to 20 contracts in one call |

All error codes are listed in [docs/architecture.md](docs/architecture.md#error-codes).

## Repository layout

```
contracts/
  registry/                core contract: jobs, scheduling, fees, keeper staking, admin
  executor/                fund-less contract that performs target calls
  ttl-guardian/            scheduled TTL extension against state archival
  examples/                14 example targets and resolvers (DCA, vesting, limit order, ...)
  testkit/                 test harness: a registry, executor and keeper in one call
  bench/                   resource cost benchmarks against the built WASM
  interfaces/              generated interface snapshots, checked in CI
keeper-bot/                TypeScript keeper node, CLI, and deploy/demo scripts
keeper-rs/                 standalone keeper in Rust
packages/sdk/              @sorocron/sdk, typed TypeScript client
packages/react/            @sorocron/react, React hooks over the SDK
app/                       web dashboard (Vite + React + Stellar Wallets Kit)
book/                      documentation site (mdBook) built from docs/
deploy/                    systemd, Kubernetes and Helm files for keepers
deployments/               deployed contract addresses per network
docs/                      architecture, security, threat model, guides and tutorials
scripts/                   interface/size snapshots and docs site assembly
```

## Documentation

The [documentation site](https://sorocon-labs.github.io/sorocron/docs/) collects these:

- Setup: [install](docs/install.md), [configuration](docs/configuration.md), [troubleshooting](docs/troubleshooting.md)
- Modules: [contracts](docs/modules/contracts.md), [examples](docs/modules/examples.md), [keeper](docs/modules/keeper.md), [sdk](docs/modules/sdk.md), [app](docs/modules/app.md), [deploy](docs/modules/deploy.md), [devx](docs/modules/devx.md)
- Getting started: [first automated contract](docs/tutorial.md), [Stellar CLI walkthrough](docs/cli.md)
- Tutorials: [dollar-cost averaging](docs/tutorials/dca.md), [a DEX limit order](docs/tutorials/limit-order.md), [example contracts](contracts/examples/README.md)
- Design: [architecture](docs/architecture.md), [decision records](docs/adr/README.md), [resource costs](docs/costs.md), [security model](docs/security.md), [threat model](docs/threat-model.md)
- Keepers: [keeper and CLI](keeper-bot/README.md), [Rust keeper](keeper-rs/README.md), [production deployment](docs/guides/keeper-deployment.md)
- Integrating: [TypeScript SDK](packages/sdk/README.md), [React hooks](packages/react/README.md)

## Project status

- 17 contracts (3 core, 14 examples); 186 Rust tests, including property-based fuzzing of the schedule and fee math and a fee-accounting invariant over random operation sequences
- 81 TypeScript tests (59 keeper and CLI, 14 SDK, 8 React hooks) and 7 Rust keeper tests
- CI: formatting, clippy with warnings as errors, tests, fuzzing, coverage, WASM size budget and report, interface snapshots, an end-to-end run on a local network, the docs site, and typecheck, test and build for every package
- v0.2 deployed and exercised on testnet; v0.3 (registry v4) goes to testnet through the release workflow when it's tagged
- **Not audited.** See [Security](#security) and the [threat model](docs/threat-model.md).

## Roadmap

- [x] **M1: Core.** Registry, interval scheduling, resolvers, keeper staking and unbonding, pause, reference keeper, testnet deployment
- [x] **M2: Hardening.** Fund-less executor, two-step admin, per-job pause
- [x] **M3: State archival.** TTL Guardian
- [x] **M4: Keeper economics.** Batch execution, rotating execution windows, protocol fee, fee ramps, failure tracking, unbonding epochs
- [x] **M5: Developer experience.** Typed TypeScript SDK, React hooks, web dashboard, job management CLI, Rust keeper, examples and tutorials, docs site
- [ ] **M6: Mainnet.** ~~Invariant and fuzz testing, threat model~~ (v0.3), external audit, mainnet deployment

See the [changelog](CHANGELOG.md) for what shipped in each release. Open work is tracked in [issues](https://github.com/sorocon-labs/sorocron/issues), indexed by module and effort in [ISSUES.md](ISSUES.md).

## Contributing

Contributions are welcome, including through [Drips Wave](https://www.drips.network/wave) (issues labelled `Stellar Wave`). Read [CONTRIBUTING.md](CONTRIBUTING.md), pick an issue from [ISSUES.md](ISSUES.md) or the `good first issue` label, and comment to get assigned before you start. Please follow the [code of conduct](CODE_OF_CONDUCT.md).

## Security

SoroCron is **unaudited**. Don't use it with real funds. Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md).

## License

[MIT](LICENSE)
