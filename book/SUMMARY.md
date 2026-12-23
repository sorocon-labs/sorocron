# Summary

[Introduction](introduction.md)

# Getting started

- [Install](install.md)
- [Configuration](configuration.md)
- [Troubleshooting](troubleshooting.md)
- [Automate your first contract](tutorial.md)
- [Stellar CLI walkthrough](cli.md)

# Tutorials

- [Dollar-cost averaging](tutorials/dca.md)
- [Recurring subscriptions](tutorials/subscriptions.md)
- [A DEX limit order](tutorials/limit-order.md)
- [Protect a contract from archival](tutorials/ttl-guardian.md)
- [Liquidation keeper](tutorials/liquidation.md)
- [Chain two jobs with `after`](tutorials/chaining.md)
- [Example contracts](examples.md)

# Concepts

- [Architecture](architecture.md)
- [Decision records](adr/README.md)
  - [001: The executor split](adr/001-executor-split.md)
  - [002: Job spec and state](adr/002-job-spec-and-state.md)
  - [003: Charging failed runs](adr/003-charge-failed-runs.md)
  - [004: Assigned keeper windows](adr/004-assigned-keeper-windows.md)
  - [005: No stake for missed windows](adr/005-no-stake-for-missed-windows.md)
  - [006: Upgrade timelock](adr/006-upgrade-timelock.md)
  - [007: Chaining in the registry](adr/007-chaining-in-the-registry.md)
  - [008: The TTL Guardian as a job](adr/008-ttl-guardian-as-a-job.md)
  - [Template](adr/000-template.md)
- [Resource costs](costs.md)

# Security

- [Security model](security.md)
- [Threat model](threat-model.md)
- [Deploying to mainnet](guides/mainnet-deployment.md)

# Keepers

- [Keeper and CLI](reference/keeper.md)
- [Keeper in Rust](reference/keeper-rs.md)
- [Running a keeper in production](guides/keeper-deployment.md)

# Building on SoroCron

- [TypeScript SDK](reference/sdk.md)
- [React hooks](reference/react.md)
- [Generated SDK and React API reference](reference/api/README.md)

# Modules

- [contracts](modules/contracts.md)
- [examples](modules/examples.md)
- [keeper](modules/keeper.md)
- [sdk](modules/sdk.md)
- [app](modules/app.md)
- [deploy](modules/deploy.md)
- [devx](modules/devx.md)

---

[Contributing](contributing.md)
