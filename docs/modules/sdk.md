# Module: sdk

Label: `module:sdk`

`@sorocron/sdk` is the typed TypeScript client every other TypeScript part of SoroCron uses. `@sorocron/react` wraps it in React hooks.

## Paths

| Path | What it holds |
|---|---|
| `packages/sdk/src/client.ts` | `SoroCron` client: reads, prepared transactions, sending, unsigned admin transactions for a multisig |
| `packages/sdk/src/types.ts` | `Job`, `JobParams`, `JobState`, `Keeper`, `KeeperStats`, `Config`, `Schedule` |
| `packages/sdk/src/schedule.ts` | `schedule`, `describeSchedule`, `jobStatus`, `runsRemaining`, `depositFor`, `currentFee`, amount formatting |
| `packages/sdk/src/args.ts` | `arg` and `parseArg` builders for target arguments, `ttlGuardianArgs` |
| `packages/sdk/src/errors.ts` | `ERRORS`, `parseContractError`, `SoroCronError`, `RestoreRequiredError` |
| `packages/sdk/src/auth.ts` | `checkKeeperAuth`, which refuses authorizations beyond the registry call |
| `packages/sdk/src/events.ts`, `registryEvents.ts` | Reading and decoding registry events, `leaderboard` |
| `packages/sdk/src/fees.ts` | `suggestFee`: a fee per run that covers a keeper's network cost |
| `packages/sdk/src/networks.ts` | `TESTNET` addresses, read from `deployments/testnet.json` |
| `packages/react/src/context.tsx` | `SoroCronProvider`, `useSoroCron` |
| `packages/react/src/hooks.ts` | `useJob`, `useJobs`, `useJobsByOwner`, `useKeeperStatus`, `useNextRun`, `useRegistryConfig`, `usePolled`, `useNow` |

## Build and test

```bash
npm ci
npm test -w @sorocron/sdk
npm test -w @sorocron/react
npm run build -w @sorocron/sdk
node scripts/prepare-npm.mjs     # what `npm publish` would ship
```

## Rules

- `ERRORS` must match `contracts/registry/src/errors.rs`, and `registryEvents.ts` must match `events.rs`. A contract change that touches either updates the SDK in the same PR.
- Only the build is exported from the published packages.

## Further reading

- [SDK README](../../packages/sdk/README.md), [React hooks README](../../packages/react/README.md)
