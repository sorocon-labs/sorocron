# Running a keeper in production

A keeper earns the fee of every job it executes. This guide covers running
one 24/7: choosing how to deploy it, handling its keys, sizing its accounts,
and knowing when it needs attention. For what the keeper does each tick, see
[keeper-bot/README.md](../../keeper-bot/README.md).

## Before you start

1. **A staked keeper account.** Any Stellar account with at least the
   registry's minimum stake:
   ```bash
   npm run cli -- registry            # shows the minimum stake
   npm run cli -- keeper stake 100
   npm run cli -- keeper status
   ```
2. **XLM for network fees.** Each transaction costs about 0.2 XLM in
   resource fees plus your inclusion fee bid (see [costs](../costs.md)). Keep
   enough for a few days of runs and set `MIN_BALANCE_XLM` to warn you.
3. **An RPC endpoint.** The public testnet RPC is fine for testnet. On
   mainnet there is no public default: use a provider or run
   [stellar-rpc](https://github.com/stellar/stellar-rpc) yourself.

## Configuration

All settings are environment variables; [`.env.example`](../../keeper-bot/.env.example)
documents each one. The important ones:

| Variable | Purpose |
|---|---|
| `STELLAR_SECRET_KEY` | The staked keeper. Receives fees and signs executions. **Secret.** |
| `CHANNEL_SECRET_KEYS` | Optional extra accounts that pay for and sequence transactions, so batches go out in parallel. **Secret.** |
| `STELLAR_NETWORK`, `STELLAR_RPC_URL` | `testnet`, `mainnet` or `local`, and the RPC to use |
| `STELLAR_RPC_URLS` | Several RPC endpoints, most preferred first; the keeper fails over between them |
| `MAX_RESTORE_FEE_STROOPS` | Restore archived contract state when it costs at most this; off by default |
| `MAX_COST_PER_JOB_STROOPS` | When jobs pay in a token other than XLM, the most network cost per job the keeper accepts |
| `SOROCRON_CONTRACT_ID` | Registry address; defaults to `deployments/<network>.json` |
| `BATCH_SIZE` | Jobs per transaction, up to 20 |
| `FEE_PERCENTILE`, `MAX_INCLUSION_FEE` | Inclusion fee bidding |
| `MIN_PROFIT_STROOPS` | Don't send batches that earn less than they cost |
| `METRICS_PORT` | Prometheus `/metrics` and `/healthz` |
| `LOG_FORMAT=json` | Structured logs for your log pipeline |
| `ALERT_WEBHOOK_URL`, `ALERT_FORMAT` | Discord, Slack or JSON alerts |
| `TOPUP_STAKE_TO_XLM` | Keep at least this much staked, for example after the admin raises the minimum |

## Key handling

The keeper key controls the stake; a leaked key can be unbonded and drained
after the unbonding period.

- **Never bake keys into images or commit them.** Inject them at runtime
  from a secret store (Kubernetes Secrets backed by External Secrets or
  Sealed Secrets, Vault, AWS/GCP secret managers, systemd credentials).
- **Use channel accounts for throughput, not the keeper key.** Channel
  accounts hold only fee money; if one leaks you lose a few XLM, not stake.
- **One process per key.** Two keepers sharing a key race each other's
  sequence numbers. Scale out with different keys, or with more channels.
- **Rotate by staking a new key first,** then `keeper unbond` the old one and
  `keeper withdraw` once unbonding finishes. A key left in the rotation
  keeps being assigned windows, and misses are recorded against it, so
  unbond before shutting a keeper down for good.

## Option 1: Docker

```bash
cp keeper-bot/.env.example keeper-bot/.env      # fill it in
docker compose -f keeper-bot/docker-compose.yml up -d --build
docker compose -f keeper-bot/docker-compose.yml logs -f
```

The image runs as a non-root user, exposes metrics on 9464 and uses
`/healthz` as its Docker `HEALTHCHECK`, so `docker ps` shows unhealthy when
ticks stop succeeding. `restart: unless-stopped` brings it back after crashes
and reboots.

## Option 2: systemd

[`deploy/systemd/sorocron-keeper.service`](../../deploy/systemd/sorocron-keeper.service)
runs the built keeper as an unprivileged, sandboxed service:

```bash
sudo useradd --system --home /opt/sorocron --shell /usr/sbin/nologin sorocron
sudo git clone https://github.com/sorocon-labs/sorocron /opt/sorocron
cd /opt/sorocron && sudo npm ci && sudo npm run build -w @sorocron/sdk && sudo npm run build -w sorocron-keeper-bot
sudo install -d -m 700 -o sorocron /etc/sorocron
sudo install -m 600 -o sorocron keeper-bot/.env /etc/sorocron/keeper.env
sudo cp deploy/systemd/sorocron-keeper.service /etc/systemd/system/
sudo systemctl enable --now sorocron-keeper
journalctl -u sorocron-keeper -f
```

The unit restarts the keeper after a crash or a non-zero exit (`Restart=on-failure`), but not after a clean `systemctl stop`. It stops retrying after 5 failures in 10 minutes, which usually means bad configuration or an unfunded account; check `journalctl`. The unit and `sorocron-job-monitor.service` carry the same sandbox as the Rust unit. Node needs three exceptions: `AF_UNIX` and `AF_NETLINK` in `RestrictAddressFamilies` for name lookups, `pkey_alloc` outside `@system-service`, and `MemoryDenyWriteExecute=false` because V8's JIT writes and then runs code. CI runs `systemd-analyze verify` on every unit in `deploy/systemd/` (`scripts/verify-systemd-units.sh`).

For the Rust keeper, use [`deploy/systemd/sorocron-keeper-rs.service`](../../deploy/systemd/sorocron-keeper-rs.service) with the same `keeper.env`. Its header has the build and install steps. Enable only one of the two units per key.

## Option 3: Kubernetes

Plain manifests are in [`deploy/kubernetes/keeper.yaml`](../../deploy/kubernetes/keeper.yaml),
and a Helm chart in [`deploy/helm/sorocron-keeper`](../../deploy/helm/sorocron-keeper):

```bash
kubectl create secret generic sorocron-keeper \
  --from-literal=STELLAR_SECRET_KEY=S... \
  --from-literal=CHANNEL_SECRET_KEYS=S...,S... \
  --from-literal=ALERT_WEBHOOK_URL=https://hooks.example/...

helm install keeper deploy/helm/sorocron-keeper \
  --set network=mainnet --set rpcUrl=https://your-rpc \
  --set metrics.serviceMonitor.enabled=true \
  --set networkPolicy.enabled=true
```

Every setting in `keeper-bot/.env.example` has a value in the chart's
[`values.yaml`](../../deploy/helm/sorocron-keeper/values.yaml), and settings
left unset (`~`) keep the keeper's own default. For RPC failover, pass the
endpoints most preferred first: `--set 'rpcUrls={https://rpc-a,https://rpc-b}'`.

`metrics.serviceMonitor.enabled=true` needs the Prometheus Operator. It scrapes
every `metrics.serviceMonitor.interval` (30s). If your Prometheus only picks up
ServiceMonitors with a certain label, add it under
`metrics.serviceMonitor.labels`, for example `release: prometheus`.

Both run one replica (see "One process per key"), drop all Linux
capabilities, mount the root filesystem read-only, and use `/healthz` as
liveness and readiness probes. The release workflow publishes both
`ghcr.io/sorocon-labs/sorocron-keeper` (TypeScript) and
`ghcr.io/sorocon-labs/sorocron-keeper-rs` (Rust) with the same semver and
`latest` tags. Choose one explicitly in Helm:

```bash
helm install keeper deploy/helm/sorocron-keeper \
  --set image.repository=ghcr.io/sorocon-labs/sorocron-keeper-rs \
  --set image.tag=latest
```

You can build either image locally with
`docker build -f keeper-bot/Dockerfile .` or
`docker build -f keeper-rs/Dockerfile .`.

[`deploy/kubernetes/keeper.yaml`](../../deploy/kubernetes/keeper.yaml) sets the same variables with the same defaults as the chart. CI fails if they drift apart (`scripts/check-k8s-parity.sh`). Each variable is described in [configuration](../configuration.md).

### The Rust keeper image

[`keeper-rs/Dockerfile`](../../keeper-rs/Dockerfile) builds the Rust keeper into a distroless image that runs as the `nonroot` user (uid 65532). It takes the same environment variables and serves `/metrics` and `/healthz` on 9464, so it works in Docker Compose, the Kubernetes manifest and the Helm chart. Point `image:` or `--set image.repository=...` at it:

```bash
docker build -f keeper-rs/Dockerfile -t sorocron-keeper-rs .
docker run --env-file keeper-bot/.env -p 9464:9464 sorocron-keeper-rs
```

### Kubernetes network policy

The Helm chart leaves `networkPolicy.enabled` off by default for clusters
whose CNI does not enforce NetworkPolicy. Enable it to restrict the keeper to
DNS, HTTPS RPC/webhooks, and metrics scrapes:

```bash
helm upgrade --install keeper deploy/helm/sorocron-keeper \
  --set networkPolicy.enabled=true \
  --set 'networkPolicy.ingress.namespaceSelector.kubernetes\.io/metadata\.name=monitoring'
```

For a self-hosted RPC on a non-standard port, add its CIDR and port together;
the chart keeps the standard HTTPS rule and adds the explicit exception:

```yaml
networkPolicy:
  enabled: true
  egress:
    cidrs: ["10.20.0.0/16"]
    extraPorts: [{ port: 8000, protocol: TCP }]
```

The plain manifest includes the same default policy. Edit its `from` selector
and add an `ipBlock`/port rule when applying it to a cluster with a private
RPC. If the CNI does not support NetworkPolicy, use the Helm default (`false`)
and enforce the equivalent egress rules at the cluster firewall.

The chart can also install the monitoring resources directly:

```bash
helm upgrade --install keeper deploy/helm/sorocron-keeper \
  --set metrics.prometheusRule.enabled=true \
  --set metrics.prometheusRule.labels.release=kube-prometheus-stack \
  --set grafanaDashboard.enabled=true \
  --set grafanaDashboard.namespace=monitoring
```

The Prometheus rules and Grafana dashboard are copied from `deploy/` into the
chart and checked for drift by `scripts/check-monitoring.mjs`, so Helm and
standalone Prometheus/Grafana installs use the same definitions.

It has no shell, so there is no Docker `HEALTHCHECK`; the Kubernetes and Helm probes check `/healthz` over HTTP instead. The `runAsUser: 1000` in `keeper.yaml` also works with it, because the binary needs no home directory or writable paths.

## Monitoring

Scrape `/metrics` with Prometheus (the Kubernetes manifests carry the usual
`prometheus.io/*` annotations, and the Helm chart can create a
ServiceMonitor). The metric list and example queries are in the
[keeper README](../../keeper-bot/README.md#metrics).

Two files in `deploy/` save building these by hand:

- [`deploy/grafana/sorocron-keeper.json`](../../deploy/grafana/sorocron-keeper.json):
  import it in Grafana (Dashboards, New, Import) and pick your Prometheus
  data source. It shows runs by outcome, XLM earned, account balances, the
  fee bid against its maximum, stake against the registry minimum, tick
  health, RPC endpoints, restores, jobs set aside and any announced upgrade,
  for one keeper or all of them.
- [`deploy/prometheus/alerts.yml`](../../deploy/prometheus/alerts.yml): add
  it to `rule_files` in `prometheus.yml`. CI checks it with
  `promtool check rules`.

They implement this table, which is what to alert on at least:

| Condition | Query | Why |
|---|---|---|
| Keeper stalled | `time() - sorocron_keeper_last_tick_timestamp_seconds > 60` | RPC down, crashed, out of XLM |
| Sends failing | failed share of `sorocron_keeper_jobs_total` above 20% for 15 minutes | Fee bids too low, competition, RPC trouble |
| Due jobs not executed | due jobs with no `executed` outcome for 30 minutes | Profit threshold, fee cap or keeper allowlist suppressing runs |
| Low balance | `min(sorocron_keeper_balance_stroops) / 1e7 < 5` | Runs will start failing |
| Fee bid maxed | `sorocron_keeper_inclusion_fee_stroops >= sorocron_keeper_max_inclusion_fee_stroops` | Congestion beyond your ceiling |
| Upgrade announced | `sorocron_keeper_upgrade_available_at_seconds > 0` | New registry code is coming; unbond before it applies if you disagree |

The webhook alerts (`ALERT_WEBHOOK_URL`) cover the same failures without a
Prometheus stack, and add stake alerts: `low_stake` when the stake is
within 10% of the registry minimum, `keeper_ineligible` when the keeper
can't execute any more. `upgrade_announced` fires once per announced
registry upgrade.

To try a configuration change against the live registry first, run
`npm run keeper -- --dry-run --once`: it simulates everything and sends
nothing.

## Running several keepers

- Give each its own key and stake. With assigned windows enabled, more
  staked keepers means each gets a share of reserved runs.
- Point them at different RPC providers so one outage doesn't stop them all.
- Running the Rust keeper ([`keeper-rs`](../../keeper-rs)) alongside the
  TypeScript one diversifies implementations too.

## Upgrading

Pull the new version, rebuild and restart; the keeper has no local state
beyond its in-memory index, which it rebuilds on start. If the registry was
upgraded to a new interface `version()`, upgrade the keeper first: the CLI's
`registry` command shows the version the keeper is talking to.
