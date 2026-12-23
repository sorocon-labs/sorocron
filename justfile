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

# Run what CI runs on a pull request, except the end-to-end job.
check: lint build test
    bash scripts/contract-snapshots.sh --check
    cargo run -p sorocron-bench --release -- --check
    cargo fmt --manifest-path keeper-rs/Cargo.toml --check
    cargo clippy --manifest-path keeper-rs/Cargo.toml --all-targets -- -D warnings
    cargo test --manifest-path keeper-rs/Cargo.toml
    npm ci
    npm run typecheck
    npm test
    npm run build
    node scripts/prepare-npm.mjs
    node scripts/prepare-book.mjs
    mdbook build book
