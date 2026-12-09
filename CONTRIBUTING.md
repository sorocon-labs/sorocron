# Contributing to SoroCron

Thanks for helping build trust-minimized, decentralized automation infrastructure for Stellar!

SoroCron is deliberately structured with clear module boundaries so multiple contributors can build and ship in parallel with minimal merge conflicts. This guide will take you from zero to a merged PR.

---

## Modules

SoroCron is split into seven modules. Every issue and PR carries one `module:*` label, and the labeler adds it to PRs from the paths they touch ([`.github/labeler.yml`](.github/labeler.yml)).

| Label | Paths | What it covers |
|---|---|---|
| `module:contracts` | `contracts/registry`, `contracts/executor`, `contracts/ttl-guardian`, `contracts/testkit`, `contracts/bench`, `contracts/interfaces` | Job registry, scheduling, keeper staking and fees, the fund-less executor, the TTL Guardian, shared test helpers and cost benchmarks |
| `module:examples` | `contracts/examples`, `integration-tests`, `docs/tutorials` | Example targets and resolvers (DCA, vesting, limit orders, oracles), Soroswap replays, tutorials |
| `module:keeper` | `keeper-bot`, `keeper-rs` | The TypeScript keeper and CLI, and the Rust keeper |
| `module:sdk` | `packages/sdk`, `packages/react` | `@sorocron/sdk` client, schedule and argument builders, errors, events; `@sorocron/react` hooks |
| `module:app` | `app` | The web dashboard (Vite, React, Freighter) |
| `module:deploy` | `deploy`, `deployments`, `keeper-bot/Dockerfile` | Helm, Kubernetes, systemd, Prometheus alerts, Grafana dashboard, deployed addresses |
| `module:devx` | `.github`, `scripts`, `book`, `docs`, `justfile` | CI, snapshot and release scripts, the docs site, contributor tooling |

Module docs live in [`docs/modules/`](docs/modules).

---

## Rules of the Road

1. **Stay within your module.** Avoid touching contracts when working on a keeper issue, and the other way round. If an issue really needs two modules, say so in the PR.
2. **Core contract changes are delicate**:
   - `contracts/registry/src/errors.rs` codes are strictly **append-only**. Never renumber or reuse an error code; external clients and keepers depend on them.
   - Storage data keys (`storage.rs`) are immutable in structure. Document any schema changes in `docs/architecture.md`.
   - A change to a contract's functions, errors or events changes its snapshot in `contracts/interfaces/`. Rerun `stellar contract build && scripts/contract-snapshots.sh` and commit the result so reviewers see the diff.
3. **One issue per PR.** Do not bundle refactoring or unrelated formatting changes with features or fixes.
4. **Preserve cross-boundary contracts**: if you change events in `events.rs`, update the SDK's `registryEvents.ts` and the keepers in the same PR.

---

## Picking an Issue

