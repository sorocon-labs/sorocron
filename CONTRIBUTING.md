# Contributing to SoroCron

The repo is split into seven modules so that **several people can work at once
without tripping over each other**. Most of the rules below exist to protect
that.

Everyone taking part is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Module ownership map

| Module | Paths | Label | Depends on | Depended on by |
|---|---|---|---|---|
| 1. Contracts | `contracts/registry`, `executor`, `ttl-guardian`, `testkit`, `bench`, `interfaces` | `module:contracts` | `soroban-sdk` | Modules 2, 3, 4 |
| 2. Examples | `contracts/examples`, `integration-tests`, `docs/tutorials` | `module:examples` | Module 1 | nothing |
| 3. Keeper | `keeper-bot`, `keeper-rs` | `module:keeper` | Module 1 (over RPC), Module 4 | Module 6 |
| 4. SDK | `packages/sdk`, `packages/react` | `module:sdk` | Module 1 (over RPC) | Modules 3, 5 |
| 5. App | `app` | `module:app` | Module 4 | nothing |
| 6. Deploy | `deploy`, `deployments`, `keeper-bot/Dockerfile` | `module:deploy` | Module 3 | nothing |
| 7. DevX | `.github`, `scripts`, `book`, `docs`, `justfile` | `module:devx` | nothing | nothing |

Each module has a reviewer who keeps its interface. Anyone can open a PR
against any module. The labeler applies the `module:*` label from the paths a
PR touches ([`.github/labeler.yml`](.github/labeler.yml)), and each module has
a page in [`docs/modules/`](docs/modules).

### Why the graph is this shape

**Nothing off-chain links against the contracts.** The SDK and both keepers
talk to the registry over RPC, through its functions, errors and events. That
public interface is recorded in `contracts/interfaces/`, and CI fails when the
code and the recorded interface disagree. So the contract module can change
its internals freely, and every change to what others see shows up as a diff
in review.

**The Rust keeper shares no code with the rest of the repo.** It reads the
same environment variables as the TypeScript keeper (and
`deployments/<network>.json` for the registry address) and speaks to the
registry directly, so it can be worked on without Node installed.

Rules of the road:

- **Stay inside one module** wherever you can. A PR that touches three
  modules needs three reviewers and blocks three people. If an issue really
  needs two, say so in the PR.
- **Error codes are append-only.** Never renumber or reuse a code in
  `contracts/registry/src/errors.rs`: clients and keepers match on the
  numbers.
- **Storage keys are fixed.** Do not change the structure of the keys in
  `storage.rs`; document any schema change in
  [`docs/architecture.md`](docs/architecture.md).
- **Events change in one PR, everywhere.** A change to `events.rs` also
  regenerates the SDK's `registryEvents.ts` and updates the keepers.

## The interfaces

Four contracts hold the system together. Keep them small; changing them costs
everyone.

| Contract | Defined in | Consumed by |
|---|---|---|
| Contract functions, errors and events | `contracts/*/src`, recorded in `contracts/interfaces/` | SDK, both keepers, app, every integrator |
| Registry events | `contracts/registry/src/events.rs` | `packages/sdk/src/registryEvents.ts`, the TypeScript keeper's job index |
| Deployment records | `deployments/<network>.json` | SDK `TESTNET`, keepers, CLI |
| Keeper metrics | `keeper-bot/src/metrics.ts`, `keeper-rs/src/metrics.rs` | `deploy/prometheus` alerts, `deploy/grafana` dashboard |

### Contract interfaces

After changing a contract's functions, errors or events, rebuild and rewrite
the snapshots, then commit the result so reviewers see the diff:

```bash
stellar contract build && scripts/contract-snapshots.sh
```

CI runs `scripts/contract-snapshots.sh --check` and fails when they are out of
date. It also records each contract's WASM size in `contracts/wasm-sizes.txt`.

### Registry events

`packages/sdk/src/registryEvents.ts` is generated from the registry's
interface by `python scripts/gen-events.py`. The SDK test
`registryEvents.test.ts` fails when an event or field is missing from it, so
rerun the script after changing `events.rs`.

### Deployment records

`deployments/testnet.json` is the source of truth for the public testnet
addresses. `scripts/sync-deployment.mjs` copies it into the SDK's `TESTNET`
on redeploy; never edit the two by hand separately.

### Keeper metrics

The Grafana dashboard and the Prometheus alerts may only query metrics the
keepers export. `node scripts/check-monitoring.mjs` checks that, and CI runs
it. Renaming a metric means updating both keepers, the alerts and the
dashboard in the same PR.

## Architecture decisions

Decisions that shape the module graph or the contracts above are recorded as
short ADRs in [`docs/adr/`](docs/adr/README.md), with an overview in
[`docs/architecture.md`](docs/architecture.md). If a change revisits a settled
decision, add a new ADR that supersedes the old one instead of rewriting
history.

## Getting set up

You need Rust 1.91.1 or newer with the `wasm32v1-none` target (1.93 for the
Rust keeper), the Stellar CLI 30 and Node 22. [docs/install.md](docs/install.md)
has the details.

```bash
rustup target add wasm32v1-none
rustup component add rustfmt clippy
cargo install --locked stellar-cli
npm ci
```

The dev container (`.devcontainer/`, also used by Codespaces) installs all of
this, plus `just` and Docker, and runs `npm ci` for you. When CI moves to a new
Stellar CLI, update `STELLAR_CLI_VERSION` in `.devcontainer/setup.sh` too.

