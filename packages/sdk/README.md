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

To find due jobs without reading every job struct, use `dueJobs(start, limit)` for a single id range or `allDueJobs()` to page through `jobCount()` using the registry's page limit:

```ts
const dueIds = await cron.allDueJobs(); // every currently due job id
const page = await cron.dueJobs(0n, 50); // due job ids in [0, 50)
```

`TESTNET` has the RPC, passphrase, explorer, Friendbot and contract ids of the public testnet deployment. `LOCAL` (a `stellar/quickstart --local` network on port 8000) and `MAINNET` have the same network defaults without contracts: deploy your own on `LOCAL`, and set an RPC provider for `MAINNET`, which has no public default. Add your contract ids to use them with `SoroCron.connect`: `{ ...LOCAL, contracts: { registry, executor, ttlGuardian, feeToken } }`.

`pendingAdmin()` returns the account proposed with `propose_admin` that hasn't accepted yet, or `undefined`. On v5 registries, `pendingUpgrade()` returns an upgrade the admin has announced and when it can be applied, and `handoversTo(address)` lists jobs offered to an account that it hasn't accepted yet. On v6 registries, `limits()` returns the contract's protocol caps and `jobsByOwner()` fetches owner ids through bounded pages. Older registries continue to use the unpaged owner view:

```ts
const nextAdmin = await cron.pendingAdmin();       // undefined, or the proposed admin's address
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

To protect several contracts in one daily run, use `ttlGuardianManyArgs`. It encodes the address vector expected by `extend_many` and rejects empty lists, more than 20 addresses, duplicate addresses, or a threshold above the target:

```ts
import { ttlGuardianManyArgs } from "@sorocron/sdk";

await cron.createJob(
  { target: TESTNET.contracts.ttlGuardian, function: "extend_many", args: ttlGuardianManyArgs([contractA, contractB]), interval: 86_400n, start_at: 0n, fee_per_run: parseAmount("0.1"), max_runs: 0, end_at: 0n },
  parseAmount("10"),
);
```

## Manage jobs and keepers

| Method | Contract function |
|---|---|
| `createJob`, `createJobs` | `create_job`, `create_jobs`. `createJobs` and `withdrawStakes` reject an empty batch or one over `MAX_BATCH` (20), and `createJobs` mismatched `deposits`, with the contract's own `SoroCronError` before simulating |
| `prepareCreateJob` | simulates `create_job` without sending; when an all-or-nothing `createJobs` batch fails, it shows which job the registry rejects |
| `updateJob`, `fundJob`, `setJobActive`, `withdrawJobBalance`, `cancelJob` | job owner functions |
| `prepareUpdateJob` | simulates `update_job` without sending: the registry's verdict and resource fee, for a dry run |
| `proposeJobOwner`, `acceptJobOwner`, `pendingJobOwner` | job handover (v5 registries) |
| `pendingUpgrade`, `upgradeDelay` | announced registry upgrades (v5 registries) |
| `pendingAdmin` | admin handover in progress |
| `stake`, `beginUnbonding`, `withdrawStake`, `execute`, `executeBatch` | keeper functions |
| `config`, `limits`, `version`, `jobCount`, `getJob`, `getJobs`, `allJobs`, `jobsByOwner`, `getKeeper`, `isDue` | views |
| `dueJobs(start, limit?)`, `allDueJobs()` | due job ids in `[start, start + limit)`, or across every job up to `jobCount()` using the page size from `limits()` |
| `jobsOf(owner)` | an owner's jobs as `Job` objects in id order: `jobsByOwner`, then `get_job` with at most `JOBS_OF_CONCURRENCY` (10) reads in flight, skipping jobs that no longer exist |
| `getJobArgs` | a job's arguments as stored (`xdr.ScVal[]`), to pass back to `updateJob` unchanged |
| `jobExecutions`, `recentExecutions` | one job's runs, newest first, or every job's recent runs, oldest first, from `JobExecuted` events. Both filter by topic on the RPC server and follow pages to the latest ledger; `recentExecutions({ limit })` keeps the newest `limit` runs and sets `truncated` on the result when it dropped older ones |
| `ttlEvents` | when the TTL Guardian last extended a contract, from its `TtlExtended` events |
| `prepareSet*`, `prepareProposeAdmin`, `prepareProposeUpgrade`, ... | admin functions, as unsigned transactions (see below) |

## Admin operations

The registry's admin should be a multisig account (see [the threat model](../../docs/threat-model.md)), and a multisig signs one transaction in several places. So the SDK never signs or sends admin calls: each `prepare*` method builds the call with the admin as source, simulates it, and returns the unsigned transaction for your signing tool.

```ts
const { admin } = await (await SoroCron.connect({ network: TESTNET })).config();
const cron = await SoroCron.connect({ network: TESTNET, publicKey: admin }); // no signTransaction needed
cron.adminTimeout = 24 * 60 * 60; // valid for a day while signatures are collected

const tx = await cron.prepareSetPaused(true);
tx.xdr;         // base64 transaction envelope, simulated and unsigned
tx.result;      // what the call returns (for prepareProposeUpgrade, when the upgrade can be applied)
tx.resourceFee; // stroops, on top of the inclusion fee
tx.signers;     // other accounts that must sign auth entries; empty when the source is the admin
```

Pass `tx.xdr` to each signer (Stellar Lab, `stellar tx sign`, a hardware wallet) and submit it once it carries enough weight, for example with `stellar tx send` or `cron.server.sendTransaction`. A simulation the contract would reject throws `SoroCronError` before you get an envelope. The envelope uses the admin's current sequence number, so build a new one if another transaction from the admin lands first. It also expires after `adminTimeout` seconds (stellar-sdk's default is five minutes).

| Method | Contract function |
|---|---|
| `prepareSetPaused(paused)` | `set_paused` |
| `prepareSetTargetHalted(target, halted)` | `set_target_halted` |
| `prepareSetMinStake(minStake)`, `prepareSetMinInterval(seconds)`, `prepareSetMaxArgs(n)`, `prepareSetMaxFailures(n)` | `set_min_stake`, `set_min_interval`, `set_max_args`, `set_max_failures` |
| `prepareSetProtocolFee(bps, treasury?)` | `set_protocol_fee` (a non-zero fee needs a treasury) |
| `prepareSetKeeperWindows(gracePeriod)`, `prepareSetUnbondingEpoch(seconds)` | `set_keeper_windows`, `set_unbonding_epoch` |
| `prepareSetExecutor(executor)` | `set_executor` (works once) |
| `prepareProposeAdmin(newAdmin)`, `prepareCancelAdminProposal()` | `propose_admin`, `cancel_admin_proposal` |
| `prepareAcceptAdmin()` | `accept_admin`, signed by the *proposed* admin: connect with that account as `publicKey` |
| `prepareProposeUpgrade(wasmHash)`, `prepareApplyUpgrade()`, `prepareCancelUpgrade()`, `prepareSetUpgradeDelay(seconds)` | `propose_upgrade`, `apply_upgrade`, `cancel_upgrade`, `set_upgrade_delay` |

`wasmHash` is the uploaded WASM's hash as 32 bytes or 64 hex characters. Durations and `minStake` are `bigint`; counts and basis points are numbers. A test checks that every function guarded by the admin has a method and that each passes the argument names in `contracts/interfaces/registry.rs`.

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
