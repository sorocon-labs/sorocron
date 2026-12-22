# @sorocron/react

React hooks for [SoroCron](https://github.com/sorocon-labs/sorocron): show
jobs, countdowns and keeper status that refresh themselves.

```bash
npm install @sorocron/react @sorocron/sdk @stellar/stellar-sdk
```

Released together with `@sorocron/sdk`: install the same version of both.

## Two lines

```tsx
import { SoroCronProvider, useJob, useNextRun } from "@sorocron/react";
import { TESTNET } from "@sorocron/sdk";

function NextRun({ id }: { id: bigint }) {
  const { data: job } = useJob(id);                     // 1. load and keep it fresh
  return <span>{useNextRun(job)?.label ?? "…"}</span>;  // 2. live countdown: "in 4m 10s"
}

export default () => (
  <SoroCronProvider network={TESTNET}>
    <NextRun id={7n} />
  </SoroCronProvider>
);
```

## Hooks

| Hook | Returns |
|---|---|
| `useJob(id)` | One job (`null` if it doesn't exist) |
| `useJobs()` | Every live job |
| `useJobsByOwner(address)` | Jobs an account owns |
| `useKeeperStatus(address)` | Stake, eligibility, reputation (`keeper_stats`), unbonding time |
| `useJobExecutions(id, options?)` | One job's runs, newest first (`{ limit, startLedger }`), from the RPC server's retained events; refreshes every minute |
| `useLeaderboard(options?)` | `{ rows, truncated, loading, error, refresh }` for keeper runs and earnings, from the newest `LEADERBOARD_RUNS` (10,000) runs the RPC server holds; `truncated` is true when older runs were left out. Refreshes every minute by default (`{ refreshMs }` overrides it) |
| `useRegistryConfig()` | Registry settings (refreshes every minute) |
| `useNextRun(job)` | `{ status, secondsUntil, label, schedule }`, ticking every second |
| `useNow()` | Unix seconds, ticking every second |
| `usePolled(fetch, deps)` | Build your own: any client call, polled |
| `useCreateJob()`, `useFundJob()`, `useSetJobActive()`, `useCancelJob()` | `{ run, pending, error, hash, result }` to send a transaction; see below |
| `useSoroCron()` | The shared client |

Data hooks return `{ data, error, loading, refresh }`. They poll every
`refreshMs` (default 10 s, about two ledgers), keep the last good value if a
refresh fails, and skip work until their arguments are known, so
`useJob(selectedId)` is safe while nothing is selected. They also reload as
soon as a transaction hook succeeds.

## Sending transactions

Pass a wallet to the provider and use a transaction hook:

```tsx
import { signTransaction } from "@stellar/freighter-api";
import { parseAmount } from "@sorocron/sdk";

<SoroCronProvider network={TESTNET} wallet={{ publicKey, signTransaction }}>

function FundButton({ id }: { id: bigint }) {
  const fund = useFundJob();
  return (
    <>
      <button disabled={fund.pending} onClick={() => fund.run(id, parseAmount("1"))}>
        {fund.pending ? "Funding…" : "Fund 1 XLM"}
      </button>
      {fund.error && <p role="alert">{fund.error.message}</p>}
    </>
  );
}
```

| Hook | `run(...)` | `result` |
|---|---|---|
| `useCreateJob()` | `run(params, deposit)` | the new job's id |
| `useFundJob()` | `run(jobId, amount)` | the job's new balance |
| `useSetJobActive()` | `run(jobId, active)`: `false` pauses, `true` resumes | nothing |
| `useCancelJob()` | `run(jobId)` | the refunded balance |

`run` simulates, signs and sends, and resolves with `{ hash, result }`, or
with `undefined` when the transaction fails, so it's safe to call from an
event handler. `pending` is true until it finishes, `error` holds why the
last call failed (a registry rejection is a `SoroCronError` with a readable
message and an `errorName` such as `JobPaused`), and `hash` and `result`
describe the last call that went through. After a
success every data hook below the provider reloads, so the job's balance or
status updates without waiting for the next poll.

```tsx
const create = useCreateJob();
const sent = await create.run(params, parseAmount("10"));
if (sent) navigate(`/jobs/${sent.result}`);
```

## Testing your components

`SoroCronProvider` accepts a `client` instead of a `network`. Any object with
the methods the hooks call works, so tests need no network:

```tsx
render(
  <SoroCronProvider client={{ getJob: async () => myJob, /* ... */ }}>
    <MyComponent />
  </SoroCronProvider>,
);
```
