# Module: keeper

Label: `module:keeper`

Keepers watch the registry for due jobs, execute them and earn the job fee. SoroCron ships two keepers that read the same environment variables and export the same Prometheus metric names, including `sorocron_keeper_stake_stroops`, `sorocron_keeper_min_stake_stroops` and `sorocron_keeper_unbonding_at_seconds`.

## Paths

| Path | What it holds |
|---|---|
| `keeper-bot/src/keeper.ts` | TypeScript keeper loop (`npm run keeper`) |
| `keeper-bot/src/tick.ts` | One keeper pass: find due jobs, batch, simulate, send |
| `keeper-bot/src/jobIndex.ts` | Event-indexed job tracking, with a full resync every `RESYNC_EVERY_TICKS` |
| `keeper-bot/src/fees.ts` | Inclusion fee bidding from recent fee percentiles |
| `keeper-bot/src/channels.ts` | Channel accounts for parallel sends |
| `keeper-bot/src/endpoints.ts` | RPC failover across `STELLAR_RPC_URLS` |
| `keeper-bot/src/metrics.ts`, `alerts.ts`, `ownerAlerts.ts` | Prometheus metrics, webhook alerts, job owner alerts |
| `keeper-bot/src/cli.ts` | The `sorocron` CLI: jobs, keeper stake, registry views |
| `keeper-bot/src/deploy.ts`, `demo.ts` | Deploy your own copy and run the end-to-end demo |
| `keeper-rs/src` | Standalone Rust keeper using `stellar-rpc-client` |
| `keeper-rs/src/job_index.rs` | The same event-indexed job tracking for the Rust keeper |

## Build and test

```bash
npm ci
npm test -w sorocron-keeper-bot
npm run typecheck -w sorocron-keeper-bot
npm run keeper -- --dry-run --once     # simulate one pass, send nothing

cd keeper-rs
cargo test
cargo run --release -- --dry-run --once
```

## Safety rules both keepers follow

- Only sign `registry.execute` or `execute_batch`. Any other authorization in the simulation is refused (`checkKeeperAuth` in the SDK, the same check in `keeper-rs`).
- A batch that fails because of one job is split to find it, and that job sits out 30 ticks.
- When jobs pay in XLM, a batch is only sent if its fees cover the network cost by `MIN_PROFIT_STROOPS`.

## Further reading

- [Keeper and CLI README](../../keeper-bot/README.md), [Rust keeper README](../../keeper-rs/README.md)
- [Running a keeper in production](../guides/keeper-deployment.md)
- [Configuration](../configuration.md)
