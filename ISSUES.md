# Issues

Seventy-six scoped issues across the seven SoroCron modules, tagged **trivial**, **medium** or **high** by implementation effort, not by importance.

Every issue names the files and functions involved, says what to change, and lists acceptance criteria a reviewer can check, including tests. They come from reading the code: where an issue says a value is hardcoded or a feature is missing in one keeper, that is a real line in this repository.

**All of them are filed on GitHub and the numbers match.** #182 here is [issue #182 on GitHub](https://github.com/sorocon-labs/sorocron/issues/182). This file is the readable index; discussion and assignment happen on GitHub. Labels there mirror this file: `module:*`, `trivial` / `medium` / `high`, `bug` / `enhancement`, and `Stellar Wave`.

| Module | Issues | trivial | medium | high |
|---|---|---|---|---|
| `module:contracts`: registry, executor, TTL Guardian | 10 | 6 | 3 | 1 |
| `module:examples`: example contracts and tutorials | 11 | 7 | 3 | 1 |
| `module:keeper`: TypeScript keeper, CLI and Rust keeper | 12 | 6 | 5 | 1 |
| `module:sdk`: TypeScript SDK and React hooks | 10 | 7 | 3 | 0 |
| `module:app`: web dashboard | 12 | 7 | 4 | 1 |
| `module:deploy`: running keepers in production | 10 | 7 | 2 | 1 |
| `module:devx`: CI, scripts, docs site | 11 | 7 | 3 | 1 |
| **Total** | **76** | **47** | **23** | **6** |

## Where to start

