# Configuration

The TypeScript keeper, the CLI and the deploy and demo scripts read environment variables, usually from `keeper-bot/.env` (see `keeper-bot/.env.example`). The Rust keeper reads the subset marked below, so one `.env` works for both.

## Network

| Variable | Default | Rust keeper | Notes |
|---|---|---|---|
| `STELLAR_NETWORK` | `testnet` | yes | `testnet`, `mainnet` or `local` (stellar/quickstart on :8000) |
| `STELLAR_RPC_URL` | public RPC for testnet and local | yes | Required on mainnet |
| `STELLAR_RPC_URLS` | | yes | Several endpoints, most preferred first; the keeper fails over between them. Replaces `STELLAR_RPC_URL` |
| `SOROCRON_CONTRACT_ID` | from `deployments/<network>.json` | yes | Set by `npm run deploy` |
| `FRIENDBOT_URL` | network default | no | Used by `deploy` to fund new keys |

## Keys

| Variable | Default | Rust keeper | Notes |
|---|---|---|---|
| `STELLAR_SECRET_KEY` | | yes | The staked keeper. Receives fees and signs. Required except for dry runs |
| `CHANNEL_SECRET_KEYS` | | yes | Comma-separated channel accounts that pay network fees, so several batches can be in flight |

## Execution

| Variable | Default | Rust keeper | Notes |
|---|---|---|---|
| `POLL_INTERVAL_MS` | `10000` | yes | Time between ticks, in milliseconds. The Rust keeper refuses to start on a value that isn't a whole number or is below `1000` |
| `BATCH_SIZE` | `10` | yes | Jobs per `execute_batch`, 1 to 20; the keeper refuses to start with anything else |
| `MIN_PROFIT_STROOPS` | `0` | yes | Skip batches whose XLM fees do not beat the network cost by this much |
| `MAX_COST_PER_JOB_STROOPS` | `10000000` | yes | When fees are paid in another token, the most network cost per job a batch may have. `0` sends any batch |
| `FEE_PERCENTILE` | `p70` | yes | Inclusion fee bid from recent Soroban fees, raised after failed sends: `p10`, `p20`, ... `p90`, `p95` or `p99`; anything else is an error |
| `MAX_INCLUSION_FEE` | `100000` | yes | Ceiling for that bid, in stroops |
| `INCLUSION_FEE` | off | Rust only | A fixed inclusion fee bid in stroops instead of `FEE_PERCENTILE`; at most `MAX_INCLUSION_FEE` |
| `RESYNC_EVERY_TICKS` | `360` | yes | Reload every job from scratch, as a safety net for the event index |
| `MAX_RESTORE_FEE_STROOPS` | off | yes | Restore a target's archived state when it costs at most this |
| `MAX_RENT_SUBSIDY_STROOPS` | `20000000` | no | Largest loss accepted, once per interval, for the registry's periodic TTL rent (2 XLM); `0` never accepts a loss |
| `RENT_SUBSIDY_INTERVAL_SECONDS` | `86400` | no | Minimum time between TTL rent subsidies |
| `TOPUP_STAKE_TO_XLM` | off | yes | Stake up to this whenever the keeper holds less |

## Monitoring and alerts

| Variable | Default | Rust keeper | Notes |
|---|---|---|---|
| `METRICS_PORT` | `9464` (TypeScript), off (Rust) | yes | Serves `/metrics` and `/healthz`. `0` or empty disables |
| `LOG_FORMAT` | `text` | yes | `json` for one JSON object per line |
| `MIN_BALANCE_XLM` | `5` | yes | Warn when the keeper's or a channel's balance drops below this |
| `ALERT_WEBHOOK_URL` | | yes | Post alerts to a webhook |
| `ALERT_FORMAT` | `generic` | yes | `discord`, `slack` or `generic`; anything else is an error |
| `ALERT_COOLDOWN_MS` | `3600000` | yes | Each alert repeats at most once per cooldown |
| `MONITOR_OWNER` | | no | Whose jobs `sorocron jobs monitor` watches from docker-compose |

## Deploy script

| Variable | Notes |
|---|---|
| `UNBONDING_PERIOD_SECONDS` | Unbonding period for a fresh deployment (CI sets it short for the stake lifecycle test) |

On mainnet, or with `--production`, the deploy script installs only WASM matching a release's `SHA256SUMS` and hands admin to a multisig. Its flags (`--wasm-dir`, `--admin`, `--min-stake`, `--protocol-fee-bps` and the rest) are described in [Deploying to mainnet](guides/mainnet-deployment.md).

## Dashboard

The dashboard takes no environment variables. It always uses testnet: `NETWORK = TESTNET` in `app/src/state/registry.tsx`, with the addresses from `deployments/testnet.json`.
