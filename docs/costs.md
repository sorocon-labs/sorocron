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

The registry is about 54 KB (see `contracts/wasm-sizes.txt`). About 30 KB is code, 3 KB data, and 19 KB the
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

## v5 (current)

Registry interface v5, soroban-sdk 28.0.0.

| Call | CPU instructions | Memory (bytes) | Entries read | Entries written | Bytes written | Est. fee (stroops) |
|---|---:|---:|---:|---:|---:|---:|
| `stake` | 1,015,197 | 1,305,348 | 10 | 5 | 984 | 5,667,433 |
| `create_job` | 1,176,346 | 1,329,108 | 10 | 7 | 2,248 | 7,149,570 |
| `fund_job` | 983,498 | 1,297,538 | 8 | 4 | 788 | 2,214,051 |
| `is_due` (simulation) | 805,060 | 1,262,785 | 5 | 0 | 0 | 564 |
| `execute` (first run) | 1,867,705 | 3,543,336 | 16 | 7 | 1,436 | 321,789,682 |
| `execute` (steady state) | 1,881,978 | 3,533,987 | 16 | 7 | 1,436 | 2,228,263 |
| `execute` (after 100 runs) | 2,006,840 | 3,575,603 | 16 | 7 | 1,436 | 2,228,350 |
| `create_job` (1 KB of args) | 1,405,874 | 1,433,116 | 10 | 7 | 3,316 | 11,676,769 |
| `execute` (1 KB of args) | 1,979,475 | 3,567,293 | 16 | 6 | 1,304 | 2,224,155 |
| `execute_batch` (5 jobs) | 5,461,719 | 4,436,175 | 24 | 11 | 2,508 | 2,255,593 |
| `cancel_job` | 1,340,029 | 1,395,592 | 11 | 7 | 732 | 2,226,032 |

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

The reference TypeScript keeper now accepts one bounded loss for this known
rent spike: `MAX_RENT_SUBSIDY_STROOPS` defaults to 2,000,000,000 stroops and
`RENT_SUBSIDY_INTERVAL_SECONDS` defaults to 24 hours. The allowance is consumed
only when the simulated batch would otherwise fail the normal profit check; it
does not bypass the fee check for every run. Set the maximum to `0` to restore
the strict behavior. Operators should measure the first run after the TTL
threshold on their network and lower the cap when the observed rent is known.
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
