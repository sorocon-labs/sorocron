# Recurring subscription payments with SEP-41 allowances

This tutorial deploys the [`subscription`](../../contracts/examples/subscription)
example on Stellar Testnet. A subscriber approves a bounded SEP-41 allowance,
subscribes, and gives SoroCron a job that calls `charge(subscriber)` once per
billing period. The contract pulls one payment directly to the merchant; it
never holds a subscriber's funds between charges.

## How the flow works

```mermaid
sequenceDiagram
  participant S as Subscriber
  participant T as SEP-41 token
  participant C as Subscription contract
  participant R as SoroCron registry
  participant K as Keeper
  participant M as Merchant
  S->>T: approve(C, allowance, expiry)
  S->>C: subscribe(S)
  S->>R: create job: charge(S)
  S->>C: bind_job(S, job)
  K->>R: is_due / should_run
  K->>R: execute(job)
  R->>C: charge(S)
  C->>T: transfer_from(S → M, price)
```

The contract's resolver returns false until the subscription is billable, and
`charge` accepts at most one payment per period. A late keeper does not bill
missed periods retroactively.

## Prerequisites and variables

- Stellar CLI 25.2 or newer and a built `sorocron_example_subscription.wasm`;
- a funded Testnet identity;
- a SEP-41 token contract on the same network.

```bash
stellar keys generate subscriber --network testnet --fund
SUBSCRIBER=$(stellar keys address subscriber)
stellar keys generate merchant --network testnet --fund
MERCHANT=$(stellar keys address merchant)
TOKEN=<SEP-41_TOKEN_CONTRACT_ID>
REGISTRY=$(node -e 'console.log(require("./deployments/testnet.json").registry)')
PRICE=5000000                 # 0.5 token with 7 decimals
PERIOD=2592000                # 30 days in seconds
```

Testnet resets. Confirm `TOKEN` and the registry address in
[`deployments/testnet.json`](../../deployments/testnet.json) before signing.

## 1. Deploy the subscription contract

```bash
stellar contract build
SUBSCRIPTION=$(stellar contract deploy \
  --wasm target/wasm32v1-none/release/sorocron_example_subscription.wasm \
  --source subscriber --network testnet -- \
  --merchant "$MERCHANT" --token "$TOKEN" --price "$PRICE" --period "$PERIOD")
```

Check the plan before proceeding:

```bash
stellar contract invoke --id "$SUBSCRIPTION" --network testnet -- plan
```

## 2. Approve the allowance and subscribe

The token owner must approve the **subscription contract** as spender. Approve
only the number of periods you intend to pay and set an expiry ledger/time
supported by the token. The exact argument names vary by token ABI; this is the
SEP-41 shape used by the example token:

```bash
EXPIRATION=2000000000
stellar contract invoke --id "$TOKEN" --source subscriber --network testnet -- \
  approve --from "$SUBSCRIBER" --spender "$SUBSCRIPTION" \
  --amount $((PRICE * 3)) --expiration_ledger "$EXPIRATION"

stellar contract invoke --id "$SUBSCRIPTION" --source subscriber --network testnet -- \
  subscribe --subscriber "$SUBSCRIBER"
```

The subscriber remains the owner of the tokens. Lowering the allowance stops
future charges, and `cancel` removes the subscription state:

```bash
stellar contract invoke --id "$SUBSCRIPTION" --source subscriber --network testnet -- \
  cancel --subscriber "$SUBSCRIBER"
```

## 3. Create and bind the SoroCron job

The job target is the subscription contract, its function is `charge`, and its
single argument is the subscriber address. The contract is also the resolver,
so a keeper does not submit a transaction while the allowance is insufficient.
The keeper-bot CLI accepts an explicit `address:` argument and creates the
proper `ScVal` for the subscriber:

```bash
JOB=$(npm run cli -w keeper-bot -- jobs create \
  --target "$SUBSCRIPTION" --function charge \
  --arg "address:$SUBSCRIBER" --every 30d --resolver "$SUBSCRIPTION" \
  --fee 0.05 --runs 3 --json | jq -r '.result')

stellar contract invoke --id "$SUBSCRIPTION" --source subscriber --network testnet -- \
  bind_job --subscriber "$SUBSCRIBER" --job_id "$JOB"
```

If using the CLI, create the same job through the dashboard or the SDK command
and then bind it as the subscriber. Keep the job's fee balance separate from
the token allowance: the fee pays the keeper in the registry's fee token, while
the allowance pays the merchant.

## 4. Watch a payment land

Run a keeper against the Testnet registry. A dry run is useful before sending:

```bash
DRY_RUN=true npm run once -w keeper-bot
npm run dev -w keeper-bot
```

Inspect the subscription and token balances after the first eligible period:

```bash
stellar contract invoke --id "$SUBSCRIPTION" --network testnet -- \
  subscription --subscriber "$SUBSCRIBER"
stellar contract invoke --id "$TOKEN" --network testnet -- \
  balance --id "$MERCHANT"
```

The subscription's `payments` count increases and the merchant receives
`PRICE`. The registry emits `job_executed`; the subscription contract's target
call emits no payment event, so use the token transfer event or the merchant's
balance as the settlement record.

## Expiry, renewal and failed payments

- **Allowance expiry:** after the token's expiration, `charge` returns
  `InsufficientAllowance`; no tokens move. Approve a new amount and expiration
  from the subscriber account before the next period.
- **Allowance runs out:** the resolver reports not billable, so a keeper should
  skip the job. If `charge` is called directly, it fails without incrementing
  `payments`.
- **Subscriber balance runs out:** the token transfer fails in the same way;
  fund the subscriber and renew the allowance if necessary. The job itself is
  not a vault and cannot make a subscriber solvent.
- **Cancellation:** the subscriber can cancel at any time. Cancel the SoroCron
  job as well to refund its unused fee balance; revoke the token allowance with
  the token's `approve(..., 0, ...)` operation when the subscription is over.

Keep allowance ceilings, expiry and the contract ID visible in the wallet. Do
not approve an unlimited allowance merely to avoid renewing a subscription.

## Local test

The example tests run the subscription through a real registry and keeper
harness:

```bash
cargo test -p sorocron-example-subscription
```
