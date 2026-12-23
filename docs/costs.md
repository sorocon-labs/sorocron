# Resource costs

What each SoroCron call costs, measured against the built WASM so VM
instantiation and real storage sizes are included.

## Reproduce

```bash
stellar contract build
cargo run -p sorocron-bench --release
```

The benchmark (`contracts/bench/src/main.rs`) deploys the registry, executor
and example counter from `target/wasm32v1-none/release`, runs each call once
and prints the resources the Soroban host metered for it. The fee column uses
the mainnet fee schedule snapshot built into `soroban-sdk` 28
(`CostEstimate::fee`), which deliberately overestimates storage rent, so treat
fees as an upper bound. Re-run it after changing the contracts and paste the
table below.

### Refresh the cost baseline

`contracts/bench/baseline.json` records what the bench last measured, so CI
fails when a call gets more than 10% more expensive (issue #190). After an
intentional contract change, refresh it and commit the diff:

```bash
stellar contract build
cargo run -p sorocron-bench --release -- --write
```

`cargo run -p sorocron-bench --release -- --check` is what CI runs; it prints
a per-metric delta table and exits non-zero on any regression. A new or
removed call in the bench is also a failure, so a deliberate change to the
measured set shows up in review.

## WASM size budget

CI fails any contract over 60,000 bytes (`bash scripts/contract-snapshots.sh
--sizes` prints the table; `contracts/wasm-sizes.txt` records the sizes).
The network rejects contracts over 64 KiB, and every call pays to load the
code, so the budget keeps a margin for urgent fixes as well as keeping calls
cheap.

The registry is about 59.6 KB, close to the budget (see `contracts/wasm-sizes.txt`). About 30 KB is code, 3 KB data, and 19 KB the
contract spec: every exported function, type, event and error, with its doc
comments. soroban-sdk copies `///` comments on exported items into the spec,
so:

- Keep `///` on exported items (contract functions, `#[contracttype]` types
  used in the interface, events and errors) to one sentence, plus what
  sentinel values mean (`0` means unlimited, `None` lets any keeper). Put
  longer notes in `//` comments under it, or in `docs/`.
- `python scripts/spec-sizes.py` lists the sections and the spec entries
  with the most doc bytes.
- Raise the budget only when a feature can't fit after trimming the spec,
  never to within 2 KB of the network limit, and say so in the pull request
  and here.

Trimming the spec this way took the registry from 58,585 to 54,197 bytes
with no change to its code or interface (#128).

## v8 (current)

Registry interface v8, soroban-sdk 30.1.0.

| Call | CPU instructions | Memory (bytes) | Entries read | Entries written | Bytes written | Est. fee (stroops) |
|---|---:|---:|---:|---:|---:|---:|
| `stake` | 1,296,516 | 1,365,709 | 11 | 7 | 1,800 | 5,830,995 |
| `create_job` | 1,267,503 | 1,368,162 | 10 | 7 | 2,344 | 7,149,716 |
| `fund_job` | 1,036,811 | 1,334,520 | 8 | 4 | 788 | 2,214,088 |
| `is_due` (simulation) | 863,433 | 1,299,427 | 5 | 0 | 0 | 605 |
| `execute` (first run) | 2,025,351 | 3,589,137 | 17 | 7 | 1,436 | 326,728,437 |
| `execute` (steady state) | 2,039,614 | 3,579,856 | 17 | 7 | 1,436 | 2,228,373 |
| `execute` (after 100 runs) | 2,149,890 | 3,621,472 | 17 | 7 | 1,436 | 2,228,450 |
| `create_job` (1 KB of args) | 1,497,009 | 1,472,918 | 10 | 7 | 3,412 | 11,676,914 |
| `execute` (1 KB of args) | 2,157,555 | 3,613,026 | 17 | 6 | 1,304 | 2,224,280 |
| `update_job` | 1,138,967 | 1,359,412 | 6 | 3 | 892 | 2,209,014 |
| `withdraw_job_balance` | 1,213,071 | 1,392,356 | 9 | 4 | 788 | 2,213,978 |
| `propose_job_owner` + `accept_job_owner` | 1,353,460 | 1,423,679 | 9 | 6 | 952 | 2,983,966 |
| `execute` (resolver) | 2,527,566 | 3,733,428 | 19 | 7 | 1,436 | 2,228,715 |
| `execute_batch` (5 jobs) | 6,135,598 | 4,614,836 | 29 | 11 | 2,508 | 2,256,064 |
| `create_jobs` (20 jobs) | 14,477,136 | 3,848,478 | 48 | 45 | 18,260 | 85,738,586 |
| `execute_batch` (20 jobs) | 22,038,642 | 8,685,757 | 74 | 26 | 6,528 | 2,360,288 |
| `cancel_job` | 1,663,233 | 1,518,943 | 12 | 8 | 996 | 2,230,547 |
| `due_jobs` (50 jobs, simulation) | 12,306,668 | 1,725,793 | 103 | 0 | 0 | 8,615 |

Since v8 each run also reads the job's auto-funding policy: one more entry
read per job, about 50 stroops.

v5 keeps each keeper's recent lateness and misses in a small entry of its
own (#122), so `execute` and `execute_batch` read and write one more entry
than in v4: about 4,400 stroops (0.2%) more per transaction.

**A run costs the same however long a keeper has been running.** The
entries read and written and the bytes written are identical for the
second run and the hundredth. The bench's CPU figure does creep up, by about
100,000 instructions per 100 earlier runs, but it does so just as much with
the reputation bookkeeping removed, and also for a job created later. That
growth comes from state the test environment accumulates between calls, not
from anything a run stores.

## v4

Registry interface v4, soroban-sdk 28.0.0.

| Call | CPU instructions | Memory (bytes) | Entries read | Entries written | Bytes written | Est. fee (stroops) |
|---|---:|---:|---:|---:|---:|---:|
| `stake` | 973,150 | 1,300,554 | 10 | 5 | 984 | 5,667,404 |
| `create_job` | 1,122,396 | 1,323,708 | 10 | 7 | 2,200 | 6,909,491 |
| `fund_job` | 942,584 | 1,292,020 | 8 | 4 | 760 | 2,213,998 |
| `is_due` (simulation) | 756,094 | 1,257,820 | 5 | 0 | 0 | 530 |
| `execute` (first run) | 1,695,725 | 3,534,486 | 15 | 6 | 1,212 | 320,802,766 |
| `execute` (steady state) | 1,696,847 | 3,526,325 | 15 | 6 | 1,212 | 2,223,878 |
| `create_job` (1 KB of args) | 1,164,663 | 1,329,660 | 10 | 7 | 3,268 | 11,436,559 |
| `execute` (1 KB of args) | 1,673,123 | 3,525,044 | 15 | 5 | 1,080 | 2,219,686 |
| `execute_batch` (5 jobs) | 4,834,609 | 4,271,509 | 23 | 10 | 2,172 | 2,250,803 |
| `cancel_job` | 1,132,787 | 1,315,379 | 10 | 6 | 732 | 2,221,823 |

Reading the table:

- **Steady-state `execute` costs about 0.22 XLM** in fees (2.2M stroops)
  at mainnet rates. The first run in the table is far higher only because it
  is the first call that extends the executor's TTL by 30 days, and the
  benchmark's rent rate is a conservative overestimate. That rent is paid
  once a month per contract, not per run.
- **Job fees should cover the keeper's cost.** A `fee_per_run` below the
  keeper's network fee makes the job unprofitable to run; the reference
  keeper skips such jobs (`MIN_PROFIT_STROOPS`). `suggestFee` in the SDK
  (also shown by the New Job form and `sorocron jobs create`) estimates it
  from live network costs: the call simulated on its own, plus
  `REGISTRY_OVERHEAD_STROOPS` and a recent inclusion fee. The overhead was
  measured on testnet in October 2026, where `counter.increment(1)` cost
  19,829 stroops through `execute_batch` and 7,609 on its own; real fees are
  about a hundred times lower than the benchmark's upper bound.
- **TTL extensions land on whoever runs next.** The registry extends its
  own instance and code to 7 days whenever fewer than 6 remain, so roughly
  one call a day pays that rent. The first run after the v4 to v5 upgrade on
  testnet cost 1.3 XLM (extending the newly uploaded code and creating v5's
  new entries), against 0.002 XLM for the runs after it. A keeper that insists on profit for every single batch can skip that
  run; the suggested fee's margin covers some of it.
  The TypeScript keeper therefore accepts one bounded loss for it:
  at most `MAX_RENT_SUBSIDY_STROOPS` (20,000,000 stroops, 2 XLM, by default)
  once per `RENT_SUBSIDY_INTERVAL_SECONDS` (24 hours). It is used only when a
  batch would otherwise fail the profit check. Set the maximum to `0` to never
  accept a loss, or lower it once you have measured the rent on your network.
- **Batching amortises the fixed cost.** Five jobs in one `execute_batch`
  cost about the same fee as one `execute`, so keepers batch whenever
  several jobs are due. `MAX_BATCH` is 20 jobs, which keeps a full batch of
  simple jobs well within Soroban's per-transaction limits.
- **Argument size doesn't affect execution.** A job carrying 1 KB of
  arguments pays for that storage once, at `create_job`.

## v3 to v4

v4 split each job into a settings entry and a small state entry (#81), so a
run no longer rewrites the job's target, function and arguments.

| Call | v3 bytes written | v4 bytes written | Change |
|---|---:|---:|---:|
| `execute` | 1,432 | 1,212 | −15% |
| `execute_batch` (5 jobs) | 3,656 | 2,172 | −41% |
| `fund_job` | 1,076 | 760 | −29% |
| `cancel_job` | 720 | 732 | +2% |
| `create_job` | 1,808 | 2,200 | +22% |

`create_job` writes more because v4 stores two entries and new fields
(schedule, fee ceiling, keeper allowlist); every run after that is cheaper,
and the gap grows with argument size. CPU per call rose about 10–15% for the
extra checks (assigned windows, halted targets, allowlists, fee ramps).

The v3 numbers were measured with the same benchmark against the v3 WASM
(commit `9386111`).
