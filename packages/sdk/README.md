# @sorocron/sdk

Typed TypeScript client for the [SoroCron](https://github.com/sorocon-labs/sorocron) automation registry on Stellar/Soroban.

```bash
npm install @sorocron/sdk @stellar/stellar-sdk
```

Published to npm from every release tag, with [provenance](https://docs.npmjs.com/generating-provenance-statements) linking each version to the workflow run that built it.

## Read the registry

```ts
import { SoroCron, TESTNET, jobStatus, runsRemaining, formatAmount } from "@sorocron/sdk";

const cron = await SoroCron.connect({ network: TESTNET });
const now = BigInt(Math.floor(Date.now() / 1000));

for (const job of await cron.allJobs()) {
  console.log(job.id, job.function, jobStatus(job, now), `${runsRemaining(job)} runs left`, formatAmount(job.balance));
}
```

Reads need no wallet. `isDue(id)` is the authoritative check (it runs the job's resolver on-chain); `jobStatus` is a free local approximation.

`TESTNET` has the RPC, passphrase, explorer, Friendbot and contract ids of the public testnet deployment. `LOCAL` (a `stellar/quickstart --local` network on port 8000) and `MAINNET` have the same network defaults without contracts: deploy your own on `LOCAL`, and set an RPC provider for `MAINNET`, which has no public default. Add your contract ids to use them with `SoroCron.connect`: `{ ...LOCAL, contracts: { registry, executor, ttlGuardian, feeToken } }`.

On v5 registries, `pendingUpgrade()` returns an upgrade the admin has announced and when it can be applied, and `handoversTo(address)` lists jobs offered to an account that it hasn't accepted yet. On v6 registries, `limits()` returns the contract's protocol caps and `jobsByOwner()` fetches owner ids through bounded pages. Older registries continue to use the unpaged owner view:

```ts
const upgrade = await cron.pendingUpgrade();       // undefined, or { wasm_hash, proposed_at, available_at }
const offered = await cron.handoversTo(myAddress); // job ids; accept with cron.acceptJobOwner(id)
```

`events()` takes server-side topic filters, so a busy registry's other events don't fill the page: `cron.events({ topics: [topicFilter("job_executed", 2)] })`. Pass topic values instead of a count to match them exactly: `topicFilter("job_executed", [nativeToScVal(7n, { type: "u64" }), "*"])`.

`jobExecutions(jobId)` reads one job's run history that way: only that job's `JobExecuted` events are fetched, page by page, and returned newest first. Runs are only found while the RPC server still keeps their events (hours to a week, depending on the server):

```ts
const runs = await cron.jobExecutions(7n, { limit: 20 }); // the last 20 runs
for (const run of runs) console.log(run.run, run.keeper, run.success, run.fee, run.closedAt);
```

## Typed events

`decodeEvent` turns any registry event into a typed object, discriminated by `type`, with camelCase fields: amounts and ids as `bigint`, addresses as strings, hashes as `Uint8Array`. It returns `undefined` for an event a newer registry added, or one whose fields changed, instead of throwing.

```ts
import { decodeEvent } from "@sorocron/sdk";

const page = await cron.events();
for (const raw of page.events) {
  const e = decodeEvent(raw);
  switch (e?.type) {
    case "job_executed":
      console.log(`job ${e.jobId} run ${e.run} by ${e.keeper}: ${e.success ? "ok" : "failed"}, fee ${e.fee}`);
      break;
    case "upgrade_proposed":
      console.log(`upgrade announced, applies from ${new Date(Number(e.availableAt) * 1000).toISOString()}`);
      break;
  }
}
```

The decoders are generated from the contract's interface snapshot by `scripts/gen-events.py` (run by `scripts/contract-snapshots.sh`), and a test fails if the contract declares an event or field the SDK doesn't know.

The TTL Guardian publishes one event, `TtlExtended`, each time a job asks it to extend a contract. `cron.ttlEvents(contract)` reads them for one contract from the network's guardian, filtered on the server and newest first, so a dashboard can show when a contract was last extended; `decodeTtlExtended` decodes one from `fetchEvents`. The event records the requested `threshold` and `extendTo` in ledgers, not whether the TTL moved: the host extends only below the threshold.

```ts
const [last] = await cron.ttlEvents(myContract, { limit: 1 });
if (last) console.log(`extended to ${last.extendTo} ledgers on ${last.closedAt}`);
```

## Schedule a job

Pass the signing account and a signer. Freighter's `signTransaction` works as is; in Node use `contract.basicNodeSigner(keypair, passphrase).signTransaction`.

```ts
import { signTransaction } from "@stellar/freighter-api";
import { SoroCron, TESTNET, arg, parseAmount } from "@sorocron/sdk";

const cron = await SoroCron.connect({ network: TESTNET, publicKey, signTransaction });

const { hash, result: jobId } = await cron.createJob(
  {
    target: TESTNET.contracts.counter!,
    function: "increment",
    args: [arg.u32(1)],
    interval: 3_600n,          // every hour
    start_at: 0n,              // starting now
    fee_per_run: parseAmount("0.1"),
    max_runs: 0,               // unlimited
    end_at: 0n,                // never expires
  },
  parseAmount("5"),            // deposit: 50 runs
);
```

### Choose a fee with `suggestFee`

Not sure what to pay per run? `suggestFee` prices a job's call from current network costs. It simulates the call on its own, adds the registry's overhead and a recent inclusion fee, and puts a 50% margin on top. It needs only an RPC server, no wallet or registry, so it runs as a plain Node script:

```ts
import { rpc } from "@stellar/stellar-sdk";
import { FeeEstimateError, TESTNET, arg, formatAmount, suggestFee } from "@sorocron/sdk";

const server = new rpc.Server(TESTNET.rpcUrl);

try {
  const fee = await suggestFee(server, TESTNET.networkPassphrase, {
    target: TESTNET.contracts.counter!,
    function: "increment",
    args: [arg.u32(1)],
  });
  console.log(`break even: ${formatAmount(fee.breakEvenStroops)} XLM`);
  console.log(`suggested:  ${formatAmount(fee.suggestedStroops)} XLM`);
} catch (err) {
  if (err instanceof FeeEstimateError) console.error(err.message); // the call fails on its own
  else throw err;
}
// On testnet in October 2026: about 0.002 XLM to break even, 0.004 XLM suggested.
```

With a connected client, `cron.suggestFee(call)` does the same with the client's RPC and network.

What the result means, all in stroops (1 XLM = 10,000,000):

| Field | Meaning |
|---|---|
| `targetStroops` | Resource fee of the job's own call, simulated on its own |
| `overheadStroops` | The registry's work around each run: reading the job and keeper, paying the fee, updating the schedule. `REGISTRY_OVERHEAD_STROOPS` (12,500) unless you pass your own |
| `inclusionStroops` | The network's recent 90th-percentile Soroban inclusion fee |
| `breakEvenStroops` | The sum of the three: what a keeper pays to run the job once. Keepers skip jobs whose `fee_per_run` is below it, because every run would lose them money |
| `suggestedStroops` | Break-even plus the margin, rounded up to 0.001 XLM. Use it as `fee_per_run` |

Pass `{ marginBps, overheadStroops }` as the last argument to change the margin (in basis points: `2_500` is 25%) or the overhead. A thinner margin leaves less room for fee spikes and the registry's occasional TTL extensions.

`suggestFee` throws `FeeEstimateError` when the call can't be simulated, for example because it fails outside the registry or the contract doesn't exist. Its `reason` holds the first line of the simulation error. Fix the call before creating the job: the registry would run into the same failure.

Keep a contract from being archived with the TTL Guardian:

```ts
import { ttlGuardianArgs } from "@sorocron/sdk";

await cron.createJob(
  { target: TESTNET.contracts.ttlGuardian, function: "extend", args: ttlGuardianArgs(myContract), interval: 86_400n, start_at: 0n, fee_per_run: parseAmount("0.1"), max_runs: 0, end_at: 0n },
  parseAmount("10"),
);
```

## Manage jobs and keepers

| Method | Contract function |
|---|---|
| `createJob`, `createJobs` | `create_job`, `create_jobs` |
| `updateJob`, `fundJob`, `setJobActive`, `withdrawJobBalance`, `cancelJob` | job owner functions |
| `proposeJobOwner`, `acceptJobOwner`, `pendingJobOwner` | job handover (v5 registries) |
| `pendingUpgrade`, `upgradeDelay` | announced registry upgrades (v5 registries) |
| `stake`, `beginUnbonding`, `withdrawStake`, `execute`, `executeBatch` | keeper functions |
| `config`, `limits`, `version`, `jobCount`, `getJob`, `getJobs`, `allJobs`, `jobsByOwner`, `getKeeper`, `isDue` | views |
| `getJobArgs` | a job's arguments as stored (`xdr.ScVal[]`), to pass back to `updateJob` unchanged |
| `jobExecutions`, `recentExecutions` | one job's runs, newest first, or every job's recent runs, from `JobExecuted` events |
| `ttlEvents` | when the TTL Guardian last extended a contract, from its `TtlExtended` events |

## Errors

Contract rejections are thrown as `SoroCronError` with the registry's `code`, `errorName` and a readable message:

```ts
import { SoroCronError } from "@sorocron/sdk";

try {
  await cron.fundJob(7n, parseAmount("1"));
} catch (err) {
  if (err instanceof SoroCronError && err.errorName === "JobNotFound") { /* ... */ }
}
```

`parseContractError(anything)` does the same for errors you catch yourself.

A test reads the contract's `errors.rs` and fails if `ERRORS` is missing a code or has a name or number the contract doesn't.

## Arguments

A job's `args` are stored as raw Soroban values, so their types must match the target function exactly. Use `arg.u32`, `arg.u64`, `arg.i128`, `arg.address`, `arg.symbol`, `arg.string`, `arg.bool`, `arg.bytes`, or `parseArg(type, text)` for user input.
