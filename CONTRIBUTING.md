# Contributing to SoroCron

Thanks for helping! This project is deliberately structured so several people
can work in parallel with minimal merge conflicts.

Everyone taking part is expected to follow the
[Code of Conduct](CODE_OF_CONDUCT.md).

## Module ownership map

| module | paths | label | covers |
|--------|-------|-------|--------|
| 1. Contracts | `contracts/registry`, `executor`, `ttl-guardian`, `testkit`, `bench`, `interfaces` | `module:contracts` | job registry, scheduling, keeper staking and fees, executor, TTL Guardian |
| 2. Examples | `contracts/examples`, `integration-tests`, `docs/tutorials` | `module:examples` | example targets and resolvers, Soroswap replays, tutorials |
| 3. Keeper | `keeper-bot`, `keeper-rs` | `module:keeper` | the TypeScript keeper and CLI, the Rust keeper |
| 4. SDK | `packages/sdk`, `packages/react` | `module:sdk` | `@sorocron/sdk` and the `@sorocron/react` hooks |
| 5. App | `app` | `module:app` | the web dashboard |
| 6. Deploy | `deploy`, `deployments`, `keeper-bot/Dockerfile` | `module:deploy` | Helm, systemd, Prometheus, Grafana, deployed addresses |
| 7. DevX | `.github`, `scripts`, `book`, `docs`, `justfile` | `module:devx` | CI, snapshot and release scripts, docs site |

The labeler applies the `module:*` label from the paths a PR touches (see
`.github/labeler.yml`), and each module has a page in
[`docs/modules/`](docs/modules).

Rules of the road:

- **Stay inside your module.** If an issue really needs two, say so in the PR.
- **Error codes are append-only.** Never renumber or reuse a code in
  `contracts/registry/src/errors.rs`: clients and keepers match on the
  numbers.
- **Storage keys are fixed.** Do not change the structure of the keys in
  `storage.rs`; document any schema change in
  [docs/architecture.md](docs/architecture.md).
- **Events change in one PR, everywhere.** A change to `events.rs` also
  regenerates the SDK's `registryEvents.ts` and updates the keepers.

## How the pieces talk

Nothing off-chain links against the contracts. The SDK and both keepers talk
to the registry over RPC, through its functions, errors and events. That
public interface is recorded in `contracts/interfaces/`, and CI fails when the
code and the recording disagree. After changing a contract's functions, errors
or events:

```sh
stellar contract build && scripts/contract-snapshots.sh
just events    # python3 scripts/gen-events.py; only if events.rs changed
```

The snapshot script needs the Stellar CLI version CI installs or newer (the
`stellar/stellar-cli@v...` pin in `.github/workflows/ci.yml`). With an older or
missing CLI it stops and prints the `cargo install` command for that version.

Commit the result so reviewers see the interface diff. CI regenerates
`packages/sdk/src/registryEvents.ts` too and fails if it differs from the
committed file, so never edit it by hand.

The other shared files:

- `deployments/<network>.json` holds the deployed addresses.
  `scripts/sync-deployment.mjs` copies testnet's into the SDK's `TESTNET`;
  never edit the two by hand separately.
- The Grafana dashboard and Prometheus alerts may only query metrics the
  keepers export. `node scripts/check-monitoring.mjs` checks that, and CI
  runs it.

The design decisions behind this are recorded in [docs/adr/](docs/adr/README.md).

## Adding an example

Every example lives in `contracts/examples/<name>/` and needs a few shared
files updated in the same PR. Use `<name>` for the directory and
`example_<name>` for the generated snapshot and WASM size entry (hyphens become
underscores, e.g. `auto-compound` becomes `example_auto_compound`).

- [ ] **Crate and tests.** Add `contracts/examples/<name>/Cargo.toml` with
  package `sorocron-example-<name>` (`crate-type = ["lib", "cdylib"]`) and a
  `sorocron-testkit` dev-dependency, plus `src/lib.rs` tests using the shared
  `testkit` harness. Run `cargo test -p sorocron-example-<name>`.
- [ ] **Workspace member.** Add `"contracts/examples/<name>"` to both
  `members` and `default-members` in the root `Cargo.toml`.
- [ ] **Interface snapshot.** Build the contracts and regenerate snapshots:
  `just build && scripts/contract-snapshots.sh` (or
  `stellar contract build && scripts/contract-snapshots.sh`, or
  `just snapshots`). Commit the new
  `contracts/interfaces/example_<name>.rs`; do not edit it by hand.
- [ ] **WASM size line.** The same `scripts/contract-snapshots.sh` run adds
  `example_<name> <bytes>` to `contracts/wasm-sizes.txt`. Commit that line.
- [ ] **Example README.** Add `contracts/examples/<name>/README.md` explaining
  what the example demonstrates, its constructor or registration, and how to
  schedule it, with a link back to `../README.md`.
- [ ] **Examples index.** Add a row for `<name>` to the Targets or Resolvers
  table in `contracts/examples/README.md`, linking to `<name>/README.md`.

Run `just check` before opening the PR so the interface snapshot check, tests
and WASM size budget pass.

## Development

You need Rust 1.91.1 or newer with the `wasm32v1-none` target (1.93 for the
Rust keeper), the Stellar CLI 30 and Node 22. See
[docs/install.md](docs/install.md), or open the dev container
(`.devcontainer/`, also used by Codespaces), which installs all of it.

