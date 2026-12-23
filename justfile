# Common tasks for local development. Install `just`: https://just.systems
#
# Works on Linux, macOS, and Windows (Git Bash) the same way `just` itself
# does: recipes below only use commands already required by CONTRIBUTING.md
# (cargo, npm), no shell-specific syntax. PowerShell is also supported.

# List available recipes.
default:
    @just --list

# Install the opt-in pre-commit hook (format, spell check, contract snapshots).
hooks:
    git config core.hooksPath .githooks

# Run the contract unit & integration tests.
test:
    cargo test

# Build release WASM contracts (needs stellar-cli 30+, see CONTRIBUTING.md).
build:
    stellar contract build

# Format and lint the contracts (matches CI).
lint:
    cargo fmt --all --check
    cargo clippy --all-targets -- -D warnings

# Deploy the contracts to testnet via the keeper-bot deploy script.
deploy-testnet:
    cd keeper-bot && npm install && npm run deploy:testnet

# Run the end-to-end testnet demo (stake, schedule, execute once).
demo:
    cd keeper-bot && npm install && npm run demo

# Run the keeper bot, executing due jobs until stopped.
keeper:
    cd keeper-bot && npm install && npm run keeper

# Run the web dashboard locally at http://localhost:5173.
app:
    npm install && npm run dev

# Measure what each contract call costs (see docs/costs.md).
costs:
    stellar contract build
    cargo run -p sorocron-bench --release

# Fail if any contract call got more than 10% more expensive (see docs/costs.md).
costs-check: build
    cargo run -p sorocron-bench --release -- --check

# Run the TypeScript tests: SDK, React hooks, keeper and app.
test-ts:
    npm test

# Type-check every TypeScript package.
typecheck:
    npm run typecheck

# Run the deploy checks CI runs: monitoring, Kubernetes parity and systemd units.
check-deploy: check-monitoring check-k8s-parity verify-systemd-units

# Fail if the dashboard or alerts query a metric the keepers don't export.
check-monitoring:
    node scripts/check-monitoring.mjs

# Fail if keeper.yaml and the Helm chart defaults differ (needs helm and yq).
check-k8s-parity:
    bash scripts/check-k8s-parity.sh

# Run systemd-analyze verify on the units in deploy/systemd (needs Docker).
verify-systemd-units:
    bash scripts/verify-systemd-units.sh

# Run the keeper stake lifecycle on a local network with SoroCron deployed (see CONTRIBUTING.md).
e2e-keeper-cli:
    bash scripts/e2e-keeper-cli.sh

# Replace the contract addresses in PREVIOUS (a deployment.json) with the new ones across the repo.
sync-deployment previous next="deployments/testnet.json":
    node scripts/sync-deployment.mjs "{{previous}}" "{{next}}"

# Build the documentation site into book/build (needs mdbook).
docs:
    node scripts/prepare-book.mjs
    mdbook build book

# Stop early if the Stellar CLI is missing or older than the one CI installs.
_stellar-cli:
    bash scripts/check-stellar-cli.sh

# Rebuild and rewrite the contract interface snapshots; commit the result.
snapshots: _stellar-cli build
    bash scripts/contract-snapshots.sh

# Regenerate the SDK's registry event decoders from the interface snapshot; commit the result.
events:
    python3 scripts/gen-events.py

# Run what CI runs on a pull request, except the end-to-end job.
check: lint build test
    bash scripts/contract-snapshots.sh --check
    python3 scripts/gen-events.py
    git diff --exit-code -- packages/sdk/src/registryEvents.ts
    cargo run -p sorocron-bench --release -- --check
    cargo fmt --manifest-path keeper-rs/Cargo.toml --check
    cargo clippy --manifest-path keeper-rs/Cargo.toml --all-targets -- -D warnings
    cargo test --manifest-path keeper-rs/Cargo.toml
    npm ci
    npm run typecheck
    npm test
    npm run build
    node scripts/prepare-npm.mjs
    bash scripts/check-examples.sh
    node scripts/prepare-book.mjs
    mdbook build book
