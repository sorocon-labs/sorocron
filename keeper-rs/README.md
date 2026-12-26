# SoroCron keeper (Rust)

A keeper node in Rust, for operators who prefer Rust services to Node. It
reads the same environment variables as the [TypeScript keeper](../keeper-bot),
so one `.env` works for both.

```bash
cd keeper-rs
export STELLAR_SECRET_KEY=S...          # a staked keeper (npm run cli -- keeper stake 100)
cargo run --release                     # run until Ctrl+C or SIGTERM
cargo run --release -- --once           # one pass
cargo run --release -- --dry-run --once # simulate only, never send
```

| Variable | Default |
|---|---|
| `STELLAR_SECRET_KEY` | required, except for `--dry-run` |
| `STELLAR_NETWORK` | `testnet` (`mainnet`, `local`) |
| `STELLAR_RPC_URL` | public testnet RPC; required on mainnet |
| `STELLAR_RPC_URLS` | off; several endpoints, most preferred first, to fail over between (replaces `STELLAR_RPC_URL`) |
| `SOROCRON_CONTRACT_ID` | from `deployments/<network>.json` |
| `POLL_INTERVAL_MS` | `10000` |
| `FEE_PERCENTILE` | `p70`: the share of recent Soroban inclusion fees to bid |
| `MAX_INCLUSION_FEE` | `100000` stroops: the highest inclusion fee it bids |
| `INCLUSION_FEE` | off; set it to always bid this many stroops instead |
| `BATCH_SIZE` | `10` jobs per `execute_batch` (at most 20) |
| `RESYNC_EVERY_TICKS` | `360`: read every job again after this many ticks, as a safety net for the event index |
| `MIN_PROFIT_STROOPS` | `0`: skip batches whose XLM fees don't cover the network cost by this much |
| `METRICS_PORT` | off; set it to serve `/metrics` and `/healthz` |
| `LOG_FORMAT` | `text`; set to `json` for one JSON object per line |
| `MAX_COST_PER_JOB_STROOPS` | `10000000`: when jobs pay in another token, the most network cost per job it accepts |
| `CHANNEL_SECRET_KEYS` | off; comma-separated channel accounts that send batches in parallel and pay their network fees |
| `MIN_BALANCE_XLM` | `5`: warn when the keeper or a channel holds less XLM |
| `ALERT_WEBHOOK_URL` | off; post alerts to this webhook |
| `ALERT_FORMAT` | `generic` (`discord`, `slack`) |
| `ALERT_COOLDOWN_MS` | `3600000`: each alert repeats at most once per cooldown |
| `MAX_RESTORE_FEE_STROOPS` | `0` (off): restore archived state a batch needs when the restore's resource fee is at most this |
| `TOPUP_STAKE_TO_XLM` | `0` (off): before each tick, stake up to this many XLM whenever the keeper holds less |

When a job's target (or its resolver) has archived state, the batch's
simulation asks for a restore first. With `MAX_RESTORE_FEE_STROOPS` set and
the restore's resource fee at or below it, the keeper sends the
`RestoreFootprint` from the simulation's restore preamble, logs
`restored archived state for ~N stroops`, and simulates the batch again.
Otherwise the job that needs it is found and set aside like any job that
stops its batch, with the reason in the log, so it doesn't hold up the
others. A dry run only logs what it would restore. Restores count in
`sorocron_keeper_restores_total` and their fees in
`sorocron_keeper_restore_fees_stroops_total`, as in the TypeScript keeper.

With `TOPUP_STAKE_TO_XLM` set, the keeper reads its stake before every tick
(the first one included) and stakes the difference when it holds less, for
example after the admin raises the minimum, logging `topped up stake by 60
XLM to 100 XLM`. It does nothing while unbonding, since the registry refuses
new stake then, and never in a dry run. A failed top-up is logged as a
warning and the tick goes ahead.

Before signing, it checks the transaction authorizes nothing but
`registry.execute_batch`: a job's target that asks for the keeper's own
authorization is refused, and so is an entry for any account but the
keeper's. A batch that fails because of one job is retried
job by job, and that job sits out 30 ticks. A batch that costs more than it earns is
split in halves, so one expensive job doesn't hold back cheap ones.

The inclusion fee, on top of the simulated resource fee, follows the
network: each tick the keeper reads recent Soroban inclusion fees with
`getFeeStats` and bids their `FEE_PERCENTILE`. A send that fails for its fee
or times out raises the bid one step for the next batch (p90, p95, p99, then
the highest fee seen) and a successful send drops it back, never above
`MAX_INCLUSION_FEE`. When `getFeeStats` fails it bids from the last stats it
had, or 100 stroops (the network minimum) before it has any.

With several `STELLAR_RPC_URLS`, the keeper asks each for its latest ledger
at the start of every tick (at most 5 seconds each, all at once) and uses
the first, in your order, that answered, hasn't failed 3 ticks in a row and
is no more than 10 ledgers behind the furthest-ahead one. It moves off a
failing or lagging endpoint, logging `switching RPC endpoint from ... to
...`, and back once the preferred one has answered 5 probes in a row.
`/metrics` shows each endpoint by host only, since URLs often carry an API
key: `sorocron_keeper_rpc_up`, `sorocron_keeper_rpc_active` and
`sorocron_keeper_rpc_latest_ledger`, with an `endpoint` label.

