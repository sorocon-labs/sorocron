# Module: devx

Label: `module:devx`

CI, the scripts behind it, the documentation site and contributor tooling.

## Paths

| Path | What it holds |
|---|---|
| `.github/workflows/ci.yml` | Contracts (fmt, clippy, tests, fuzzing, WASM budget, snapshots), coverage, end to end on a local network, TypeScript, docs, Rust keeper, Docker image, monitoring |
| `.github/workflows/security.yml` | `cargo audit`, `npm audit`, dependency review on PRs, CodeQL |
| `.github/workflows/malware-guard.yml`, `.github/scripts/malware-guard.sh` | Read-only scan of every PR for known malware indicators |
| `.github/workflows/labeler.yml`, `.github/labeler.yml` | `module:*` labels on PRs from changed paths |
| `.github/workflows/issue-module-label.yml` | `module:*` label from the issue form's Module dropdown |
| `.github/workflows/release.yml`, `pages.yml` | Releases, testnet redeploys, the docs site |
| `scripts/contract-snapshots.sh` | Interface snapshots and WASM size table |
| `scripts/prepare-book.mjs`, `book/` | Assembles `docs/` into the mdBook site |
| `scripts/prepare-npm.mjs` | Checks what the npm packages would publish |
| `scripts/check-monitoring.mjs` | Dashboard and alerts only query exported metrics |
| `scripts/e2e-keeper-cli.sh` | Keeper stake lifecycle in the end-to-end job |
| `justfile` | Shortcuts for common tasks |

## Build the docs site

```bash
node scripts/prepare-book.mjs
mdbook build book
```
