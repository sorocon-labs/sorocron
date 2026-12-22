# Changelog

All notable changes to SoroCron are documented here. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and the project uses [Semantic Versioning](https://semver.org/). Contract error codes and event fields are part of the public interface; changes to them are called out explicitly.

## [Unreleased]

### Added
- **SDK helper for TTL Guardian `extend_many`.** `ttlGuardianManyArgs` encodes a unique list of 1–20 contract addresses plus the threshold and target in ledgers. ([#329](https://github.com/sorocon-labs/sorocron/issues/329))
- **Payroll emits pay run and recipient list events.** `PayrollPaid` reports the recipient count and total paid, and `RecipientsSet` reports the replacement list count. ([#310](https://github.com/sorocon-labs/sorocron/issues/310))
- **Testkit job builders cover calendars and job links.** `JobParamsExt` provides fluent daily, weekly, resolver, follower and keeper settings, and `Harness::advance_to` advances to the next weekly UTC slot. Example tests use the helpers instead of patching `JobParams` fields. ([#307](https://github.com/sorocon-labs/sorocron/issues/307))

### Fixed
- **TTL Guardian keeps itself alive.** Each `extend` or `extend_many` call now extends the guardian's own instance and code using the requested threshold and capped target, so scheduled guardian jobs continue working past the guardian's original TTL. ([#306](https://github.com/sorocon-labs/sorocron/issues/306))
- **`vesting` implements `should_run(job_id)` for watched jobs.** `watch(job_id, beneficiary)` (admin-only) binds a scheduled job to its beneficiary and `should_run(job_id)` delegates to `should_run_for(beneficiary)` (or returns `false` for unknown jobs), fixing the README's self-resolved vesting schedule. ([#315](https://github.com/sorocon-labs/sorocron/issues/315))
- **Rust keeper `--once` exits non-zero when a pass fails.** `keeper-rs --once` now exits 1 when the tick errors, for example when the RPC endpoint is down, and 0 when it succeeds, after flushing its logs, so cron jobs and Kubernetes CronJobs can detect failed passes. Long-running mode is unchanged. ([#317](https://github.com/sorocon-labs/sorocron/issues/317))
- **Soroswap replays no longer require the yanked serde 1.0.229 release.** The test workspace now requires Kanatoko 30.1.1 or later in the 30.x series.
- **`oracle-trigger` never fires on a stale price.** Each pushed price is stored with the ledger time, the constructor takes a `max_age` in seconds (and `set_max_age` changes it), and `should_run` returns `false` once the price is older. Before, a feed that stopped updating kept firing jobs on its last price. ([#192](https://github.com/sorocon-labs/sorocron/issues/192))
- **`jobs list --status` rejects unknown statuses** instead of printing "No jobs." for a typo, and lists the valid ones. ([#205](https://github.com/sorocon-labs/sorocron/issues/205))
- **The Rust keeper stops cleanly on SIGTERM**, which Docker, systemd and Kubernetes send, instead of being killed mid-tick after the grace period. A Ctrl+C or SIGTERM during a tick now waits for the tick to finish; before, a Ctrl+C that arrived mid-tick was lost. ([#203](https://github.com/sorocon-labs/sorocron/issues/203))
- **The Helm chart passes every keeper setting.** `rpcUrls`, `resyncEveryTicks`, `maxCostPerJobStroops`, `maxRestoreFeeStroops` and `topUpStakeToXlm` map to `STELLAR_RPC_URLS`, `RESYNC_EVERY_TICKS`, `MAX_COST_PER_JOB_STROOPS`, `MAX_RESTORE_FEE_STROOPS` and `TOPUP_STAKE_TO_XLM`, and are left out of the environment when unset so the keeper keeps its defaults. Numbers are rendered in full: `alertCooldownMs: 3600000` used to reach the keeper as `3.6e+06`. ([#237](https://github.com/sorocon-labs/sorocron/issues/237))

### Security
- **Misses aren't charged for windows a keeper was moved into part way.** Who a run is assigned to depends on the keeper rotation and on who is eligible, so a keeper staking, starting to unbond or crossing the minimum stake, or the admin changing windows or the minimum, can hand a run's window to a keeper part way through it. That keeper was charged a miss if another keeper ran the job once the window, timed from the run's due time, was over, even if it had been assigned for seconds. Such changes now restart every window for miss-counting (the run itself stays open to everyone once its due-time window is over). Reported by KupiaSec as a lead in their second review round. `test_review.rs` reproduces it, and shows that a whole window still counts as a miss.
- **A job aimed at the executor never runs.** Targets are checked against the registry, executor and tokens at creation, but a job created before `set_executor` could aim at the executor's address; it's now refused at run time too (`ForbiddenTarget`), and the owner can cancel it for a refund. `test_review.rs` also shows that no job target can transfer, approve or burn the registry's tokens or get the executor to do it, and that nobody but the registry can drive the executor.
- **Batches proven equivalent to single runs.** A property test checks, over generated jobs (fee ramps, run limits, resolvers, dependencies, allowlists, assigned windows, protocol fees, repeated ids), that `execute_batch` leaves exactly the state, stats and balances the same `execute` calls in order would.
- **Keepers only sign the registry call.** A job's target can call `require_auth` on the executing keeper (for example `token.transfer(keeper, attacker, amount)`), and simulation records that under the keeper's signature; a keeper that signs its simulation as-is hands over its XLM, and with channel accounts the channel's too. The SDK (`checkKeeperAuth`, used by `execute` and `execute_batch`) and the Rust keeper now refuse any authorization beyond `registry.execute(_batch)` itself. `test_security.rs` shows the theft against a keeper that signs everything.
- **One bad job can't block the others.** A job whose target or resolver exhausts the compute budget, that asks for the keeper's authorization, or that needs a restore the keeper won't pay for makes the whole `execute_batch` simulation fail. Both keepers now split such batches to find the job, run the rest, and set the job aside for 30 ticks.
- **The admin can't freeze stake with a huge unbonding epoch.** `set_unbonding_epoch` is capped at 30 days (`MAX_UNBONDING_EPOCH`).
- **The admin can't set a minimum interval no schedule meets.** `set_min_interval` is capped at 30 days (`MAX_MIN_INTERVAL`) and fails with `InvalidSetting` (#30) above it. Its signature changes: it now returns `Result<(), Error>` instead of nothing. Before, a value like `u64::MAX` made every new job, and every interval change to an existing one, fail with `IntervalTooShort`. ([#185](https://github.com/sorocon-labs/sorocron/issues/185))
- **Keepers cap network costs for jobs paid in other tokens.** The profit check only works when fees are in XLM; otherwise batches costing more than `MAX_COST_PER_JOB_STROOPS` (1 XLM) per job aren't sent.
- **Missed assigned windows no longer cost stake.** Up to v4, a keeper that let its window pass lost up to 10% of its stake to the keeper that ran the job. A job owner who was also a keeper could block a run through another keeper's window (a resolver that says no, pausing the job, draining its balance, or adding the victim to the allowlist only after the window), then run it right after and take 10% of the victim's stake per run. Reported by KupiaSec in October 2026 and reproduced in `test_security.rs`. Since v5 a miss only updates the keeper's stats, and only when it had its whole window: no resolver or dependency, and timed from the last owner or admin change. `set_keeper_windows` takes just the window length, capped at a day; `KeeperSlashed` is replaced by `KeeperMissedWindow`. See [missed windows](docs/security.md#missed-windows).

### Added
- **Dashboard: paged job lists.** The Jobs and My jobs tables now show 50 rows per page (`PAGE_SIZE`) with keyboard-accessible Previous/Next controls and a `"Showing … of …"` summary; the current page is stored in the URL (`#/jobs?page=2`) so reloads and browser back/forward keep it, while changing a filter or search returns to page 1. ([#336](https://github.com/sorocon-labs/sorocron/issues/336))
- **Registry page shows the fee token, stake token and treasury**: the Contracts card reads them from the registry's `config()` (the fee token used to come from the deployment file), and shows "None" when no treasury is set. ([#332](https://github.com/sorocon-labs/sorocron/issues/332))
- **SDK admin transactions for multisig tooling**: `SoroCron` has a `prepare*` method for every admin function (`prepareSetPaused`, `prepareSetProtocolFee`, `prepareProposeUpgrade`, `prepareAcceptAdmin` and the rest). Each returns the simulated, unsigned transaction XDR for the admin's signers, with no `send`; `adminTimeout` sets how long it stays valid. ([#220](https://github.com/sorocon-labs/sorocron/issues/220))
- **`pendingAdmin()` in the SDK** reads `pending_admin`, the account proposed with `propose_admin` that hasn't accepted yet. ([#325](https://github.com/sorocon-labs/sorocron/issues/325))
- **SDK error table checked against the contract**: a test parses `contracts/registry/src/errors.rs` and fails when the SDK's `ERRORS` is missing a code or differs in a name or number. ([#218](https://github.com/sorocon-labs/sorocron/issues/218))
- **Dashboard: choose the network.** A selector in the sidebar (in **More** on phones) and `?network=local` point the dashboard at a local network such as `stellar/quickstart`, using the contracts in `deployments/local.json`; `?registry=` and `?rpc=` point it at another deployment. Switching reloads the registry's data, and Freighter is checked against the chosen network's passphrase, with a banner while they differ. ([#225](https://github.com/sorocon-labs/sorocron/issues/225))
- **Dashboard: edit a job.** The job owner can change the fee, highest fee, schedule, run limit, end date and resolver from an Edit dialog on the job page, checked like the New Job form, instead of cancelling and recreating the job. ([#226](https://github.com/sorocon-labs/sorocron/issues/226))
- **New Job form: keeper allowlist.** "Only let certain keepers run it" takes up to 10 keeper accounts, checks each, and sends them as the job's `keepers`. ([#228](https://github.com/sorocon-labs/sorocron/issues/228))
- **SDK: TTL Guardian events.** `decodeTtlExtended` decodes the guardian's `TtlExtended` event, and `cron.ttlEvents(contract)` returns when it last extended a contract, newest first. ([#224](https://github.com/sorocon-labs/sorocron/issues/224))
- **Rust keeper webhook alerts**: with `ALERT_WEBHOOK_URL`, `keeper-rs` posts the TypeScript keeper's alerts (`low_balance`, `low_stake`, `keeper_ineligible`, `rpc_down`, `runs_failing`) with the same Discord, Slack and generic payloads (`ALERT_FORMAT`), each at most once per `ALERT_COOLDOWN_MS`. A failing webhook is logged, never fatal. ([#210](https://github.com/sorocon-labs/sorocron/issues/210))
- **Rust keeper channel accounts**: `keeper-rs` reads `CHANNEL_SECRET_KEYS` and sends batches in parallel, one per channel. Each channel is the transaction source and pays the fees while the keeper signs only its authorization of `execute_batch`; the auth check also refuses an entry for any account but the keeper's. ([#211](https://github.com/sorocon-labs/sorocron/issues/211))
- **Rust keeper low-balance warning**: every 10 ticks `keeper-rs` reads the keeper's and channels' XLM balances, exports `sorocron_keeper_balance_stroops{account}`, and warns below `MIN_BALANCE_XLM` (default 5). ([#212](https://github.com/sorocon-labs/sorocron/issues/212))
- **One `tick` summary line per tick in both keepers**: `tick: 3 due, 2 executed, 1 skipped, 0 unprofitable, 0 failed in 1.7s`, and with `LOG_FORMAT=json`, `msg: "tick"` with `due`, `executed`, `skipped`, `unprofitable`, `failed` and `durationMs` as fields. The Rust keeper's line drops the job count it used to start with. ([#214](https://github.com/sorocon-labs/sorocron/issues/214))
- **Rust keeper restores archived state and tops up its stake.** `keeper-rs` reads `MAX_RESTORE_FEE_STROOPS`: when a batch's simulation needs archived state restored and the restore costs at most that, it sends the `RestoreFootprint` from the simulation's restore preamble and simulates the batch again; otherwise the job that needs it is set aside so the rest still run. With `TOPUP_STAKE_TO_XLM` it stakes back up to that amount before each tick. It exports `sorocron_keeper_restores_total` and `sorocron_keeper_restore_fees_stroops_total`, like the TypeScript keeper. Neither happens in a dry run. ([#213](https://github.com/sorocon-labs/sorocron/issues/213))
- **One job's run history in the SDK and React.** `cron.jobExecutions(jobId, { limit })` returns a job's `JobExecuted` receipts newest first, filtered by job id on the RPC server and paged until the server has nothing newer, instead of reading every job's runs and filtering. `topicFilter` takes topic values as well as a count. `useJobExecutions(jobId)` in `@sorocron/react` polls it. ([#222](https://github.com/sorocon-labs/sorocron/issues/222))
- **React transaction hooks.** `useCreateJob`, `useFundJob`, `useSetJobActive` and `useCancelJob` return `{ run, pending, error, hash, result }`; `run` resolves with the transaction, or `undefined` with `error` set, and every polled hook reloads after a success. ([#221](https://github.com/sorocon-labs/sorocron/issues/221))
- **A test keeps the SDK's `PAGE_SIZE` in line with the registry.** It reads `MAX_GET_JOBS_LIMIT` from `contracts/registry/src/lib.rs` and fails if the two differ, so a change to the contract can't make `getJobs` silently return fewer jobs. ([#219](https://github.com/sorocon-labs/sorocron/issues/219))
- **Prometheus alerts for due jobs that aren't executed.** The keeper now warns when due jobs persist without an executed outcome, with operator guidance for `MIN_PROFIT_STROOPS`, fee caps and keeper allowlists. ([#341](https://github.com/sorocon-labs/sorocron/issues/341))
- **Registry limits and owner-job pagination**: `limits()` exposes protocol caps, while `jobs_by_owner_page(owner, start, limit)` returns bounded pages; the SDK pages through owner jobs. Registry interface version is now 6. ([#184](https://github.com/sorocon-labs/sorocron/issues/184), [#188](https://github.com/sorocon-labs/sorocron/issues/188))
- **TTL Guardian requests are explicit**: its docs and event now describe requested thresholds and targets, not a confirmed extension; the host only extends below the threshold. ([#182](https://github.com/sorocon-labs/sorocron/issues/182))
- **Executor error propagation coverage**: tests pin target panics and contract errors passing through `try_execute` unchanged. ([#187](https://github.com/sorocon-labs/sorocron/issues/187))
- **`sorocron jobs update`** changes a job's fee (`--fee`, `--max-fee`), interval (`--every`), run limit (`--runs`), end (`--end`), resolver, dependency (`--after`) or keepers and keeps every other setting, its id, balance and history, so owners no longer cancel and recreate a job to change it. The SDK's new `getJobArgs` returns a job's arguments as stored, since `getJob` decodes them and they can't be sent back. ([#207](https://github.com/sorocon-labs/sorocron/issues/207))
- **Rust keeper RPC failover**: `keeper-rs` reads `STELLAR_RPC_URLS` like the TypeScript keeper, probes every endpoint each tick, moves off one that stops answering, keeps failing or falls more than 10 ledgers behind, and back to the preferred one once it has answered 5 probes in a row. It exports `sorocron_keeper_rpc_up`, `sorocron_keeper_rpc_active` and `sorocron_keeper_rpc_latest_ledger` per endpoint (host only, since URLs can carry API keys). ([#208](https://github.com/sorocon-labs/sorocron/issues/208))
- **Rust keeper fee bidding**: `keeper-rs` bids the `FEE_PERCENTILE` (default `p70`) of recent Soroban inclusion fees from `getFeeStats`, steps up (p90, p95, p99, then the highest seen) after a send that fails for its fee or times out and drops back after a success, never above `MAX_INCLUSION_FEE` (default 100000 stroops). `INCLUSION_FEE` still sets a fixed bid; unset, it no longer defaults to 1000. It exports `sorocron_keeper_max_inclusion_fee_stroops`, so the `SoroCronKeeperFeeBidMaxed` alert works for it. ([#209](https://github.com/sorocon-labs/sorocron/issues/209))
- **Subscription replay**: the Soroswap test suite checks USDC allowance expiry and a same-period retry after renewal against the Stellar Asset Contract. ([#199](https://github.com/sorocon-labs/sorocron/issues/199))
- **Rust keeper JSON logs**: `keeper-rs` now reads `LOG_FORMAT`; when set to `json`, it emits one JSON object per line with `time`, `level`, and `msg`, matching the TypeScript keeper. ([#204](https://github.com/sorocon-labs/sorocron/issues/204))
- **Decision records**: [`docs/adr/`](docs/adr/README.md) records why the executor is separate, why jobs are split into spec and state, why failed runs are charged, how assigned windows work and why missing one no longer costs stake, why upgrades are timelocked, why chaining lives in the registry, and why the TTL Guardian is an ordinary job. They are in the docs site under Concepts.
- **Module docs**: a page per module under `docs/modules/`, plus [install](docs/install.md), [configuration](docs/configuration.md) (every keeper and script variable) and [troubleshooting](docs/troubleshooting.md), all in the docs site.
- **Contributor tooling**: issue forms with a Module dropdown that sets the `module:*` label, a PR labeler, a malware guard on every pull request, and a security workflow (`cargo audit`, `npm audit`, CodeQL). `follow-redirects` is updated past GHSA-mrwp-f3q8-3g9p.
- **Upgrade timelock**: `upgrade` is replaced by `propose_upgrade`, `apply_upgrade` and `cancel_upgrade`. An announced upgrade can't be applied before `upgrade_delay()`, which is never shorter than `unbonding_period + unbonding_epoch`, so job owners and keepers can withdraw before new code runs. `set_upgrade_delay` lengthens it, and lengthening the epoch or the delay after an announcement pushes the pending upgrade back for good. ([#109](https://github.com/sorocon-labs/sorocron/issues/109))
- **Job ownership transfer**: `propose_job_owner` and `accept_job_owner` hand a job to another account, keeping its id, balance and history; `sorocron jobs transfer` and `jobs accept` in the CLI. ([#110](https://github.com/sorocon-labs/sorocron/issues/110))
- **Keeper RPC failover**: `STELLAR_RPC_URLS` takes several endpoints; the keeper probes them every tick and moves off one that stops answering, keeps failing or falls behind, and back once it recovers. ([#112](https://github.com/sorocon-labs/sorocron/issues/112))
- **npm releases**: release tags publish `@sorocron/sdk` and `@sorocron/react` to npm with provenance, and CI checks what would be published on every pull request. Published packages export only the build. ([#115](https://github.com/sorocon-labs/sorocron/issues/115))
- **Callback tests**: targets and resolvers that call back into the registry mid-run (execute, batch, cancel, fund, withdraw, update) are rejected and leave every balance consistent. ([#118](https://github.com/sorocon-labs/sorocron/issues/118))
- **Dashboard tests**: the New Job form and how every job status is shown, run in CI. ([#119](https://github.com/sorocon-labs/sorocron/issues/119))
- **Recent keeper reputation**: `keeper_stats` adds `recent_lateness` and `recent_miss_bps`, moving averages where each run counts for 1/8, kept in a small entry of their own so a run costs the same however long a keeper has run. Shown by `sorocron keeper status` and the dashboard. ([#122](https://github.com/sorocon-labs/sorocron/issues/122))
- **Archived-state restores**: with `MAX_RESTORE_FEE_STROOPS` set, the keeper restores a job target's archived state when the restore costs at most that, then runs the job in the same tick; the SDK raises `RestoreRequiredError` with the restore's fee and a `restore()` function. ([#111](https://github.com/sorocon-labs/sorocron/issues/111))
- **Rust keeper batching and metrics**: `keeper-rs` runs due jobs in `execute_batch` transactions, sends only batches that run something and pay for themselves, and serves `/metrics` and `/healthz` with the TypeScript keeper's metric names. ([#116](https://github.com/sorocon-labs/sorocron/issues/116))
- **Dashboard accessibility**: selects are WAI-ARIA comboboxes with Home and End, the date picker's calendar has rows and arrow-key, Page Up and Page Down navigation and returns focus on close, job lists name each job with its status and schedule, headings follow the page outline, and secondary text meets WCAG AA contrast in both themes. `axe-core` checks run in CI. ([#120](https://github.com/sorocon-labs/sorocron/issues/120))

- **Keeper dry runs**: `npm run keeper -- --dry-run` simulates every batch and logs what it would execute, with earnings and costs, and never funds, stakes, restores, signs or sends. ([#113](https://github.com/sorocon-labs/sorocron/issues/113))
- **Keeper dashboard and alert rules**: `deploy/grafana/sorocron-keeper.json` and `deploy/prometheus/alerts.yml` cover runs, earnings, balances, fee bids, tick health, RPC endpoints, restores and announced upgrades. CI runs `promtool check rules` and checks that both only query metrics the keepers export; the keeper adds `sorocron_keeper_max_inclusion_fee_stroops`. ([#135](https://github.com/sorocon-labs/sorocron/issues/135))
- **Upgrade alerts**: the keeper reads `pending_upgrade` every tick, posts one `upgrade_announced` alert per announcement saying when it can be applied, and exports `sorocron_keeper_upgrade_available_at_seconds`. ([#132](https://github.com/sorocon-labs/sorocron/issues/132))

- **CLI `--json`**: every command prints one JSON document instead of text, with amounts in stroops as strings; commands that send add `tx_hash`, and errors keep the contract error's code and name. ([#114](https://github.com/sorocon-labs/sorocron/issues/114))
- **`sorocron jobs watch <id>`** prints each run (fee, lateness, transaction), top-up, pause, update, handover and cancellation of a job as it lands; `--from-ledger` replays and `--json` prints one object per line. ([#133](https://github.com/sorocon-labs/sorocron/issues/133))
- **Owner alerts**: `sorocron jobs monitor` posts to a Discord, Slack or generic webhook once when a job's balance drops below `--min-runs` runs, once when it pauses itself after failures, and once before its end time, with a Docker Compose profile and a systemd unit for running it continuously. ([#136](https://github.com/sorocon-labs/sorocron/issues/136))

- **Fee suggestions**: `suggestFee` (and `cron.suggestFee`) in the SDK simulates a job's call, adds the registry's measured overhead and the recent p90 inclusion fee, and suggests a fee with a 50% margin. The New Job form shows it with a one-click "use this" and warns when the chosen fee is below what a keeper pays; `sorocron jobs create` prints it and warns too. ([#138](https://github.com/sorocon-labs/sorocron/issues/138))

- **Dashboard handovers and upgrade notices**: a job's owner can offer it to another account from the job page (Transfer), see the pending offer and withdraw it; the account it's offered to gets an Accept prompt on the job and a "Waiting for you to accept" list on My jobs. While the admin has announced a registry upgrade, every page shows its code hash and a countdown to when it can be applied, and the Registry page lists the upgrade delay. The SDK adds `handoversTo(address)`, `offersTo`, and server-side topic filters for `fetchEvents` (`topics`, `topicFilter`). ([#131](https://github.com/sorocon-labs/sorocron/issues/131))

- **Typed registry events**: `decodeEvent` in the SDK decodes all 32 registry events into a discriminated union (`TypedRegistryEvent`) with camelCase, correctly typed fields, generated from the contract interface by `scripts/gen-events.py`. A test fails when the contract declares an event or field the SDK can't decode, and the keeper's job index now reads typed events. ([#134](https://github.com/sorocon-labs/sorocron/issues/134))

### Fixed
- `fetchEvents` no longer fails when it clamps a start ledger to the RPC server's retention window just as that window moves on; it starts a minute inside it.
- Dialogs no longer add a second page banner for screen readers: their header was a `<header>` outside `<main>`.
- The keeper splits a batch that costs more than it earns instead of skipping all of it, so one expensive job no longer holds back cheap ones.
- The dashboard's Attention filter now includes failing jobs, which were only listed under All.

### Changed
- **Registry WASM 4.4 KB smaller** (58,585 to 54,197 bytes, 5.8 KB under the budget) with no change to its code or interface: doc comments on exported items keep their first sentence and what sentinel values mean, and the rest moved to `//` comments, which soroban-sdk doesn't copy into the contract spec. `scripts/spec-sizes.py` shows where a contract's bytes go, and `docs/costs.md` sets out the budget policy. ([#128](https://github.com/sorocon-labs/sorocron/issues/128))
- The testnet registry was upgraded in place from v4 to v5 on 2026-10-16 (WASM `11f15741…2872`), keeping its address, jobs and keeper stake; rehearsed first against the deployed v4 WASM. Later the same day it moved to WASM `8b834776…3321` (the fixes from #154) through the new timelock: `propose_upgrade`, an hour's wait during which the reference keeper raised its `upgrade_announced` alert, then `apply_upgrade`.
- Debug builds compile dependencies without debug info and the workspace with line tables only: the registry's test build drops from 1.9 GB to 0.9 GB.

### Interface
- `KeeperStats` gains `recent_lateness` and `recent_miss_bps`.
- Interface version 5. New functions: `propose_upgrade`, `apply_upgrade`, `cancel_upgrade`, `set_upgrade_delay`, `pending_upgrade`, `upgrade_delay`, `propose_job_owner`, `accept_job_owner`, `pending_job_owner`. Removed: `upgrade`.
- New errors: `NoPendingUpgrade` (33), `UpgradeNotReady` (34), `NoPendingOwner` (35).
- New events: `UpgradeProposed`, `UpgradeCancelled`, `UpgradeDelaySet`, `JobOwnerProposed`, `JobOwnerChanged`. New type: `PendingUpgrade`.
- Storage: three new keys; every existing entry keeps its layout.

## [0.3.0] - 2026-10-07

### Added
- **`update_job`**: owners change a job's function, args, interval, fee, `max_runs`, `end_at` and resolver; balance and `next_run` are kept. ([#10](https://github.com/sorocon-labs/sorocron/issues/10))
- **`create_jobs`**: register up to 20 jobs with a single token transfer, all or nothing. ([#64](https://github.com/sorocon-labs/sorocron/issues/64))
- **`execute_batch`**: keepers run up to 20 jobs per transaction; jobs that aren't due or whose target fails are skipped instead of reverting the batch, and fees are paid in one transfer. ([#33](https://github.com/sorocon-labs/sorocron/issues/33))
- **`upgrade` and `version`**: admin-gated code upgrades that keep storage and address; `version()` returns the interface version (3). ([#11](https://github.com/sorocon-labs/sorocron/issues/11))
- **`@sorocron/sdk`** (`packages/sdk`): typed TypeScript client, argument builders, schedule helpers and `SoroCronError`. ([#27](https://github.com/sorocon-labs/sorocron/issues/27))
- **Web dashboard** (`app/`): browse jobs, schedule and manage them with Freighter, stake as a keeper. Deployed to GitHub Pages from `main`. ([#28](https://github.com/sorocon-labs/sorocron/issues/28))
- **Keeper stake top-ups**: `sorocron keeper topup [--to] [--max] [--dry-run]` stakes back up to a target and does nothing when already there, and `TOPUP_STAKE_TO_XLM` makes the keeper node do it each tick after slashing. The end-to-end CI job now takes a second keeper through register, top up, unbond and withdraw. ([#76](https://github.com/sorocon-labs/sorocron/issues/76))
- **Keeper observability**: Prometheus `/metrics`, `/healthz` liveness endpoint, `LOG_FORMAT=json`, Docker `HEALTHCHECK`, clean SIGTERM shutdown. ([#25](https://github.com/sorocon-labs/sorocron/issues/25), [#73](https://github.com/sorocon-labs/sorocron/issues/73))

### Changed
- soroban-sdk 27 → 28. Contract WASM is now built with `stellar contract build` (Stellar CLI v25.2+); CI installs it with `stellar/stellar-cli`.
- Target calls go through the executor's `try_execute`: a failing target now returns `TargetFailed` instead of the target's own error, and nothing is written.

### Interface
- New errors: `TargetFailed` (23), `InvalidBatchSize` (24), `LengthMismatch` (25).
- New events: `JobUpdated`, `Upgraded`.
- New type: `JobUpdate`. Storage layout is unchanged from v0.2.0, but the testnet deployment predates several v0.2.x additions and should be redeployed.

## [0.2.0] - 2026-09-15

### Added
- **Executor contract** (`contracts/executor`): performs every target call on the registry's behalf and holds no funds, so jobs can never act with the authority of the contract that custodies deposits and stakes. Connected once with `set_executor`. ([#1](https://github.com/sorocon-labs/sorocron/issues/1))
- **TTL Guardian** (`contracts/ttl-guardian`): schedule `extend(contract, threshold, extend_to)` to keep a contract's instance and code from being archived. ([#4](https://github.com/sorocon-labs/sorocron/issues/4))
- **Two-step admin transfer:** `propose_admin`, `accept_admin`, `pending_admin`. ([#6](https://github.com/sorocon-labs/sorocron/issues/6))
- **Per-job pause:** `set_job_active` lets owners pause and resume a job without losing its id, balance or schedule. ([#9](https://github.com/sorocon-labs/sorocron/issues/9))
- Keeper bot: deploys and connects the executor and guardian; the demo also schedules a guardian job..
- `SECURITY.md`, `CODE_OF_CONDUCT.md`, `CHANGELOG.md`, Dependabot, CODEOWNERS, and a WASM size budget in CI.

### Changed
- `execute` calls targets through the executor. `is_due` returns `false` until an executor is connected.
- `Config` gains `executor: Option<Address>`; `Job` gains `active: bool`.

### Interface
- New errors: `ExecutorNotSet` (16), `ExecutorAlreadySet` (17), `NoPendingAdmin` (18), `JobPaused` (19).
- New events: `ExecutorSet`, `AdminProposed`, `AdminChanged`, `JobActiveSet`; TTL Guardian emits `TtlExtended`.
- Storage layout changed; v0.1.0 deployments must be redeployed.

## [0.1.0] - 2026-09-15

### Added
- Registry contract: interval jobs with fee escrow in any SEP-41 token, optional resolver conditions, `max_runs`, catch-up-safe scheduling.
- Keeper staking with an unbonding period; emergency pause that never blocks cancellations or withdrawals.
- Example target (`counter`) and resolver (`flag-resolver`).
- TypeScript keeper node, testnet deploy script and end-to-end demo.
- Architecture and security documentation, CI (fmt, clippy, tests, WASM build).

[0.3.0]: https://github.com/sorocon-labs/sorocron/compare/v0.2.0...HEAD
[0.2.0]: https://github.com/sorocon-labs/sorocron/compare/v0.1.0...v0.2.0
[0.1.0]: https://github.com/sorocon-labs/sorocron/releases/tag/v0.1.0