1. Browse [open issues](https://github.com/sorocon-labs/sorocron/issues) or the index in [ISSUES.md](ISSUES.md), which groups them by module and effort. Labels:
   - `module:*`: which part of the code.
   - `trivial` / `medium` / `high`: estimated effort, not importance.
   - `bug` / `enhancement`: the kind of change.
   - `good first issue`: one or two files and an obvious finished state.
   - `Stellar Wave`: eligible for the Drips Stellar Wave.
2. **Comment on the issue to say you are taking it, then start.** You do not need to wait for a maintainer to assign you. If someone is already assigned or has said they are working on it, pick another issue so work is not duplicated. Comment again if you stop, so someone else can pick it up.
3. **Check for overlap.** Some issues touch the same files (ISSUES.md notes these). If yours overlaps an issue someone else holds, coordinate on the issue before opening a PR.
4. If you are blocked for more than 48 hours, post an update on the issue.
5. Put `Closes #N` in the PR description. GitHub closes the issue when the PR merges; contributors cannot close issues by hand, so without it the issue stays open.

---

## Local Development & Setup

### 1. Prerequisites

```bash
# Rust + WebAssembly target for Soroban
rustup target add wasm32v1-none
# Stellar CLI v30+ builds the contract WASM (soroban-sdk 30 requires it)
cargo install --locked stellar-cli
rustup component add rustfmt clippy

# Install Node.js (v20+ recommended)
node --version
```

### 1.5 Shortcut: `just`

The commands below are also available as [`just`](https://just.systems)
recipes (`brew install just`, or see their install docs for Linux/Windows):

```bash
just build           # stellar contract build
just test            # cargo test
just lint            # cargo fmt --all --check && cargo clippy --all-targets -- -D warnings
just deploy-testnet  # keeper-bot's deploy:testnet script
just demo            # keeper-bot's end-to-end testnet demo
just keeper          # run the keeper bot
just test-ts         # npm test: SDK, React hooks, keeper, app
just typecheck       # npm run typecheck
just docs            # build the docs site (needs mdbook)
just snapshots       # rebuild and rewrite contract interface snapshots
just check           # everything CI runs on a PR, except the end-to-end job
```

Run `just check` before opening a pull request. The recipes call `cargo`,
`npm`, `node`, `bash` and `mdbook` directly, so they work the same on
Linux, macOS and Git Bash on Windows.

### 2. Contracts (Rust)

```bash
# Run all contract unit & integration tests
cargo test

# Build release WASM contracts
stellar contract build

# Verify formatting and Clippy lints
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings
```

### 3. Keeper Bot (TypeScript)

```bash
cd keeper-bot

# Install dependencies
npm install

# Typecheck and run tests
npm run typecheck
npm test

# Testnet deployment demo (uses isolated testnet funded key)
npm run deploy:testnet
npm run demo
```

---

## Contract Conventions & Invariants

All smart contracts in SoroCron adhere to strict production standards:

- **`#![no_std]` & Size Budget**: Soroban rejects WASM binaries over 64 KB. No heap-heavy crates or `std` dependencies. CI enforces a 60,000-byte budget. Doc comments (`///`) on exported functions, types, events and errors are copied into the WASM, so keep them to one sentence and put longer notes in `//` comments; see [the size budget](docs/costs.md#wasm-size-budget) and `python scripts/spec-sizes.py`.
- **Checks, then Effects, then Interactions**: Always validate preconditions and update contract storage before making cross-contract calls or transferring tokens.
- **Explicit Storage TTLs**: Every persistent read or write must extend its storage TTL using the helper routines in `storage.rs`.
- **Events are Public API**: Emit a typed `#[contractevent]` for every state change. Do not rename or remove existing event fields without consensus.
- **Zero Privileged Backdoors**: SoroCron contracts are self-contained. The registry never possesses special administrative power to siphon user funds. Read [docs/security.md](docs/security.md).

---

## Pre-PR Checklist

Before opening a pull request, ensure the full validation passes locally:

```bash
# 1. Format & Lint
cargo fmt --all --check
cargo clippy --all-targets -- -D warnings

# 2. Contract Test Suite
cargo test

# 3. TypeScript (SDK, React hooks, keeper, app) from the repo root
npm ci
npm run typecheck
npm test
```

- **Commit Messages**: Use short, imperative titles (e.g. `feat(registry): add two-step admin transfer`, `fix(keeper): handle missing horizon cursor`).
- **Linking Issues**: Include `Closes #123` in your PR description.
- **Changelog**: Add a line under `[Unreleased]` in `CHANGELOG.md` for anything a user, keeper operator or integrator would notice.
- **Test Coverage**: Any contract logic change must have unit tests covering both the happy path and failure/unauthorized paths in `src/test.rs`.

---

## Security Inquiries

Do not report security vulnerabilities through public GitHub issues. Please refer to our [Security Policy](SECURITY.md) and report privately via [GitHub Security Advisories](https://github.com/sorocon-labs/sorocron/security/advisories/new).

---

## Code of Conduct

We are dedicated to providing a welcoming and supportive environment for all contributors. Please review and adhere to our [Code of Conduct](CODE_OF_CONDUCT.md).
