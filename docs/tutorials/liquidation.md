# Tutorial: a liquidation keeper for a lending position

Lending protocols on Stellar must liquidate under-collateralized loans promptly or the protocol bleeds. This tutorial builds a minimal lending position contract that is **its own resolver** — `should_run` reads a [Reflector](https://reflector.network) oracle and returns `true` while the health factor is below 1 — and a **liquidation target**, `liquidate()`, that a SoroCron keeper calls the moment the position becomes liquidatable. The job is scheduled every minute so a keeper finds the crossing within seconds.

The full example lives in [`contracts/examples/liquidation-position`](../../contracts/examples/liquidation-position).

What you'll set up:

```mermaid
sequenceDiagram
    participant K as Keeper
    participant R as SoroCron registry
    participant P as Liquidation position
    participant O as Reflector oracle
    loop every minute
        K->>R: is_due(job)? (simulation, free)
        R->>P: should_run(job)
        P->>O: lastprice(XLM) + lastprice(USDC)
        O-->>P: prices + timestamps
        P-->>R: false (HF >= 1)
    end
    Note over O: XLM price drops
    K->>R: execute(job)
    R->>P: should_run(job) → true
    R->>P: liquidate()
    P->>P: liquidated = true
    R-->>K: fee
```

## Why it's safe to leave to any keeper

- **Permissionless and self-guarded.** Liquidations are meant to be permissionless — anyone with a keeper should be able to fire one. The resolver gates the job, and `liquidate()` re-checks the health factor itself before touching state: a healthy position fails with `NotLiquidatable`, a second call fails with `AlreadyLiquidated`.
- **Fresh prices only.** A price older than `max_age` (default 600s) is treated as unknown. A stalled oracle never triggers a liquidation, no matter how low the last price was.
- **Idempotent after liquidation.** Once `liquidate` runs, `should_run` returns `false` forever for that position — a keeper paid for a re-run would just be throwing fee away.

## Prerequisites

- Stellar CLI 25.2+ and the contracts built: `stellar contract build`
- A funded identity: `stellar keys generate me --network testnet --fund`
- The testnet SoroCron registry (`deployments/testnet.json`) and a Reflector oracle endpoint (check [reflector.network](https://reflector.network) for the current testnet address).

```bash
REG=CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4
ME=$(stellar keys address me)
REFLECTOR=<reflector contract id>
```

## 1. Deploy the position

Configure with the Reflector oracle, the two asset identifiers, a max age for prices (seconds), and a liquidation threshold in basis points (`8000` = 80% of collateral value counts towards the health factor):

```bash
POSITION=$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/sorocron_example_liquidation_position.wasm \
  --source me --network testnet -- \
  --oracle $REFLECTOR \
  --collateral_asset '{"Other":"XLM"}' \
  --debt_asset '{"Other":"USDC"}' \
  --max_age 600 \
  --threshold_bps 8000)
```

## 2. Open a position

Deposit 100 XLM collateral, borrow 50 USDC of debt. At equal prices the health factor is `(100 * 8000) / (50 * 10000) = 1.6` — comfortable.

```bash
stellar contract invoke --id $POSITION --source me --network testnet -- \
  open --owner $ME \
  --collateral 1000000000 \
  --debt 500000000
```

*(7 decimals: 100 XLM = `100_0000000`, 50 USDC = `50_0000000`.)*

Check the health factor — `1_600_000` means 1.6:

```bash
stellar contract invoke --id $POSITION --network testnet -- health_factor
# → 1600000
```

The value is scaled by `1_000_000`; below `1 000 000` the position is liquidatable.

## 3. Schedule the liquidation

Using the TypeScript SDK:

```ts
import { SoroCron, TESTNET, schedule, parseAmount } from "@sorocron/sdk";

const cron = await SoroCron.connect({ network: TESTNET, publicKey, signTransaction });

const { result: jobId } = await cron.createJob(
  {
    target: POSITION,
    function: "liquidate",
    args: [],
    interval: 60n,                        // check every minute
    schedule: schedule.interval(),
    start_at: 0n,
    fee_per_run: parseAmount("0.05"),
    max_fee_per_run: parseAmount("0.5"),  // urgent: ramp the fee as it waits
    max_runs: 1,                          // one liquidation ends the position
    end_at: 0n,
    resolver: POSITION,                   // the position is its own resolver
  },
  parseAmount("0.5"),                     // enough for one run at the top fee
);

console.log(`watching with job ${jobId}`);
```

Or from the SoroCron CLI:

```bash
npm run cli -- jobs create \
  --target $POSITION \
  --function liquidate \
  --every 1m \
  --resolver $POSITION \
  --fee 0.05 \
  --max-fee 0.5 \
  --runs 1 \
  --max-runs 1
```

The job is checked every minute, costs nothing while the position is healthy (simulation is free), and pays a keeper to liquidate the instant the health factor crosses below 1.

## 4. Watch it

```bash
npm run cli -- jobs show <job id>                  # "a keeper can run it now" once HF < 1
stellar contract invoke --id $POSITION --network testnet -- position
# liquidated: false (until it runs)
```

When the health factor drops, the next keeper pass executes `liquidate()`. Afterwards:

```bash
stellar contract invoke --id $POSITION --network testnet -- position
# liquidated: true
```

And `is_due` on the registry stays `false` from that point on — `should_run` returns `false` for a liquidated position.

## 5. Cancel

```bash
npm run cli -- jobs cancel <job id>
```

Cancelling the job refunds the unspent fee balance. The position stays open — you can schedule a new job or call `liquidate` directly if the health factor ever drops.

## Testing on a local network

The example's tests are the fastest way to see the resolver in action: they spin up an inline `MockOracle` and a `Harness` from `testkit` (a registry, executor and staked keeper in one call), no network needed:

```bash
cargo test -p sorocron-example-liquidation-position
```

For a full local network, deploy the registry and position to a private Docker network:

```bash
docker run -d -p 8000:8000 stellar/quickstart:latest --local
export STELLAR_NETWORK=local
npm run deploy -w sorocron-keeper-bot
```

Then deploy the position with `--network local` (step 1) pointing at a local oracle, open a position (step 2), and schedule the job (step 3). The `MockOracle` from the tests is a 30-line contract — deploy it alongside the position to control prices from the CLI, or use a local Reflector stand-in.

## Where to go next

- `price-resolver` — the same Reflector interface with a simple price threshold, no position state
- `oracle-trigger` — pushed prices with staleness handling, no oracle contract needed
- `composite-resolver` — combine this health factor with a price feed, an oracle quorum, or an admin flag
- Dollar-cost averaging, a DEX limit order, or protect a contract from archival