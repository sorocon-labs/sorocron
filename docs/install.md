# Install

## Requirements

| Tool | Version | Used for |
|---|---|---|
| [Rust](https://rustup.rs) | 1.91.1 or newer for the contracts (not 1.91.0, which the Stellar CLI refuses), 1.93 or newer for the Rust keeper; with the `wasm32v1-none` target | Contracts, the Rust keeper |
| [Stellar CLI](https://developers.stellar.org/docs/tools/cli) | matching the `stellar/stellar-cli` version in `.github/workflows/ci.yml` | `stellar contract build` (soroban-sdk only builds contract WASM through it) |
| [Node.js](https://nodejs.org) | 20 or later (CI uses 22) | SDK, React hooks, keeper, CLI, dashboard |
| [Docker](https://docs.docker.com/get-docker/) | optional | A local network, the keeper image |
| [just](https://just.systems) | optional | Shortcuts in `justfile` |

## Set up

```bash
git clone https://github.com/sorocon-labs/sorocron
cd sorocron

rustup target add wasm32v1-none
rustup component add rustfmt clippy
cargo install --locked stellar-cli

cargo test                 # contracts
stellar contract build     # release WASM
npm ci                     # TypeScript workspace
npm test                   # SDK, React hooks, keeper, app
```

### Or use the dev container

Open the repository in VS Code with "Reopen in Container", or in a GitHub Codespace. [`.devcontainer/`](../.devcontainer/devcontainer.json) sets up Rust with the `wasm32v1-none` target, the Stellar CLI version CI uses, Node 22, `just` and Docker (for the local network below), and runs `npm ci`, so `cargo test`, `stellar contract build` and `npm test` work straight away. When CI moves to a new Stellar CLI, update `STELLAR_CLI_VERSION` in `.devcontainer/setup.sh` too.

## Try it on a local network

No testnet funds needed. This is what CI's end-to-end job runs on every pull request.

```bash
docker run -d -p 8000:8000 stellar/quickstart --local
export STELLAR_NETWORK=local
npm run deploy -w sorocron-keeper-bot    # deploys and writes keeper-bot/.env
npm run demo -w sorocron-keeper-bot      # stake, schedule two jobs, run both
npm run keeper -- --once                 # one keeper pass
npm run cli -- jobs list
```

### The whole stack with Docker Compose

[`deploy/compose/local.yml`](../deploy/compose/local.yml) starts the same local network, deploys the contracts, schedules the demo jobs and runs a keeper against them. You need only Docker and the built contracts:

```bash
stellar contract build                                   # builds target/wasm32v1-none/release/*.wasm
docker compose -f deploy/compose/local.yml up --build
```

- `stellar` is `stellar/quickstart --local`. RPC is at `http://localhost:8000/rpc` and Friendbot at `http://localhost:8000/friendbot`. The other services wait until both answer.
- `deploy` runs once. It copies the repository, runs `npm run deploy` and then `npm run demo` (set `SOROCRON_DEMO=0` to skip the demo), and passes the generated settings to the keeper through a volume. It never writes `keeper-bot/.env` in your checkout.
- `keeper` is the `keeper-bot` image. Metrics are at `http://localhost:9464/metrics` and the health check at `/healthz`.

The network keeps no state between runs, so each `up` deploys new contracts. Stop and clean up with `docker compose -f deploy/compose/local.yml down -v`.

## Try it on testnet

```bash
npm run deploy -w sorocron-keeper-bot    # generates and funds a key with Friendbot
npm run demo -w sorocron-keeper-bot
npm run dev                              # dashboard at http://localhost:5173
```

`deploy` never overwrites an existing `keeper-bot/.env`; a second deployment's settings go to `keeper-bot/.env.local`.

Next: [configuration](configuration.md), or [troubleshooting](troubleshooting.md) if something fails.
