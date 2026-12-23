# Module: app

Label: `module:app`

The web dashboard: browse jobs, schedule and manage your own with [Varial, formerly Freighter](https://varialwallet.com), xBull, Albedo or Lobstr, and stake as a keeper.

## Paths

| Path | What it holds |
|---|---|
| `app/src/router.tsx` | Hash router: overview, jobs, job detail, my jobs, new job, keeper, registry |
| `app/src/pages/*.tsx` | One component per route (`Overview`, `Jobs`, `JobDetail`, `NewJob`, `Keeper`, `Registry`), and `EditJob`, the dialog that changes a job in place |
| `app/src/pages/jobForm.tsx` | Schedule, fee, limit and keeper-allowlist fields and checks shared by New Job and Edit |
| `app/src/components/*.tsx` | `JobTable`, `Modal`, `Select`, `DatePicker`, `UpgradeBanner`, shared UI in `ui.tsx` |
| `app/src/modals/index.tsx` | `ConnectModal`, `AmountModal` (any one-amount transaction), `TransferModal`, `ConfirmModal` |
| `app/src/state/network.tsx` | Which network the dashboard reads: testnet or a local network, from `?network=` or the selector |
| `app/src/state/wallet.tsx` | Wallet connection through Stellar Wallets Kit (`wallet-kit.ts`), and a warning while the wallet is on another network |
| `app/src/state/registry.tsx` | `RegistryProvider` and `useRegistry`: the SDK client and registry config for the whole app |
| `app/src/**/*.test.tsx`, `app/src/test/fixtures.ts` | Vitest and Testing Library tests, including `axe-core` accessibility checks |

## Run and test

```bash
npm ci
npm run dev                 # http://localhost:5173, reads the testnet registry
npm test -w sorocron-app
npm run build -w sorocron-app
```

Connect a wallet on Testnet to sign. Hash URLs keep the build deployable to any static host, GitHub Pages included.

## Networks

The selector at the foot of the sidebar (in **More** on phones) switches between testnet and a local network such as `docker run -p 8000:8000 stellar/quickstart --local`, and reloads the registry's data. It sets `?network=local` in the address, so a link opens on the same network. On a local network the dashboard uses the contracts `STELLAR_NETWORK=local npm run deploy` wrote to `deployments/local.json`; restart `npm run dev` after deploying. Two more parameters point it at another deployment:

| Parameter | Example | Effect |
|---|---|---|
| `network` | `local` | `testnet` (the default) or `local` |
| `registry` | `C…` | Read this registry instead of the network's |
| `rpc` | `http://localhost:8000/rpc` | Use this RPC server |

To sign on a local network, add it to Freighter as a custom network with RPC `http://localhost:8000/rpc` and the passphrase `Standalone Network ; February 2017`. While Freighter is on a different network from the dashboard, a banner says so.