The common commands are [`just`](https://just.systems) recipes:

```bash
just build           # stellar contract build
just test            # cargo test
just lint            # cargo fmt --all --check && cargo clippy --all-targets -- -D warnings
just test-ts         # npm test: SDK, React hooks, keeper, app
just typecheck       # npm run typecheck
just docs            # build the docs site (needs mdbook)
just snapshots       # rebuild and rewrite contract interface snapshots
just check           # everything CI runs on a PR, except the end-to-end job
```

The recipes call `cargo`, `npm`, `node`, `bash` and `mdbook` directly, so
they work the same on Linux, macOS and Git Bash on Windows.

## Working on one module

```bash
cargo test -p sorocron-registry                      # one contract
cargo test --manifest-path keeper-rs/Cargo.toml      # the Rust keeper
npm test -w @sorocron/sdk                            # one TypeScript package
npm test -w sorocron-keeper-bot
```

The keepers, SDK and app can be run against a local network with no testnet
funds. This is what CI's end-to-end job does on every pull request:

```bash
docker run -d -p 8000:8000 stellar/quickstart --local
export STELLAR_NETWORK=local
npm run deploy -w sorocron-keeper-bot    # deploys and writes keeper-bot/.env
npm run demo -w sorocron-keeper-bot      # stake, schedule two jobs, run both
npm run keeper -- --once                 # one keeper pass
```

## Tests

- **New behaviour needs a test.** Bug fixes need one that fails before the
  fix.
- **Contract changes test the failure paths too:** unauthorized callers,
  bad arguments and every error the change can return, not only the happy
  path.
- **Schedule and fee math has property tests.** Extend them when you change
  that math; CI runs them as the fuzz step.
- **Tests must not need the network.** Contract tests run in the
  `soroban-sdk` test environment, and TypeScript tests use fakes. Anything
  that needs a real network belongs in the end-to-end job.

## Style

Contracts:

- **`#![no_std]` and a size budget.** Soroban rejects WASM over 64 KB and CI
  enforces 60,000 bytes. Doc comments (`///`) on exported functions, types,
  events and errors are copied into the WASM, so keep them to one sentence and
  put longer notes in `//` comments. See
  [the size budget](docs/costs.md#wasm-size-budget) and
  `python scripts/spec-sizes.py`.
- **Checks, then effects, then interactions.** Validate and update storage
  before calling another contract or moving tokens.
- **Extend TTLs on every persistent read and write**, with the helpers in
  `storage.rs`.
- **Events are public API.** Emit a typed `#[contractevent]` for every state
  change, and do not rename or remove fields.
- **No privileged backdoors.** The admin can never move users' funds. Read
  [docs/security.md](docs/security.md).

Everywhere:

- Comments explain **why**, not what. A comment restating the code is noise.
- TypeScript is `strict`. Avoid `any` in new code; use `unknown` and narrow.
- **Never invent Soroban or Stellar APIs.** Check the
  [official docs](https://developers.stellar.org) or
  [docs.rs/soroban-sdk](https://docs.rs/soroban-sdk). If you are unsure, mark
  it `// TODO(verify)` and say so in the PR.
- No new dependencies without a sentence in the PR on why. CI checks licenses
  and sources with `cargo deny` and audits both Rust workspaces and npm.
- CI runs a spell check (`typos`, settings in `_typos.toml`) and checks
  Markdown links.

## Pull requests

1. Branch from `main`.
2. Titles follow [Conventional Commits](https://www.conventionalcommits.org)
   with the area as the scope: `feat(registry): ...`, `fix(keeper): ...`,
   `docs(sdk): ...`. Say so in the title when a contract's public interface
   changes.
3. Put `Closes #N` in the description for each issue it resolves. GitHub
   closes the issue when the PR merges; contributors cannot close issues by
   hand.
4. `just check` must pass. CI also runs the end-to-end job on a local
   network, contract coverage, the WASM size budget and the minimum Rust
   versions.
5. Commit regenerated snapshots and generated files with the change that
   caused them, update `docs/` when behaviour changes, and add a line under
   `[Unreleased]` in `CHANGELOG.md` for anything a user, keeper operator or
   integrator would notice.
6. **One issue per PR, touching only the files it needs.** Refactoring and
   unrelated formatting go in their own PR.

## Picking up work

[ISSUES.md](ISSUES.md) lists scoped issues per module, tagged **trivial** /
**medium** / **high** by implementation effort, with a "Where to start" list of
`good first issue`s. Every one is also a
[GitHub issue](https://github.com/sorocon-labs/sorocron/issues) with the same
number. Filter by module with the `module:*` labels; `Stellar Wave` marks
issues eligible for the Drips Stellar Wave.

**Comment on the issue before you start it**, so others know it is taken. You
do not need to wait to be assigned. Several issues overlap, and ISSUES.md says
so where they do: if someone has already taken an overlapping issue, agree on
the split there first. If you stop, or are blocked for more than 48 hours, say
so on the issue.

For a new issue, use the bug report or feature request form: it asks for the
module and labels the issue automatically. Describe the user-visible symptom:
"a job paid in USDC is never executed" beats "fee check is wrong".

## Security

Do not report vulnerabilities in public issues. Report them privately through
[GitHub Security Advisories](https://github.com/sorocon-labs/sorocron/security/advisories/new),
as described in [SECURITY.md](SECURITY.md).

## Releasing

Maintainers: move the `[Unreleased]` entries in `CHANGELOG.md` under the new
version, merge, then tag `vX.Y.Z` on `main`. The release workflow builds the
release WASM, publishes the keeper image and the npm packages, and redeploys
testnet.

## License

Contributions are accepted under the [MIT License](LICENSE).
