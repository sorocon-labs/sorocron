# Module: app

Label: `module:app`

The web dashboard: browse jobs, schedule and manage your own with [Freighter](https://www.freighter.app), and stake as a keeper.

## Paths

| Path | What it holds |
|---|---|
| `app/src/router.tsx` | Hash router: overview, jobs, job detail, my jobs, new job, keeper, registry |
| `app/src/pages/*.tsx` | One component per route (`Overview`, `Jobs`, `JobDetail`, `NewJob`, `Keeper`, `Registry`) |
| `app/src/components/*.tsx` | `JobTable`, `Modal`, `Select`, `DatePicker`, `UpgradeBanner`, shared UI in `ui.tsx` |
| `app/src/modals/index.tsx` | `ConnectModal`, `AmountModal` (any one-amount transaction), `TransferModal`, `ConfirmModal` |
| `app/src/state/wallet.tsx` | Freighter connection and signing |
| `app/src/state/registry.tsx` | `RegistryProvider` and `useRegistry`: the SDK client and registry config for the whole app |
| `app/src/**/*.test.tsx`, `app/src/test/fixtures.ts` | Vitest and Testing Library tests, including `axe-core` accessibility checks |

## Run and test

```bash
npm ci
npm run dev                 # http://localhost:5173, reads the testnet registry
npm test -w sorocron-app
npm run build -w sorocron-app
```

Connect Freighter on Testnet to sign. Hash URLs keep the build deployable to any static host, GitHub Pages included.