These touch one or two files and have an obvious finished state (`good first issue`): [#186](https://github.com/sorocon-labs/sorocron/issues/186), [#187](https://github.com/sorocon-labs/sorocron/issues/187), [#194](https://github.com/sorocon-labs/sorocron/issues/194), [#201](https://github.com/sorocon-labs/sorocron/issues/201), [#203](https://github.com/sorocon-labs/sorocron/issues/203), [#205](https://github.com/sorocon-labs/sorocron/issues/205), [#217](https://github.com/sorocon-labs/sorocron/issues/217), [#223](https://github.com/sorocon-labs/sorocron/issues/223), [#230](https://github.com/sorocon-labs/sorocron/issues/230), [#232](https://github.com/sorocon-labs/sorocron/issues/232), [#238](https://github.com/sorocon-labs/sorocron/issues/238), [#240](https://github.com/sorocon-labs/sorocron/issues/240), [#248](https://github.com/sorocon-labs/sorocron/issues/248), [#251](https://github.com/sorocon-labs/sorocron/issues/251).

Comment on an issue to ask for it, then wait until a maintainer assigns it to you before you start. Pull requests for an issue that is not assigned to their author are closed without review. Issues marked **Overlaps** touch the same code as another issue: agree on who does what on the issue first.

---

## `module:contracts`: registry, executor, TTL Guardian

Paths: `contracts/registry`, `contracts/executor`, `contracts/ttl-guardian`, `contracts/testkit`, `contracts/bench`

### trivial

- **[#182](https://github.com/sorocon-labs/sorocron/issues/182) TTL Guardian: say that `TtlExtended` is published even when nothing was extended** (enhancement)
  `extend_one` in `contracts/ttl-guardian/src/lib.rs` always publishes `TtlExtended` and returns `extend_to`, even when the contract's TTL was already above `threshold` and `env.deployer().extend_ttl` did nothing.
- **[#183](https://github.com/sorocon-labs/sorocron/issues/183) TTL Guardian: refuse duplicate contracts in `extend_many`** (enhancement)
  `extend_many` in `contracts/ttl-guardian/src/lib.rs` loops over `contracts` without checking for repeats.
- **[#184](https://github.com/sorocon-labs/sorocron/issues/184) Registry: a `limits()` view so clients stop hardcoding constants** (enhancement)
  `MAX_GET_JOBS_LIMIT`, `MAX_BATCH`, `MAX_JOB_KEEPERS` and `MAX_ACTIVE_KEEPERS` are `pub const` in `contracts/registry/src/lib.rs` but not readable on-chain.
- **[#185](https://github.com/sorocon-labs/sorocron/issues/185) Registry: reject `set_min_interval` values that make every existing schedule invalid** (enhancement)
  `set_min_interval` in `contracts/registry/src/lib.rs` accepts any `u64`, including values like `u64::MAX`, with no upper bound or event of the effect on live jobs.
- **[#186](https://github.com/sorocon-labs/sorocron/issues/186) Registry: test that `cancel_job` drops a pending ownership offer** (enhancement, good first issue)
  `storage::remove_job` in `contracts/registry/src/storage.rs` calls `remove_pending_owner`, so cancelling a job withdraws any `propose_job_owner` offer.
- **[#187](https://github.com/sorocon-labs/sorocron/issues/187) Executor: test that a failing target's error reaches the registry** (enhancement, good first issue)
  `contracts/executor/src/lib.rs` has three tests: it stores the registry, forwards a call, and rejects other callers.

### medium

- **[#188](https://github.com/sorocon-labs/sorocron/issues/188) Registry: page through an owner's jobs** (enhancement)
  `jobs_by_owner(owner)` returns the whole `Vec<u64>` from one storage entry.
- **[#189](https://github.com/sorocon-labs/sorocron/issues/189) Registry: a `due_jobs(start, limit)` view for keepers** (enhancement)
  Keepers learn which jobs are due one `is_due(job_id)` simulation at a time.
  Overlaps: #137, #208.
- **[#190](https://github.com/sorocon-labs/sorocron/issues/190) Bench: fail CI when a registry call gets more expensive** (enhancement)
  `contracts/bench/src/main.rs` measures CPU, memory and read/write bytes per call and `docs/costs.md` quotes the numbers, but nothing compares them over time.
  Overlaps: #255.

### high

- **[#191](https://github.com/sorocon-labs/sorocron/issues/191) Registry: assigned windows for more than 64 keepers** (enhancement)
  `MAX_ACTIVE_KEEPERS = 64` in `contracts/registry/src/lib.rs` bounds the rotation used for assigned windows; `docs/security.md` lists it as a known limitation.

---

## `module:examples`: example contracts and tutorials

Paths: `contracts/examples`, `integration-tests`, `docs/tutorials`

### trivial

- **[#192](https://github.com/sorocon-labs/sorocron/issues/192) oracle-trigger: never fire on a stale price** (bug)
  `contracts/examples/oracle-trigger/src/lib.rs` stores only the last `update_price` value with no timestamp, so `should_run` keeps firing on a price pushed days ago.
- **[#193](https://github.com/sorocon-labs/sorocron/issues/193) flag-resolver: one flag per job** (enhancement)
  `should_run(_job_id)` in `contracts/examples/flag-resolver/src/lib.rs` ignores the job id, so one resolver instance gates every job that uses it.
- **[#194](https://github.com/sorocon-labs/sorocron/issues/194) vesting: test release before the cliff, after the end and twice in a row** (enhancement, good first issue)
  `contracts/examples/vesting/src/lib.rs` has 306 lines and two tests.
- **[#195](https://github.com/sorocon-labs/sorocron/issues/195) counter: test it through a real job** (enhancement)
  `contracts/examples/counter/src/lib.rs` has one test that calls `increment` directly.
- **[#196](https://github.com/sorocon-labs/sorocron/issues/196) Examples: a README in each example directory** (enhancement)
  Example docs live only in `contracts/examples/README.md`.
- **[#200](https://github.com/sorocon-labs/sorocron/issues/200) Tutorial: protect a contract from archival with the TTL Guardian** (enhancement)
  The README shows the guardian's job parameters in a code block, but there is no step-by-step tutorial like `docs/tutorials/dca.md`.
- **[#201](https://github.com/sorocon-labs/sorocron/issues/201) timelock-resolver: test a proposal exactly at the window edges** (enhancement, good first issue)
  `contracts/examples/timelock-resolver/src/lib.rs` has three tests, none at the exact first and last second of the execution window, which is where off-by-one bugs live.

### medium

- **[#197](https://github.com/sorocon-labs/sorocron/issues/197) Example: auto-compounding vault** (enhancement)
  `CONTRIBUTING.md` names auto-compounding as a reference workload, and the New Job form's dependency hint says "harvest, then compound", but no example shows it.
- **[#198](https://github.com/sorocon-labs/sorocron/issues/198) Example: batch payroll** (enhancement)
  `CONTRIBUTING.md` also names batch payments, and none of the 14 examples pays several recipients in one run.
- **[#199](https://github.com/sorocon-labs/sorocron/issues/199) Soroswap replays for the subscription example** (enhancement)
  `integration-tests/soroswap` replays only `dca` and `limit-order` against real router WASM.

### high

- **[#202](https://github.com/sorocon-labs/sorocron/issues/202) Example: liquidation keeper for a lending position** (enhancement)
  Liquidations are the first use case in the README's problem statement, but no example shows a health-factor resolver plus a liquidation target.

---

## `module:keeper`: TypeScript keeper, CLI and Rust keeper

Paths: `keeper-bot`, `keeper-rs`

### trivial

- **[#203](https://github.com/sorocon-labs/sorocron/issues/203) Rust keeper: shut down cleanly on SIGTERM** (bug, good first issue)
  The loop in `keeper-rs/src/main.rs` only listens for `tokio::signal::ctrl_c()`.
- **[#204](https://github.com/sorocon-labs/sorocron/issues/204) Rust keeper: JSON logs with `LOG_FORMAT=json`** (enhancement)
  `log` in `keeper-rs/src/main.rs` prints `[unix] message`.
- **[#205](https://github.com/sorocon-labs/sorocron/issues/205) CLI: validate `jobs list --status`** (enhancement, good first issue)
  `jobs list --status <status>` in `keeper-bot/src/cli.ts` filters with `jobStatus(j, t) === opts.status`.
- **[#206](https://github.com/sorocon-labs/sorocron/issues/206) CLI: `jobs list --owner` should use `jobs_by_owner`** (enhancement)
  `jobs list --mine` and `--owner` in `keeper-bot/src/cli.ts` call `cron.allJobs()` and filter in memory, reading every job in the registry to show one owner's.
- **[#212](https://github.com/sorocon-labs/sorocron/issues/212) Rust keeper: warn on low balance with `MIN_BALANCE_XLM`** (enhancement)
  The TypeScript keeper warns when the keeper's or a channel's XLM drops below `MIN_BALANCE_XLM` (`keeper-bot/src/balance.ts`).
- **[#214](https://github.com/sorocon-labs/sorocron/issues/214) Keeper: log the tick summary as one structured line** (enhancement)
  `keeper-bot/src/tick.ts` reports outcomes through several log calls; `keeper-rs` prints a one-line summary.

### medium

- **[#207](https://github.com/sorocon-labs/sorocron/issues/207) CLI: `jobs update`** (enhancement)
  The registry has `update_job` and the SDK has `updateJob(jobId, update)` in `packages/sdk/src/client.ts`, but `keeper-bot/src/cli.ts` has no command for it.
- **[#208](https://github.com/sorocon-labs/sorocron/issues/208) Rust keeper: RPC failover with `STELLAR_RPC_URLS`** (enhancement)
  `keeper-rs/src/config.rs` reads one `STELLAR_RPC_URL`.
- **[#209](https://github.com/sorocon-labs/sorocron/issues/209) Rust keeper: inclusion fee bidding from fee percentiles** (enhancement)
  `keeper-rs` bids a flat `INCLUSION_FEE` (default 1000 stroops).
  Overlaps: #152.
- **[#210](https://github.com/sorocon-labs/sorocron/issues/210) Rust keeper: webhook alerts** (enhancement)
  `keeper-bot/src/alerts.ts` posts low balance, low stake, RPC down and failing sends to `ALERT_WEBHOOK_URL` in Discord, Slack or generic format.
- **[#211](https://github.com/sorocon-labs/sorocron/issues/211) Rust keeper: channel accounts** (enhancement)
  `CHANNEL_SECRET_KEYS` lets the TypeScript keeper (`keeper-bot/src/channels.ts`) send several batches at once.

### high

- **[#213](https://github.com/sorocon-labs/sorocron/issues/213) Rust keeper: restore archived state and top up stake** (enhancement)
  Two TypeScript keeper features are missing in Rust: restoring a target's archived state when `MAX_RESTORE_FEE_STROOPS` allows it (`keeper-bot/src/tick.ts`) and staking up to `TOPUP_STAKE_TO_XLM` (`keeper-bot/src/topup.ts`).

---

## `module:sdk`: TypeScript SDK and React hooks

Paths: `packages/sdk`, `packages/react`

### trivial

- **[#215](https://github.com/sorocon-labs/sorocron/issues/215) SDK: export the local and mainnet network defaults** (enhancement)
  `packages/sdk/src/networks.ts` exports only `TESTNET`.
- **[#216](https://github.com/sorocon-labs/sorocron/issues/216) SDK: unit tests for `schedule.ts` helpers** (enhancement)
  `describeSchedule`, `runsRemaining`, `depositFor` and `currentFee` in `packages/sdk/src/schedule.ts` are only exercised indirectly through `sdk.test.ts`.
- **[#217](https://github.com/sorocon-labs/sorocron/issues/217) SDK: unit tests for `args.ts`** (enhancement, good first issue)
  `arg`, `parseArg` and `ttlGuardianArgs` in `packages/sdk/src/args.ts` turn CLI strings like `u32:1` into `ScVal`s.
- **[#218](https://github.com/sorocon-labs/sorocron/issues/218) SDK: check `ERRORS` against the contract in a test** (enhancement)
  `packages/sdk/src/errors.ts` lists every registry error by hand.
- **[#219](https://github.com/sorocon-labs/sorocron/issues/219) SDK: `PAGE_SIZE` from the registry's limit** (enhancement)
  `PAGE_SIZE = 50` in `packages/sdk/src/client.ts` copies `MAX_GET_JOBS_LIMIT`.
  Overlaps: #184.
- **[#223](https://github.com/sorocon-labs/sorocron/issues/223) SDK README: document `suggestFee`** (enhancement, good first issue)
  `suggestFee` and `FeeEstimateError` are exported from `packages/sdk/src/fees.ts` and used by the New Job form, but `packages/sdk/README.md` does not mention them.
- **[#224](https://github.com/sorocon-labs/sorocron/issues/224) SDK: typed decoders for TTL Guardian events** (enhancement)
  `packages/sdk/src/registryEvents.ts` decodes registry events only.

### medium

- **[#220](https://github.com/sorocon-labs/sorocron/issues/220) SDK: admin calls for multisig tooling** (enhancement)
  `SoroCron` in `packages/sdk/src/client.ts` wraps every owner and keeper call but none of the admin calls (`set_paused`, `set_target_halted`, `set_min_stake`, `set_protocol_fee`, `propose_upgrade`, ...).
- **[#221](https://github.com/sorocon-labs/sorocron/issues/221) React: mutation hooks** (enhancement)
  `packages/react/src/hooks.ts` only reads (`useJob`, `useJobs`, `useKeeperStatus`, ...).
- **[#222](https://github.com/sorocon-labs/sorocron/issues/222) SDK: read a job's run history** (enhancement)
  `recentExecutions` in `packages/sdk/src/client.ts` reads `JobExecuted` events for all jobs; the Keeper page calls it with `limit: 10_000` and filters.
  Overlaps: #227.

---

## `module:app`: web dashboard

Paths: `app`

### trivial

- **[#228](https://github.com/sorocon-labs/sorocron/issues/228) New Job form: keeper allowlist field** (enhancement)
  `JobParams` has `keepers` (an allowlist of up to `MAX_JOB_KEEPERS` = 10) but `app/src/pages/NewJob.tsx` has no field for it, so the dashboard can never create a job restricted to certain keepers.
- **[#229](https://github.com/sorocon-labs/sorocron/issues/229) New Job form: check the job to follow exists** (enhancement)
  The "Run after another job" field in `NewJob.tsx` only checks the value is digits.
- **[#230](https://github.com/sorocon-labs/sorocron/issues/230) Tests for the Jobs page filters and search** (enhancement, good first issue)
  `app/src/pages/Jobs.tsx` filters by status and searches by text in `useFiltered`, but there is no `Jobs.test.tsx`.
- **[#231](https://github.com/sorocon-labs/sorocron/issues/231) Tests for the Overview and Registry pages** (enhancement)
  `Overview.tsx` and `Registry.tsx` have no tests.
- **[#232](https://github.com/sorocon-labs/sorocron/issues/232) Job page: warn when the admin has halted the job's target** (enhancement, good first issue)
  The registry's `set_target_halted` stops every job calling a target, and the SDK has `isTargetHalted`, but nothing in `app/src` calls it.
- **[#233](https://github.com/sorocon-labs/sorocron/issues/233) Job page: show the assigned keeper for the next run** (enhancement)
  When assigned windows are on, only `assigned_keeper(job_id)` may run a job for `grace_period` seconds.
- **[#234](https://github.com/sorocon-labs/sorocron/issues/234) Dashboard: pause polling while the tab is hidden** (enhancement)
  `app/src/state/registry.tsx` refreshes every `REFRESH_MS` with `setInterval` even in a background tab, spending RPC calls nobody sees.

### medium

- **[#225](https://github.com/sorocon-labs/sorocron/issues/225) Dashboard: choose the network** (enhancement)
  `app/src/state/registry.tsx` has `export const NETWORK = TESTNET`.
  Overlaps: #215.
- **[#226](https://github.com/sorocon-labs/sorocron/issues/226) Dashboard: edit a job** (enhancement)
  Nothing in `app/src` calls `updateJob`.
  Overlaps: #207.
- **[#227](https://github.com/sorocon-labs/sorocron/issues/227) Dashboard: a job's run history** (enhancement)
  `app/src/pages/JobDetail.tsx` shows a job's state but none of its `JobExecuted` receipts (keeper, fee, lateness, outcome).
  Overlaps: #222.
- **[#235](https://github.com/sorocon-labs/sorocron/issues/235) Dashboard: export my jobs as CSV** (enhancement)
  Owners with many jobs (the dashboard lists them under My jobs) have no way to take their jobs into a spreadsheet for accounting.

### high

- **[#236](https://github.com/sorocon-labs/sorocron/issues/236) Dashboard: create several jobs in one transaction** (enhancement)
  The registry's `create_jobs` registers up to 20 jobs with one transfer, and the SDK has `createJobs`, but `NewJob.tsx` creates one job at a time.

---

## `module:deploy`: running keepers in production

Paths: `deploy`, `deployments`, `keeper-bot/Dockerfile`

### trivial

- **[#237](https://github.com/sorocon-labs/sorocron/issues/237) Helm chart: pass every keeper setting** (bug)
  `deploy/helm/sorocron-keeper/values.yaml` covers poll interval, batch size, fee percentile, max inclusion fee, min balance, min profit and alerts, but not `STELLAR_RPC_URLS`, `MAX_COST_PER_JOB_STROOPS`, `MAX_RESTORE_FEE_STROOPS`, `TOPUP_STAKE_TO_XLM` or `RESYNC_EVERY_TICKS`, all documented in `keeper-bot/.env.example`.
- **[#238](https://github.com/sorocon-labs/sorocron/issues/238) Kubernetes manifest: same settings as the Helm chart** (enhancement, good first issue)
  `deploy/kubernetes/keeper.yaml` and the Helm chart set different variables.
- **[#239](https://github.com/sorocon-labs/sorocron/issues/239) Docker image for the Rust keeper** (enhancement)
  `keeper-bot/Dockerfile` builds the TypeScript keeper; `keeper-rs` has no Dockerfile, so the deployment guide's Docker, Kubernetes and Helm options only work for TypeScript.
- **[#240](https://github.com/sorocon-labs/sorocron/issues/240) systemd unit for the keeper itself** (enhancement, good first issue)
  `deploy/systemd/` has only `sorocron-job-monitor.service`.
- **[#241](https://github.com/sorocon-labs/sorocron/issues/241) Helm chart: values schema** (enhancement)
  `deploy/helm/sorocron-keeper` has no `values.schema.json`, so a typo like `keeper.batchsize` or a string `batchSize` is accepted and silently ignored.
- **[#244](https://github.com/sorocon-labs/sorocron/issues/244) Grafana dashboard: variables for keeper and network** (enhancement)
  `deploy/grafana/sorocron-keeper.json` has no template variables, so operators running several keepers see their series mixed.
- **[#245](https://github.com/sorocon-labs/sorocron/issues/245) Release workflow: publish the Rust keeper image too** (enhancement)
  The `image` job in `.github/workflows/release.yml` pushes only `ghcr.io/<owner>/sorocron-keeper` from `keeper-bot/Dockerfile`.
  Overlaps: #239.

### medium

- **[#242](https://github.com/sorocon-labs/sorocron/issues/242) Alert rules: tests with `promtool test rules`** (enhancement)
  CI runs `promtool check rules` on `deploy/prometheus/alerts.yml`, which only checks syntax.
- **[#243](https://github.com/sorocon-labs/sorocron/issues/243) Docker Compose: local network, deploy and keeper in one command** (enhancement)
  `keeper-bot/docker-compose.yml` runs a keeper against an existing network.

### high

- **[#246](https://github.com/sorocon-labs/sorocron/issues/246) Helm chart: lint, template and install test in CI** (enhancement)
  CI renders `deploy/helm/sorocron-keeper` with `helm template` only to check the environment it gives the keeper (the `Helm chart passes keeper settings` job, from #237).

---

## `module:devx`: CI, scripts, docs site

Paths: `.github`, `scripts`, `book`, `docs`, `justfile`

### trivial

- **[#247](https://github.com/sorocon-labs/sorocron/issues/247) Dev container** (enhancement)
  Setting up needs Rust with `wasm32v1-none`, a matching Stellar CLI and Node, and the CLI version must track CI (`stellar/stellar-cli@...` in `ci.yml`).
- **[#248](https://github.com/sorocon-labs/sorocron/issues/248) justfile: TypeScript, docs and snapshot recipes** (enhancement, good first issue)
  `justfile` has contract, deploy, demo, keeper, app and costs recipes, but no recipe for `npm test`, `npm run typecheck`, the docs site or `scripts/contract-snapshots.sh`, which CONTRIBUTING asks for before every PR.
- **[#249](https://github.com/sorocon-labs/sorocron/issues/249) CI: check the error code table in the docs** (enhancement)
  `docs/architecture.md#error-codes` lists every registry error by hand.
- **[#250](https://github.com/sorocon-labs/sorocron/issues/250) CI: link checker for Markdown** (enhancement)
  The docs and READMEs link to each other and to files in the repo.
- **[#251](https://github.com/sorocon-labs/sorocron/issues/251) CI: spell check with `typos`** (enhancement, good first issue)
  Docs, comments and error messages have no spell check.
- **[#252](https://github.com/sorocon-labs/sorocron/issues/252) Document the minimum supported Rust version** (enhancement)
  `Cargo.toml` has no `rust-version`, and CI uses `stable` only, so contributors on older toolchains get confusing errors.
- **[#253](https://github.com/sorocon-labs/sorocron/issues/253) CI: `cargo deny` for licenses and sources** (enhancement)
  `security.yml` runs `cargo audit` for advisories, but nothing checks dependency licenses against MIT compatibility or that crates come from crates.io only.

### medium

- **[#254](https://github.com/sorocon-labs/sorocron/issues/254) Release notes from the CHANGELOG** (enhancement)
  `.github/workflows/release.yml` creates releases, and `CHANGELOG.md` is kept by hand under `[Unreleased]`.
- **[#255](https://github.com/sorocon-labs/sorocron/issues/255) CI: coverage threshold for the registry** (enhancement)
  The coverage job reports a percentage and a badge but never fails, so coverage can fall without anyone noticing.
- **[#256](https://github.com/sorocon-labs/sorocron/issues/256) TypeScript coverage report** (enhancement)
  Contract coverage is reported in CI; the SDK, React hooks, keeper and app have no coverage at all.

### high

- **[#257](https://github.com/sorocon-labs/sorocron/issues/257) Docs site: generated API reference for the SDK** (enhancement)
  `book/` covers guides and READMEs, but there is no reference for `@sorocron/sdk` and `@sorocron/react` types and functions.

---

## Earlier open issues

Filed before this index and still open. They follow the same labels.

- [#117](https://github.com/sorocon-labs/sorocron/issues/117) Mutation testing for the registry with cargo-mutants (`medium`, `module:devx`)
- [#121](https://github.com/sorocon-labs/sorocron/issues/121) Mainnet deployment runbook and deploy path (`medium`, `module:devx`)
- [#123](https://github.com/sorocon-labs/sorocron/issues/123) Tutorial: recurring subscription payments with SEP-41 allowances (`trivial`, `module:devx`)
- [#129](https://github.com/sorocon-labs/sorocron/issues/129) Monthly calendar schedules (`medium`, `module:contracts`)
- [#130](https://github.com/sorocon-labs/sorocron/issues/130) Auto-fund jobs from the owner's SEP-41 allowance (`high`, `module:contracts`)
- [#137](https://github.com/sorocon-labs/sorocron/issues/137) Rust keeper: follow registry events instead of checking every job (`medium`, `module:keeper`)
- [#139](https://github.com/sorocon-labs/sorocron/issues/139) Python client for SoroCron (`high`, `module:sdk`)
- [#151](https://github.com/sorocon-labs/sorocron/issues/151) Registry TTL rent lands on whichever run comes first each day (`medium`, `module:contracts`, `module:keeper`)
- [#152](https://github.com/sorocon-labs/sorocron/issues/152) Rust keeper: export the upgrade and max-fee gauges the dashboard uses (`trivial`, `module:keeper`)
- [#153](https://github.com/sorocon-labs/sorocron/issues/153) Dashboard: tell owners when a job's fee no longer covers a keeper's cost (`medium`, `module:sdk`)
