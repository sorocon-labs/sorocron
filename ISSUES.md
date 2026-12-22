# Issues

A hundred and sixty-four scoped issues across the seven SoroCron modules, tagged **trivial**, **medium** or **high** by implementation effort, not by importance.

Every issue names the files and functions involved, says what to change, and lists acceptance criteria a reviewer can check, including tests. They come from reading the code: where an issue says a value is hardcoded or a feature is missing in one keeper, that is a real line in this repository.

**All of them are filed on GitHub and the numbers match.** #182 here is [issue #182 on GitHub](https://github.com/sorocon-labs/sorocron/issues/182). This file is the readable index; discussion and assignment happen on GitHub. Labels there mirror this file: `module:*`, `trivial` / `medium` / `high`, `bug` / `enhancement`, and `Stellar Wave`.

| Module | Issues | trivial | medium | high |
|---|---|---|---|---|
| `module:contracts`: registry, executor, TTL Guardian | 20 | 12 | 7 | 1 |
| `module:examples`: example contracts and tutorials | 21 | 14 | 6 | 1 |
| `module:keeper`: TypeScript keeper, CLI and Rust keeper | 31 | 21 | 9 | 1 |
| `module:sdk`: TypeScript SDK and React hooks | 24 | 19 | 5 | 0 |
| `module:app`: web dashboard | 27 | 15 | 9 | 3 |
| `module:deploy`: running keepers in production | 20 | 13 | 6 | 1 |
| `module:devx`: CI, scripts, docs site | 21 | 15 | 5 | 1 |
| **Total** | **164** | **109** | **47** | **8** |

## Where to start