The first tick reads every job with `get_jobs` pages (50 per call). After
that the keeper follows the registry's events with one `getEvents` call per
tick and picks the due jobs from its own index, so a tick's cost follows the
jobs that are due rather than all of them. It reads every job again every
`RESYNC_EVERY_TICKS` ticks, after switching RPC endpoint, and when its cursor
falls outside the server's event window. If the index can't be built (the
server doesn't serve events, say), it logs why, asks the registry with
`due_jobs(start, limit)` pages instead, and tries again 30 ticks later. A
`--once` pass always uses those pages, since it would use an index only once;
registries without `limits` get one `is_due` per job.

Due jobs run in `execute_batch` transactions of up to `BATCH_SIZE`. Each batch is
simulated first: the result says which jobs would run (resolvers, windows and
dependencies included). Jobs that wouldn't are left out of the transaction,
and it is only sent if something runs and,
when jobs pay in XLM, their fees cover the resource and inclusion fees. The
transaction is assembled from the simulation (footprint, resource fee,
authorization entries), signed with the keeper's ed25519 key and submitted
with [`stellar-rpc-client`](https://crates.io/crates/stellar-rpc-client), the
library the Stellar CLI uses. Registry errors from simulation are shown by
name, so you see `JobNotDue (#7)` rather than a raw host error.

```text
[1791598535] keeper GDVEU3...JCZA57 on testnet, batches of 10, metrics on :19464 (dry run: nothing is sent)
[1791598537] jobs 0,1: skipped (KeeperNotFound (#11))
[1791598537] tick: 2 due, 0 executed, 2 skipped, 0 unprofitable, 0 failed in 1.7s
```

(Above: a dry run against testnet with an unstaked key, so the registry
refuses the batch.)

Each tick ends with that one `tick` line, the same as the TypeScript
keeper's. With `LOG_FORMAT=json` it is `"msg": "tick"` with `due`,
`executed`, `skipped`, `unprofitable`, `failed` and `durationMs` as fields of
their own:

```json
{"due":2,"durationMs":1712,"executed":0,"failed":0,"level":"info","msg":"tick","skipped":2,"time":"2026-10-07T12:00:01.712Z","unprofitable":0}
```

With `CHANNEL_SECRET_KEYS`, batches go out from channel accounts, one batch
in flight per channel, so a tick with many due jobs sends several at once.
Each channel is the transaction source and pays its network fees; the keeper
only signs its authorization of `execute_batch` (an address-credential entry
valid for 100 ledgers), and the transaction is simulated again with that
signature before it is sent. Fund each channel with a few XLM; it needs no
stake. Without channels, the keeper sends its own transactions one at a time.

On the first tick and every 10th after it, the keeper reads its own and each
channel's XLM balance, exports it as `sorocron_keeper_balance_stroops` with
an `account` label, and below `MIN_BALANCE_XLM` logs
`G... is low on XLM (1.50); fund it or sends will fail`.

With `ALERT_WEBHOOK_URL` set it posts the TypeScript keeper's alerts, with
the same names and payloads: `low_balance` (per account), `low_stake`
(within 10% of the registry minimum), `keeper_ineligible`, `rpc_down` (3
failed ticks in a row) and `runs_failing` (every send failed for 3 ticks in
a row). `ALERT_FORMAT=discord` or `slack` sends a chat message; `generic`
sends `{source, kind, severity, message, details, time}`. Each alert repeats
at most once per `ALERT_COOLDOWN_MS` and can fire again as soon as its
problem clears. A webhook that fails is logged and never stops the keeper.

With `METRICS_PORT` set, `/metrics` serves Prometheus text with the
TypeScript keeper's names (`sorocron_keeper_ticks_total`,
`sorocron_keeper_jobs_total{outcome}`, `sorocron_keeper_batches_total`, ...),
so the same dashboards and alerts work for both, and `/healthz` answers 200
while ticks succeed and 503 once the last success is older than three poll
intervals (at least a minute). Each tick it also exports
`sorocron_keeper_stake_stroops`, `sorocron_keeper_min_stake_stroops` and
`sorocron_keeper_unbonding_at_seconds` (0 when the keeper is not unbonding).

Ctrl+C, and on Linux and macOS SIGTERM (what `docker stop`, systemd and
Kubernetes send), stops the keeper with `shutting down` in the log and exit
code 0. A signal that arrives during a tick lets the tick finish first, so
give the keeper a stop timeout longer than a tick: Docker's `--stop-timeout`
or Kubernetes' `terminationGracePeriodSeconds`.

Exit codes:

- `0`: a `--once` tick succeeded, or a long-running keeper stopped on
  Ctrl+C/SIGTERM.
- `1`: a `--once` tick failed (for example, every RPC endpoint was down), or
  startup failed (bad configuration, unreadable registry config, or metrics
  port in use).

A `--once` pass writes its logs before returning the status, so cron, CI and
Kubernetes CronJobs can treat a non-zero exit as a failed pass.

## Compared with the TypeScript keeper

| | TypeScript (`keeper-bot`) | Rust (`keeper-rs`) |
|---|---|---|
| Finding due jobs | Index kept from registry events | Same; `due_jobs` pages for `--once` or without events |
| `execute_batch` with simulation and profit check | Yes | Yes |
| Prometheus `/metrics` and `/healthz` | Yes | Yes, core metrics with the same names |
| Inclusion fee | Bids from recent network fees, escalates on failure | Same, or a fixed `INCLUSION_FEE` |
| Channel accounts for parallel sends | Yes | Yes |
| Several RPC endpoints with failover | Yes | Yes |
| Webhook alerts | Yes | Yes, the same alerts and payloads |
| Restoring archived state | Yes, up to `MAX_RESTORE_FEE_STROOPS` | Yes, up to `MAX_RESTORE_FEE_STROOPS` |
| Stake top-ups | Yes | Yes, `TOPUP_STAKE_TO_XLM` |
| `--dry-run` | No | Yes |

```bash
cargo test
cargo clippy --all-targets -- -D warnings
```

It is a separate Cargo workspace, so its async and RPC dependencies never
enter the contracts' build.
