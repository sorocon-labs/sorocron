# Module: deploy

Label: `module:deploy`

Everything needed to run keepers in production and to know where the contracts live.

## Paths

| Path | What it holds |
|---|---|
| `keeper-bot/Dockerfile`, `keeper-bot/docker-compose.yml` | Keeper image, and a compose file with the keeper and an optional `job-monitor` service (`--profile monitor`) |
| `deploy/systemd/` | systemd unit for the job monitor |
| `deploy/kubernetes/keeper.yaml` | Plain Kubernetes manifests |
| `deploy/helm/sorocron-keeper/` | Helm chart (`values.yaml`, deployment, service, NetworkPolicy, PrometheusRule and Grafana templates) |
| `deploy/prometheus/alerts.yml` and `deploy/helm/sorocron-keeper/files/alerts.yml` | Alert rules; the monitoring check enforces that the copies match |
| `deploy/grafana/sorocron-keeper.json` and `deploy/helm/sorocron-keeper/files/sorocron-keeper.json` | Grafana dashboard; the monitoring check enforces that the copies match |
| `deployments/testnet.json` | Deployed contract addresses, read by the SDK, CLI, keepers and app |
| `deployments/mainnet.json` | Written by a mainnet deployment: addresses, multisig admin and code hashes |

## Checks

```bash
docker build -f keeper-bot/Dockerfile -t sorocron-keeper .
node scripts/check-monitoring.mjs      # dashboard and alerts only use exported metrics; both keepers export the stake gauges
```

The release workflow redeploys testnet on every release tag, checks weekly that the registry still exists, and opens a PR updating `deployments/testnet.json` when it redeploys.

## Further reading

- [Running a keeper in production](../guides/keeper-deployment.md)
- [Deploying to mainnet](../guides/mainnet-deployment.md)
- [Configuration](../configuration.md)