These touch one or two files and have an obvious finished state (`good first issue`): [#186](https://github.com/sorocon-labs/sorocron/issues/186), [#187](https://github.com/sorocon-labs/sorocron/issues/187), [#194](https://github.com/sorocon-labs/sorocron/issues/194), [#201](https://github.com/sorocon-labs/sorocron/issues/201), [#203](https://github.com/sorocon-labs/sorocron/issues/203), [#205](https://github.com/sorocon-labs/sorocron/issues/205), [#217](https://github.com/sorocon-labs/sorocron/issues/217), [#223](https://github.com/sorocon-labs/sorocron/issues/223), [#230](https://github.com/sorocon-labs/sorocron/issues/230), [#232](https://github.com/sorocon-labs/sorocron/issues/232), [#238](https://github.com/sorocon-labs/sorocron/issues/238), [#240](https://github.com/sorocon-labs/sorocron/issues/240), [#248](https://github.com/sorocon-labs/sorocron/issues/248), [#251](https://github.com/sorocon-labs/sorocron/issues/251), [#303](https://github.com/sorocon-labs/sorocron/issues/303), [#304](https://github.com/sorocon-labs/sorocron/issues/304), [#309](https://github.com/sorocon-labs/sorocron/issues/309), [#312](https://github.com/sorocon-labs/sorocron/issues/312), [#317](https://github.com/sorocon-labs/sorocron/issues/317), [#318](https://github.com/sorocon-labs/sorocron/issues/318), [#319](https://github.com/sorocon-labs/sorocron/issues/319), [#320](https://github.com/sorocon-labs/sorocron/issues/320), [#325](https://github.com/sorocon-labs/sorocron/issues/325), [#326](https://github.com/sorocon-labs/sorocron/issues/326), [#332](https://github.com/sorocon-labs/sorocron/issues/332), [#333](https://github.com/sorocon-labs/sorocron/issues/333), [#340](https://github.com/sorocon-labs/sorocron/issues/340), [#346](https://github.com/sorocon-labs/sorocron/issues/346), [#347](https://github.com/sorocon-labs/sorocron/issues/347), [#348](https://github.com/sorocon-labs/sorocron/issues/348), [#381](https://github.com/sorocon-labs/sorocron/issues/381), [#383](https://github.com/sorocon-labs/sorocron/issues/383), [#388](https://github.com/sorocon-labs/sorocron/issues/388), [#399](https://github.com/sorocon-labs/sorocron/issues/399), [#401](https://github.com/sorocon-labs/sorocron/issues/401), [#403](https://github.com/sorocon-labs/sorocron/issues/403), [#405](https://github.com/sorocon-labs/sorocron/issues/405), [#411](https://github.com/sorocon-labs/sorocron/issues/411), [#416](https://github.com/sorocon-labs/sorocron/issues/416), [#418](https://github.com/sorocon-labs/sorocron/issues/418), [#424](https://github.com/sorocon-labs/sorocron/issues/424), [#426](https://github.com/sorocon-labs/sorocron/issues/426).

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
- **[#303](https://github.com/sorocon-labs/sorocron/issues/303) TTL Guardian: refuse an empty `extend_many`** (enhancement, good first issue)
  `extend_many` in `contracts/ttl-guardian/src/lib.rs` accepts an empty `contracts` list, so a misconfigured job pays a keeper every run for a call that extends nothing.
  Overlaps: #183.
- **[#304](https://github.com/sorocon-labs/sorocron/issues/304) Registry: test `withdraw_stakes` with an empty list, too many keepers and repeats** (enhancement, good first issue)
  `withdraw_stakes` refuses an empty list or more than `MAX_BATCH` keepers and pays 0 for repeats, but no test covers any of these.
- **[#305](https://github.com/sorocon-labs/sorocron/issues/305) Registry: test resolvers that return the wrong type or panic** (enhancement)
  Only a resolver without `should_run` is tested; one that returns a non-bool, panics or takes other arguments is not.
- **[#381](https://github.com/sorocon-labs/sorocron/issues/381) Registry: say what `max_active_keepers: 0` in `limits()` means** (documentation, enhancement, good first issue)
  `limits()` always returns `max_active_keepers: 0` and nothing documents that 0 means no cap.
- **[#398](https://github.com/sorocon-labs/sorocron/issues/398) Registry: cap `set_max_args`** (enhancement)
  `set_max_args` stores any `u32`, unlike the other capped admin settings.
- **[#399](https://github.com/sorocon-labs/sorocron/issues/399) TTL Guardian: test `extend_many` with exactly `MAX_EXTEND_MANY` contracts** (enhancement, good first issue)
  Tests cover 3 contracts and 21, never exactly the cap of 20.

### medium

- **[#188](https://github.com/sorocon-labs/sorocron/issues/188) Registry: page through an owner's jobs** (enhancement)
  `jobs_by_owner(owner)` returns the whole `Vec<u64>` from one storage entry.
- **[#189](https://github.com/sorocon-labs/sorocron/issues/189) Registry: a `due_jobs(start, limit)` view for keepers** (enhancement)
  Keepers learn which jobs are due one `is_due(job_id)` simulation at a time.
  Overlaps: #137, #208.
- **[#190](https://github.com/sorocon-labs/sorocron/issues/190) Bench: fail CI when a registry call gets more expensive** (enhancement)
  `contracts/bench/src/main.rs` measures CPU, memory and read/write bytes per call and `docs/costs.md` quotes the numbers, but nothing compares them over time.
  Overlaps: #255.
- **[#306](https://github.com/sorocon-labs/sorocron/issues/306) TTL Guardian: keep its own instance and code from being archived** (enhancement)
  `extend_one` extends the target contract but never the guardian itself, so the job that protects everything else stops once the guardian is archived.
- **[#307](https://github.com/sorocon-labs/sorocron/issues/307) testkit: builders for calendar, resolver and follow-on jobs** (enhancement)
  `Harness::params` only builds `Schedule::Interval` jobs, so tests that need a daily, weekly, resolver-gated or `after` job set the fields by hand.
- **[#308](https://github.com/sorocon-labs/sorocron/issues/308) Bench: measure `update_job`, `create_jobs`, `withdraw_job_balance`, a resolver run and a full batch** (enhancement)
  `contracts/bench` measures stake, create, fund, is_due, execute, a 5-job batch and cancel, but not the next most common calls or the 20-job limits.
  Overlaps: #190.
- **[#400](https://github.com/sorocon-labs/sorocron/issues/400) Bench: measure staking and the paged views** (enhancement)
  The bench skips `begin_unbonding`, `withdraw_stake(s)` and the paged views clients call on every load.
  Overlaps: #308.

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
- **[#309](https://github.com/sorocon-labs/sorocron/issues/309) liquidation-position: README and a line in the examples index** (enhancement, good first issue)
  Every example has a README and an entry in `contracts/examples/README.md` except `liquidation-position`.
- **[#310](https://github.com/sorocon-labs/sorocron/issues/310) payroll: publish an event for each pay run** (enhancement)
  `pay()` moves tokens to every recipient but publishes no event, so nobody can see when payroll ran or how much went out without decoding token transfers.
- **[#311](https://github.com/sorocon-labs/sorocron/issues/311) liquidation-position: publish events when a position opens and is liquidated** (enhancement)
  `open()` and `liquidate()` publish nothing, so there is no on-chain record of the prices and health factor that triggered a liquidation.
- **[#312](https://github.com/sorocon-labs/sorocron/issues/312) oracle-trigger: test it through a real job** (enhancement, good first issue)
  oracle-trigger's tests call the contract directly; none schedules a job with it as the resolver, as #195 did for counter.
- **[#313](https://github.com/sorocon-labs/sorocron/issues/313) flag-resolver: test it through a real job** (enhancement)
  flag-resolver's tests call `should_run` directly; none checks the registry runs a job only while the flag is set.
  Overlaps: #193.
- **[#401](https://github.com/sorocon-labs/sorocron/issues/401) rebalance-resolver: reject a zero ratio or threshold** (bug, good first issue)
  A zero ratio never runs the job and a zero threshold runs it every interval.
- **[#402](https://github.com/sorocon-labs/sorocron/issues/402) rebalance-resolver: warn that spot reserves can be pushed within a ledger** (documentation, enhancement)
  The resolver decides from current reserves, which a single large swap can move.

### medium

- **[#197](https://github.com/sorocon-labs/sorocron/issues/197) Example: auto-compounding vault** (enhancement)
  `CONTRIBUTING.md` names auto-compounding as a reference workload, and the New Job form's dependency hint says "harvest, then compound", but no example shows it.
- **[#198](https://github.com/sorocon-labs/sorocron/issues/198) Example: batch payroll** (enhancement)
  `CONTRIBUTING.md` also names batch payments, and none of the 14 examples pays several recipients in one run.
- **[#199](https://github.com/sorocon-labs/sorocron/issues/199) Soroswap replays for the subscription example** (enhancement)
  `integration-tests/soroswap` replays only `dca` and `limit-order` against real router WASM.
- **[#314](https://github.com/sorocon-labs/sorocron/issues/314) payroll: test a full 20-recipient payroll through the registry** (enhancement)
  Tests check that 21 recipients are refused, but none runs `pay` with the maximum 20 to show the transfers fit in one keeper transaction.
- **[#315](https://github.com/sorocon-labs/sorocron/issues/315) vesting: the README schedules a resolver that never says yes** (bug)
  The vesting README makes the contract its job's resolver, but it only has `should_run_for(beneficiary)`, not `should_run(job_id)`, so the job is never due.
  Overlaps: #194.
- **[#316](https://github.com/sorocon-labs/sorocron/issues/316) Tutorial: chain two jobs with `after`** (enhancement)
  No tutorial covers the registry's `after` link; auto-compound's harvest and compound jobs are the natural walk-through.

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
- **[#317](https://github.com/sorocon-labs/sorocron/issues/317) Rust keeper: exit non-zero when a `--once` pass fails** (bug, good first issue)
  With `--once`, a failed tick is logged and the process still exits 0, so cron and CI can't tell a failed pass from a good one.
  Overlaps: #318.
- **[#318](https://github.com/sorocon-labs/sorocron/issues/318) TypeScript keeper: exit non-zero when a `--once` pass fails** (bug, good first issue)
  `npm run keeper -- --once` exits 0 even when the tick threw, though the file header recommends it for CI and cron.
  Overlaps: #317.
- **[#319](https://github.com/sorocon-labs/sorocron/issues/319) Rust keeper: refuse unknown flags and add `--help`** (enhancement, good first issue)
  `keeper-rs` only looks for `--dry-run` and `--once`, so a typo like `--dryrun` silently starts a keeper that sends real transactions.
- **[#320](https://github.com/sorocon-labs/sorocron/issues/320) Rust keeper: refuse an unparsable `POLL_INTERVAL_MS`** (bug, good first issue)
  `keeper-rs` falls back to 10 seconds when `POLL_INTERVAL_MS` doesn't parse, while the TypeScript keeper stops with an error.
- **[#321](https://github.com/sorocon-labs/sorocron/issues/321) TypeScript keeper: a readable error for a bad `MIN_PROFIT_STROOPS`** (bug)
  `MIN_PROFIT_STROOPS` goes straight into `BigInt(...)`, so `0.5` or `1e6` crashes the keeper with "Cannot convert 0.5 to a BigInt" and no variable name.
- **[#322](https://github.com/sorocon-labs/sorocron/issues/322) CLI: `keeper settle` with more than 20 addresses** (bug)
  `keeper settle <addresses...>` sends every address in one `withdraw_stakes` call, which the registry refuses above `MAX_BATCH` (20).
- **[#385](https://github.com/sorocon-labs/sorocron/issues/385) Keepers: refuse an unknown `FEE_PERCENTILE` or `ALERT_FORMAT` and an out-of-range `BATCH_SIZE`** (bug)
  Both keepers silently fall back to `p70` and `generic`, and clamp `BATCH_SIZE` to 1 to 20.
- **[#403](https://github.com/sorocon-labs/sorocron/issues/403) CLI: `jobs accept <id>` to take over a job handed to you** (enhancement, good first issue)
  `jobs transfer` proposes an owner, but the CLI can't accept an offer.
- **[#404](https://github.com/sorocon-labs/sorocron/issues/404) CLI: ask before `jobs cancel` unless `--yes`** (enhancement)
  `jobs cancel` deletes the job and refunds it immediately, with no confirmation.
- **[#405](https://github.com/sorocon-labs/sorocron/issues/405) CLI: show the executor, tokens and limits in `jobs registry`** (enhancement, good first issue)
  `jobs registry` omits the executor, fee and stake tokens and `limits()`.
- **[#406](https://github.com/sorocon-labs/sorocron/issues/406) CLI: `jobs history <id>`** (enhancement)
  The CLI can follow new runs with `jobs watch` but can't list past ones.
- **[#407](https://github.com/sorocon-labs/sorocron/issues/407) CLI: `keeper list` shows the rotation** (enhancement)
  Nothing lists the keepers in the assigned-window rotation with their stake and stats.
  Overlaps: #384.
- **[#408](https://github.com/sorocon-labs/sorocron/issues/408) CLI: label job amounts with the registry's fee token, not XLM** (bug)
  Job balances and fees are printed with the `xlm` helper whatever the fee token is.
- **[#409](https://github.com/sorocon-labs/sorocron/issues/409) TypeScript keeper: a fixed `INCLUSION_FEE` like the Rust keeper** (enhancement)
  `INCLUSION_FEE` is Rust only; the TypeScript keeper always bids a percentile.
- **[#411](https://github.com/sorocon-labs/sorocron/issues/411) CLI test sets `SOROCRON_REGISTRY_ID`, which nothing reads** (bug, good first issue)
  `cli.test.ts` sets a variable the keeper never reads; the registry comes from `SOROCRON_CONTRACT_ID`.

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
- **[#323](https://github.com/sorocon-labs/sorocron/issues/323) Keepers: export stake and unbonding state as metrics** (enhancement)
  Neither keeper exports its stake or unbonding state, so operators can't alert when the keeper falls below `min_stake` and stops being eligible.
  Overlaps: #342.
- **[#324](https://github.com/sorocon-labs/sorocron/issues/324) CLI: `jobs create --dry-run`** (enhancement)
  `jobs create` always signs and sends; there is no way to see the job, the deposit and the simulated cost before the deposit is locked.
- **[#382](https://github.com/sorocon-labs/sorocron/issues/382) Rust keeper: find due jobs with `due_jobs` pages instead of one `is_due` per job** (enhancement)
  `tick` in `keeper-rs/src/main.rs` simulates `is_due` once per job, every tick.
  Overlaps: #137.
- **[#410](https://github.com/sorocon-labs/sorocron/issues/410) Rust keeper: warn when a registry upgrade is announced** (enhancement)
  The TypeScript keeper alerts on `pending_upgrade`; the Rust keeper doesn't.
  Overlaps: #152.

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
- **[#325](https://github.com/sorocon-labs/sorocron/issues/325) SDK: `pendingAdmin()`** (enhancement, good first issue)
  The registry has a `pending_admin` view, but `SoroCron` has no method for it.
  Overlaps: #220.
- **[#326](https://github.com/sorocon-labs/sorocron/issues/326) SDK: `parseAmount` refuses `.5`** (bug, good first issue)
  `parseAmount(".5")` throws "Not an amount", and the dashboard uses it for its fee and amount fields.
- **[#327](https://github.com/sorocon-labs/sorocron/issues/327) SDK: check batch sizes before simulating `createJobs` and `withdrawStakes`** (enhancement)
  `createJobs` and `withdrawStakes` send whatever they are given, so an empty list, more than 20 items or mismatched deposits only fail in simulation.
  Overlaps: #184.
- **[#328](https://github.com/sorocon-labs/sorocron/issues/328) SDK: `jobsOf(owner)` returns the owner's jobs** (enhancement)
  `jobsByOwner` returns ids only, so the CLI and dashboard either fetch every job and filter, or loop over `getJob` themselves.
  Overlaps: #188.
- **[#329](https://github.com/sorocon-labs/sorocron/issues/329) SDK: `ttlGuardianArgs` for `extend_many`** (enhancement)
  `ttlGuardianArgs` builds arguments for `extend` on one contract; there is no helper for `extend_many`, which covers up to 20 contracts in one job.
- **[#383](https://github.com/sorocon-labs/sorocron/issues/383) SDK: `dueJobs(start, limit)` and `allDueJobs()`** (enhancement, good first issue)
  The registry's `due_jobs` view has no SDK wrapper.
- **[#384](https://github.com/sorocon-labs/sorocron/issues/384) SDK: page `activeKeepers()` with `active_keepers_page`** (enhancement)
  `activeKeepers()` reads the whole rotation in one `active_keepers` call.
- **[#412](https://github.com/sorocon-labs/sorocron/issues/412) React: `useUpdateJob` and `useWithdrawJobBalance`** (enhancement)
  `@sorocron/react` has no hooks for two job calls the SDK has.
- **[#413](https://github.com/sorocon-labs/sorocron/issues/413) React: keeper hooks `useStake`, `useBeginUnbonding` and `useWithdrawStake`** (enhancement)
  Keeper state can be read with a hook but not changed.
- **[#414](https://github.com/sorocon-labs/sorocron/issues/414) React: handover hooks `useProposeJobOwner` and `useAcceptJobOwner`** (enhancement)
  Two-step job handover is in the SDK but has no hooks.
- **[#415](https://github.com/sorocon-labs/sorocron/issues/415) React: `useCurrentFee` and `useAssignedKeeper`** (enhancement)
  `currentFee` and `assignedKeeper` have no hooks; the dashboard polls on its own.
- **[#416](https://github.com/sorocon-labs/sorocron/issues/416) React: `useLimits()`** (enhancement, good first issue)
  React apps have no hook for `limits()`, so they copy constants.
  Overlaps: #386.

### medium

- **[#220](https://github.com/sorocon-labs/sorocron/issues/220) SDK: admin calls for multisig tooling** (enhancement)
  `SoroCron` in `packages/sdk/src/client.ts` wraps every owner and keeper call but none of the admin calls (`set_paused`, `set_target_halted`, `set_min_stake`, `set_protocol_fee`, `propose_upgrade`, ...).
- **[#221](https://github.com/sorocon-labs/sorocron/issues/221) React: mutation hooks** (enhancement)
  `packages/react/src/hooks.ts` only reads (`useJob`, `useJobs`, `useKeeperStatus`, ...).
- **[#222](https://github.com/sorocon-labs/sorocron/issues/222) SDK: read a job's run history** (enhancement)
  `recentExecutions` in `packages/sdk/src/client.ts` reads `JobExecuted` events for all jobs; the Keeper page calls it with `limit: 10_000` and filters.
  Overlaps: #227.
- **[#330](https://github.com/sorocon-labs/sorocron/issues/330) SDK: `recentExecutions` drops recent runs on a busy registry** (bug)
  `recentExecutions` reads one page of every registry event and filters to `job_executed` on the client, so the limit is spent on other events and later pages are never read.
- **[#331](https://github.com/sorocon-labs/sorocron/issues/331) React: `useLeaderboard` hook** (enhancement)
  The Keeper page builds the leaderboard in its own `useEffect`; `@sorocron/react` has no hook for executions or the leaderboard.
  Overlaps: #330.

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
- **[#332](https://github.com/sorocon-labs/sorocron/issues/332) Registry page: show the treasury, fee token and stake token** (enhancement, good first issue)
  The Registry page lists the admin, executor and limits but not `treasury`, `fee_token` or `stake_token`.
  Overlaps: #231.
- **[#333](https://github.com/sorocon-labs/sorocron/issues/333) Dashboard: a tab title for each page** (enhancement, good first issue)
  Every page keeps the tab title "SoroCron" from `index.html`, so several open tabs and history entries look the same.
- **[#334](https://github.com/sorocon-labs/sorocron/issues/334) Dashboard: an error boundary** (enhancement)
  There is no error boundary in `app/src`, so a render error on one page blanks the whole dashboard.
- **[#386](https://github.com/sorocon-labs/sorocron/issues/386) Dashboard: read the batch and keeper caps from `limits()`** (enhancement)
  `JobBatch.tsx` and `jobForm.tsx` hardcode `MAX_JOBS_PER_BATCH = 20` and `MAX_JOB_KEEPERS = 10`.
- **[#418](https://github.com/sorocon-labs/sorocron/issues/418) Run history: link each run to its transaction** (enhancement, good first issue)
  `RunHistory.tsx` has each run's `txHash` but doesn't show it.
- **[#419](https://github.com/sorocon-labs/sorocron/issues/419) Job page: show what a late run pays now** (enhancement)
  The Job page never calls `current_fee`, so owners can't see the late-run ramp.
- **[#420](https://github.com/sorocon-labs/sorocron/issues/420) Tests for the Job page** (enhancement)
  `JobDetail.tsx` has no test file.
- **[#421](https://github.com/sorocon-labs/sorocron/issues/421) Tests for the wallet state** (enhancement)
  `state/wallet.tsx` handles every signature in the dashboard and has no tests.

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
- **[#335](https://github.com/sorocon-labs/sorocron/issues/335) Dashboard: stop loading every job on every poll** (enhancement)
  Each refresh in `app/src/state/registry.tsx` calls `allJobs()`, every page of every job, even when the user is only looking at their own jobs or the Keeper page.
  Overlaps: #234, #328.
- **[#336](https://github.com/sorocon-labs/sorocron/issues/336) Jobs page: page through long job lists** (enhancement)
  `JobTable` renders every job in one table, so on a registry with thousands of jobs the Jobs page builds and refreshes thousands of rows at once.
  Overlaps: #230.
- **[#337](https://github.com/sorocon-labs/sorocron/issues/337) Tests for the Keeper page** (enhancement)
  `app/src/pages/Keeper.tsx` has no tests, so its status badge, buttons and stake, unbond and withdraw dialogs are unchecked.
  Overlaps: #230, #231.
- **[#338](https://github.com/sorocon-labs/sorocron/issues/338) Keeper page: settle finished unbondings for other keepers** (enhancement)
  Anyone can pay out keepers whose unbonding has finished, and the CLI has `keeper settle`, but the dashboard only withdraws the connected account's own stake.
- **[#417](https://github.com/sorocon-labs/sorocron/issues/417) Dashboard: show amounts in the registry's fee token, not always XLM** (bug)
  Over 40 places label job amounts "XLM" and assume 7 decimals.

### high

- **[#236](https://github.com/sorocon-labs/sorocron/issues/236) Dashboard: create several jobs in one transaction** (enhancement)
  The registry's `create_jobs` registers up to 20 jobs with one transfer, and the SDK has `createJobs`, but `NewJob.tsx` creates one job at a time.
- **[#339](https://github.com/sorocon-labs/sorocron/issues/339) Dashboard: wallets other than Freighter** (enhancement)
  The dashboard only talks to Freighter (`@stellar/freighter-api`), so xBull, Albedo, Lobstr and other wallet users can't create or manage jobs.
  Overlaps: #225.
- **[#422](https://github.com/sorocon-labs/sorocron/issues/422) Registry page: build unsigned admin transactions for multisig signers** (enhancement)
  The SDK's `prepare*` admin calls have no UI; admins have to write scripts.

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
- **[#340](https://github.com/sorocon-labs/sorocron/issues/340) Helm chart: pod annotations, labels and extra environment** (enhancement, good first issue)
  `values.yaml` has no `podAnnotations`, `podLabels` or `extraEnv`, so operators can't add Vault, service-mesh or one-off settings without forking the chart.
  Overlaps: #241, #246.
- **[#341](https://github.com/sorocon-labs/sorocron/issues/341) Alert rules: due jobs that nobody executes** (enhancement)
  No alert fires when a keeper keeps finding due jobs but executes none of them, which is how jobs quietly stall.
  Overlaps: #242.
- **[#342](https://github.com/sorocon-labs/sorocron/issues/342) Alert rules: keeper stake below the minimum or unbonding** (enhancement)
  Once keepers export their stake, alert when it falls below `min_stake` or the keeper starts unbonding, since either stops it earning.
  Overlaps: #323.
- **[#388](https://github.com/sorocon-labs/sorocron/issues/388) Docker Compose: run the Rust keeper locally** (enhancement, good first issue)
  `deploy/compose/local.yml` builds only `keeper-bot/Dockerfile`.
- **[#423](https://github.com/sorocon-labs/sorocron/issues/423) systemd: give the Node units the Rust unit's hardening** (enhancement)
  The two Node units lack seven hardening directives the Rust unit sets.
- **[#424](https://github.com/sorocon-labs/sorocron/issues/424) Helm chart: an optional ServiceMonitor** (enhancement, good first issue)
  Clusters with the Prometheus Operator can't scrape the keeper without one.

### medium

- **[#242](https://github.com/sorocon-labs/sorocron/issues/242) Alert rules: tests with `promtool test rules`** (enhancement)
  CI runs `promtool check rules` on `deploy/prometheus/alerts.yml`, which only checks syntax.
- **[#243](https://github.com/sorocon-labs/sorocron/issues/243) Docker Compose: local network, deploy and keeper in one command** (enhancement)
  `keeper-bot/docker-compose.yml` runs a keeper against an existing network.
- **[#343](https://github.com/sorocon-labs/sorocron/issues/343) Helm chart and Kubernetes manifest: a NetworkPolicy** (enhancement)
  The keeper holds a signing key and only needs DNS and HTTPS out, plus metrics scrapes in, but nothing restricts its traffic.
  Overlaps: #238.
- **[#344](https://github.com/sorocon-labs/sorocron/issues/344) Helm chart: an optional PrometheusRule with the keeper alerts** (enhancement)
  The chart creates a ServiceMonitor but not the alert rules, so Prometheus Operator users copy `deploy/prometheus/alerts.yml` by hand and it drifts.
  Overlaps: #242.
- **[#345](https://github.com/sorocon-labs/sorocron/issues/345) Helm chart: ship the Grafana dashboard for the sidecar** (enhancement)
  `deploy/grafana/sorocron-keeper.json` has to be imported by hand; the chart could render it as a ConfigMap that Grafana's dashboard sidecar loads.
  Overlaps: #344, #244.
- **[#387](https://github.com/sorocon-labs/sorocron/issues/387) Helm chart: run the Rust keeper** (enhancement)
  The chart can only run the TypeScript keeper image.
  Overlaps: #245.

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
- **[#346](https://github.com/sorocon-labs/sorocron/issues/346) Dependabot: the Rust keeper and Soroswap test lockfiles** (enhancement, good first issue)
  Dependabot's cargo entry only scans `/`, but `keeper-rs` and `integration-tests/soroswap` have their own `Cargo.lock`, so their dependencies never get update PRs.
- **[#347](https://github.com/sorocon-labs/sorocron/issues/347) CI: cancel superseded runs** (enhancement, good first issue)
  `ci.yml` has no `concurrency` group, so every push to a PR leaves the previous run's contract builds, e2e network and Docker build running to the end.
- **[#348](https://github.com/sorocon-labs/sorocron/issues/348) contract-snapshots.sh: check the Stellar CLI version first** (enhancement, good first issue)
  With a Stellar CLI older than 30, `scripts/contract-snapshots.sh` fails with "xdr value max length exceeded" instead of saying which version it needs.
- **[#349](https://github.com/sorocon-labs/sorocron/issues/349) CONTRIBUTING: a checklist for adding an example contract** (enhancement)
  Recent example PRs landed without a README, an index entry or an interface snapshot and broke `main`; `CONTRIBUTING.md` doesn't list what a new example needs.
- **[#350](https://github.com/sorocon-labs/sorocron/issues/350) CI: check every example has a README and an index entry** (enhancement)
  Nothing in CI notices an example without a README or a line in `contracts/examples/README.md`, and liquidation-position shows it happens.
  Overlaps: #309.
- **[#351](https://github.com/sorocon-labs/sorocron/issues/351) A pre-commit hook for formatting and spelling** (enhancement)
  CI checks `cargo fmt`, `typos` and snapshots, but nothing runs them before a commit; unformatted example code reached `main` twice.
- **[#425](https://github.com/sorocon-labs/sorocron/issues/425) CI: regenerate `registryEvents.ts` and fail on a diff** (enhancement)
  CI never runs `scripts/gen-events.py`, so a stale or hand-edited decoder file passes.
- **[#426](https://github.com/sorocon-labs/sorocron/issues/426) justfile: recipes for the checks CI runs** (enhancement, good first issue)
  Five scripts CI runs have no `just` recipe.

### medium

- **[#254](https://github.com/sorocon-labs/sorocron/issues/254) Release notes from the CHANGELOG** (enhancement)
  `.github/workflows/release.yml` creates releases, and `CHANGELOG.md` is kept by hand under `[Unreleased]`.
- **[#255](https://github.com/sorocon-labs/sorocron/issues/255) CI: coverage threshold for the registry** (enhancement)
  The coverage job reports a percentage and a badge but never fails, so coverage can fall without anyone noticing.
- **[#256](https://github.com/sorocon-labs/sorocron/issues/256) TypeScript coverage report** (enhancement)
  Contract coverage is reported in CI; the SDK, React hooks, keeper and app have no coverage at all.
- **[#352](https://github.com/sorocon-labs/sorocron/issues/352) ESLint and Prettier for the TypeScript packages** (enhancement)
  The SDK, React hooks, keeper and dashboard are type-checked but never linted or format-checked; the repository has no ESLint or Prettier config.
- **[#427](https://github.com/sorocon-labs/sorocron/issues/427) E2E: check the Rust keeper executes a due job, not just that it ticks** (enhancement)
  The end-to-end job only checks that `keeper-rs` logs a tick and stops on SIGTERM.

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
