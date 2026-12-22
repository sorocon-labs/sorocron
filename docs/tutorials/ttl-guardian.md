# Tutorial: protect a contract from archival

On Stellar, contract entries have a TTL measured in ledgers. When it runs out, the contract is **archived**: it stops answering until someone restores it, and the transaction that touches it next pays the restore fee. Extending TTL is permissionless — there's nothing to steal — but somebody has to remember to do it.

The **TTL Guardian** is an ordinary SoroCron job that does the remembering. You schedule `extend` on the guardian once a day, and keepers top up your contract's TTL whenever it drops below a threshold you choose. Every `extend` and `extend_many` call also extends the guardian's own instance and code using the same threshold and capped target, so the daily job keeps its guardian alive too. The guardian contract is [`contracts/ttl-guardian`](../../contracts/ttl-guardian).

What you'll set up:

```mermaid
sequenceDiagram
    participant K as Keeper
    participant R as SoroCron registry
    participant E as Executor
    participant G as TTL Guardian
    participant T as Your contract
    loop every day
        K->>R: is_due(job)? (simulation, free)
        R->>E: execute(guardian, extend, args)
        E->>G: extend(target, threshold, extend_to)
        G->>T: extend_ttl if below threshold
        G-->>R: applied extend_to + TtlExtended
        R-->>K: fee
    end
```

## Why it's safe to leave to any keeper

- **Permissionless.** `extend` is not restricted. A keeper can't take anything by calling it; the only thing at stake is the job's deposit (paid in the fee token), and the job owner pays that.
- **Idempotent.** If your contract's TTL is already above threshold, `extend` does nothing and returns the (capped) `extend_to`. A duplicate run wastes a fee, never data.
- **Capped.** `extend_to` is capped at the network's maximum TTL, so a typo in the schedule can't overshoot.
- **Instance and code only.** The guardian extends its own instance and code TTL, along with your contract's instance and code TTL. Persistent and temporary storage entries are out of scope; if you need those kept alive, expose a permissionless `extend_ttl` on your own contract and schedule that — `contracts/examples/self-extending` shows the pattern.

## Prerequisites

- Stellar CLI 25.2+ and the contracts built: `stellar contract build`
- A funded identity: `stellar keys generate me --network testnet --fund`
- The testnet SoroCron registry and TTL Guardian. The canonical list is in `deployments/testnet.json`; the commands below use the testnet addresses.

```bash
REG=CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4
GUARDIAN=CB7GKJSFY7PIESJW7JEPH4HHOAJ5XOCESWJPPWDGZ4REEQ2Y72YCDFGP
ME=$(stellar keys address me)
```