```sh
just build           # stellar contract build
just test            # cargo test
just lint            # cargo fmt --all --check && cargo clippy --all-targets -- -D warnings
just test-ts         # npm test: SDK, React hooks, keeper, app
just typecheck       # npm run typecheck
just snapshots       # rebuild and rewrite contract interface snapshots
just events          # regenerate the SDK's registry event decoders
just check           # everything CI runs on a PR, except the end-to-end job
```

The recipes call `cargo`, `npm`, `node`, `bash` and `mdbook` directly, so
they work the same on Linux, macOS and Git Bash on Windows. Run `just check`
before opening a pull request.

These run the other scripts CI and the release workflow use:

```sh
just check-deploy          # the three deploy checks below, together
just check-monitoring      # dashboard and alerts only query exported metrics
just check-k8s-parity      # keeper.yaml matches the Helm chart (needs helm and yq)
just verify-systemd-units  # systemd-analyze verify on every unit (needs Docker)
just e2e-keeper-cli        # keeper stake lifecycle, on the local network below
just sync-deployment <previous deployment.json>  # update addresses after a redeploy
```

Run `just check-deploy` when a pull request touches `deploy/`. For
`just e2e-keeper-cli`, deploy to the local network with
`UNBONDING_PERIOD_SECONDS=15` first, as CI does.

### Pre-commit hook (optional)

`just hooks` installs an opt-in Git pre-commit hook by setting
`core.hooksPath` to `.githooks`. Before each commit it runs:

- `cargo fmt --all --check` for the contracts workspace and
  `cargo fmt --manifest-path keeper-rs/Cargo.toml --check` for the Rust keeper;
- `typos` if it is installed (skipped with a note otherwise), using
  `_typos.toml`;
- `scripts/contract-snapshots.sh --check` only when a file under `contracts/`
  is staged, since it needs built WASM and is slow.

The hook blocks the commit when formatting or spelling is wrong. Run
`cargo fmt --all` (and `cargo fmt --manifest-path keeper-rs/Cargo.toml` for the
Rust keeper) or `typos -w` to fix it, then stage the changes. Undo the setup
with `git config --unset core.hooksPath`.

End-to-end check on a local network (what CI runs, no testnet funds needed):

```sh
docker run -d -p 8000:8000 stellar/quickstart --local
export STELLAR_NETWORK=local
npm run deploy -w sorocron-keeper-bot
npm run demo -w sorocron-keeper-bot
npm run keeper -- --once
```

## Changelog

Add a line under `[Unreleased]` in `CHANGELOG.md` for anything a user, keeper
operator or integrator would notice. Changes to contract error codes and event
fields are always called out there. Commit titles follow
[Conventional Commits](https://www.conventionalcommits.org) with the area as
the scope: `feat(registry): ...`, `fix(keeper): ...`.

## Ground rules

- **Never invent Soroban/Stellar APIs.** Check the
  [official docs](https://developers.stellar.org) or docs.rs for
  [soroban-sdk](https://docs.rs/soroban-sdk); if unsure, mark it
  `// TODO(verify)` and say so in the PR.
- Contracts are `#![no_std]` and fit a 60,000-byte WASM budget. Doc comments
  (`///`) on exported items are copied into the WASM, so keep them to one
  sentence (see [the size budget](docs/costs.md#wasm-size-budget)).
- Checks, then effects, then interactions: validate and update storage before
  calling another contract or moving tokens. Extend TTLs on every persistent
  read and write with the helpers in `storage.rs`.
- **No privileged backdoors.** The admin can never move users' funds. Read
  [docs/security.md](docs/security.md).
- Contract changes test the failure paths too: unauthorized callers, bad
  arguments and every error the change can return. Tests never need the
  network; that belongs in the end-to-end job.
- No secrets in code or config: workflows reference GitHub secrets only.
- No new dependencies without a sentence in the PR on why.
- Report vulnerabilities privately as described in [SECURITY.md](SECURITY.md),
  never in a public issue.

## Picking up work

[ISSUES.md](ISSUES.md) lists scoped issues per module, tagged `trivial` /
`medium` / `high`. Comment on the GitHub issue to ask for it, then wait until
a maintainer assigns it to you before you start. Pull requests for an issue
that is not assigned to their author are closed without review. PRs should
include tests, update `docs/` when behaviour changes, and put `Closes #N` in
the description: GitHub closes the issue when the PR merges, and contributors
cannot close issues by hand.

New issues go through the bug report and feature request forms, which ask
for the module and apply its `module:*` label automatically. The PR template
has the checklist reviewers expect: tests, docs and a `CHANGELOG.md` entry
under `[Unreleased]`.

## Releasing

Maintainers: merge the `[Unreleased]` entries, then tag `vX.Y.Z` on `main`. The
release workflow uses that section verbatim as the GitHub release body and
opens a PR moving it under the tagged version (with a fresh empty
`[Unreleased]` section). It also builds the release WASM, publishes the keeper
image and npm packages, and redeploys testnet. Review and merge the changelog
PR before starting the next release.

## License

By contributing you agree your contributions are licensed under the
[MIT License](LICENSE).