Every command below also runs against a local network — see [Testing on a local network](#testing-on-a-local-network) at the bottom.

## 1. Deploy a target

Any contract will do. This tutorial uses the counter example, which has a `count` read and an `increment` write:

```bash
TARGET=$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/sorocron_example_counter.wasm \
  --source me --network testnet)
```

## 2. Confirm the target responds

```bash
stellar contract invoke --id $TARGET --network testnet -- count
# 0
```

If this fails and the guardian isn't running, the contract has been archived. Its data is still on chain — it just needs restoring before the next call. That's what the guardian is preventing.

## 3. Schedule the guardian

The guardian's `extend` takes three arguments: the target contract, a `threshold` (in ledgers), and an `extend_to` (in ledgers). The SDK's `ttlGuardianArgs` builds them with sensible defaults — 60 days threshold, 90 days `extend_to`, at 17,280 ledgers per day:

```ts
import { SoroCron, TESTNET, schedule, parseAmount, ttlGuardianArgs } from "@sorocron/sdk";

const cron = await SoroCron.connect({ network: TESTNET, publicKey, signTransaction });

const { result: jobId } = await cron.createJob(
  {
    target: GUARDIAN,
    function: "extend",
    args: ttlGuardianArgs(TARGET),         // 60-day threshold, 90-day extend_to
    interval: 86_400n,                     // run once a day
    schedule: schedule.interval(),
    start_at: 0n,
    fee_per_run: parseAmount("0.05"),      // 0.05 XLM per run
    max_fee_per_run: 0n,                   // flat: no ramp
    max_runs: 0,                           // keep protecting forever
    end_at: 0n,
  },
  parseAmount("18.25"),                    // a year of daily runs (365 * 0.05 XLM)
);

console.log(`protecting ${TARGET} with job ${jobId}`);
```

Or from the SoroCron CLI, with the numbers spelled out:

```bash
# 60 days = 60 * 17,280 = 1,036,800 ledgers
# 90 days = 90 * 17,280 = 1,555,200 ledgers
npm run cli -- jobs create \
  --target $GUARDIAN \
  --function extend \
  --arg address:$TARGET \
  --arg u32:1036800 \
  --arg u32:1555200 \
  --every 1d \
  --fee 0.05 \
  --runs 365
```

**Why these numbers.** A 60-day threshold means the guardian only extends when your contract has less than 60 days of TTL left — enough slack for a keeper to be late, and cheap because most runs are no-ops after the first extend. `extend_to` of 90 days leaves 30 days of headroom above the threshold. For a busier contract, bump both: `ttlGuardianArgs(TARGET, 90, 120)` is 90/120 days.

## 4. Check the TTL

Three checks, all `stellar contract invoke`:

```bash
# 1. The target still answers — proof it's not archived
stellar contract invoke --id $TARGET --network testnet -- count

# 2. The SoroCron job has been running and hasn't been failing
stellar contract invoke --id $REG --network testnet -- \
  get_job_state --job_id $JOB
# runs: 1+, failures: 0, active: true

# 3. Simulate the guardian's own extend call. On a dry run (no --send=yes)
# nothing is written and no fee is paid; the return is the `extend_to`
# that would be applied — capped at the network's max TTL. When the
# target's TTL is already above `threshold`, the call is a no-op, but a
# successful return means the target's instance entry is alive.
stellar contract invoke --id $GUARDIAN --network testnet -- \
  extend --contract $TARGET --threshold 1036800 --extend_to 1555200
```

The Stellar CLI's `stellar contract extend` (v22+) does the same extension from the terminal — useful as a manual probe, or as a fallback if the job deposit ran dry:

```bash
stellar contract extend --id $TARGET --ledgers-to-extend 17280 \
  --source me --network testnet
```

If the target's TTL has expired — the job deposit ran dry and keepers stopped — the next invocation fails with an archived-entry error. Restore with `stellar contract restore --id $TARGET --network testnet` and top up the job with `npm run cli -- jobs fund <jobId> <amount>`, then the guardian resumes.

## 5. Stop protecting

```bash
npm run cli -- jobs cancel $JOB
```

Once the job is gone, no one extends `$TARGET` any more. Its TTL runs down from whatever it was last extended to. When it reaches zero the contract is archived, and the next transaction that touches it pays the restore fee. If you're done with the target, fine. If not, keep the job.

## Testing on a local network

The whole flow works against a private network in Docker, without touching testnet:

```bash
docker run -d -p 8000:8000 stellar/quickstart:latest --local
export STELLAR_NETWORK=local
npm run deploy -w sorocron-keeper-bot
```

`deploy` deploys the registry, executor, and TTL Guardian to the local network and funds a fresh key. Its output (and the `keeper-bot/.env.local` it writes) has the new addresses and the funded secret key. Read them back:

```bash
grep -E 'SOROCRON_CONTRACT_ID|GUARDIAN' keeper-bot/.env.local
```

Then run steps 1–4 above with `--network local` in place of `--network testnet`, and pass the local guardian address to `ttlGuardianArgs` (or the CLI's `--target`). The counter example's WASM is the same, so step 1 doesn't change beyond the network flag.

## Where to go next

- **Several contracts, one job.** `extend_many` takes up to 20 addresses and extends them all in one call. Schedule `extend_many` with a `Vec<Address>` first argument instead of `extend`.
- **Persistent storage.** The self-extending example exposes its own `extend_ttl`, so the guardian can keep the whole contract alive, not just the instance.
- **Design rationale.** ADR-008: The TTL Guardian as a job and the architecture page.
- **A different problem.** Dollar-cost averaging or a DEX limit order.
