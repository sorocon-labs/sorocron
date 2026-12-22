# Deploying to mainnet

This runbook takes a SoroCron release to Stellar mainnet with verified code, a
multisig admin and parameters agreed in advance. Follow it on testnet first:
the commands are the same apart from `STELLAR_NETWORK`, so a testnet run
rehearses the real one.

> SoroCron has **not been audited** (see [security.md](../security.md)). Don't
> run this on mainnet until the audit in the prerequisites is done.

## What you end up with

- The registry, executor and TTL Guardian from one GitHub release, each
  checked against the release's `SHA256SUMS` before upload and again on
  chain afterwards.
- The executor connected to the registry, and the agreed parameters set.
- Admin handed to a multisig account with `propose_admin` / `accept_admin`.
  The deployer key has no powers left.
- `deployments/<network>.json` recording the addresses, admin and code hashes.

## Prerequisites

Agree on these and write them down in the deployment issue before you start.
Reviewers check the script's summary against that list before anyone types
the confirmation.

1. **An external audit** of the release being deployed, with findings fixed
   or accepted. Deploy the audited tag, nothing newer.
2. **A release.** Tagging `v*` makes the [release workflow](../../.github/workflows/release.yml)
   attach `sorocron_registry.wasm`, `sorocron_executor.wasm`,
   `sorocron_ttl_guardian.wasm` and `SHA256SUMS`.
3. **A multisig admin account**, for example 2 of 3 signers with the master
   key weighted 0. It needs XLM to pay for `accept_admin` and later admin
   transactions. See [Set up the multisig](#1-set-up-the-multisig).
4. **A deployer account** holding enough XLM for three uploads, three deploys
   and about ten contract calls (allow 50 XLM on mainnet). The deployer is
   admin only until the handover, then holds no role.
5. **An RPC provider.** Mainnet has no public default; set `STELLAR_RPC_URL`.
6. **The parameters:**

| Parameter | Flag | Default | Notes |
|---|---|---|---|
| Minimum stake | `--min-stake` | `100` XLM | What a keeper must stake to execute. `set_min_stake` changes it later |
| Unbonding period | `--unbonding-period` | `86400` s | Fixed at deploy time: the registry has no setter for it |
| Unbonding epoch | `--unbonding-epoch` | `0` s | Groups unbonding; at most 30 days |
| Upgrade delay | `--upgrade-delay` | contract default | v5+; at least unbonding period + epoch ([ADR-006](../adr/006-upgrade-timelock.md)) |
| Protocol fee | `--protocol-fee-bps` | `0` | At most 1000 (10%); needs `--treasury` above 0 |
| Treasury | `--treasury` | none | Account or contract receiving the protocol fee |
| Assigned windows | `--windows` | `0` s | At most a day; `0` is first come, first served ([ADR-004](../adr/004-assigned-keeper-windows.md)) |
| Admin | `--admin` | required | The multisig account |

The deploy script refuses values the registry would refuse, such as a fee
above 10%, a fee without a treasury, a window above a day or an upgrade delay
shorter than the unbonding time.

## Steps

### 1. Set up the multisig

Skip this if the admin account already exists. With the Stellar CLI, create
the account, add the signers and drop the master key:

```bash
stellar keys generate sorocron-admin --network mainnet   # fund it from an exchange or another account
ADMIN=$(stellar keys address sorocron-admin)
stellar tx new set-options --source sorocron-admin --network mainnet \
  --signer G_SIGNER_1 --signer-weight 1
stellar tx new set-options --source sorocron-admin --network mainnet \
  --signer G_SIGNER_2 --signer-weight 1
stellar tx new set-options --source sorocron-admin --network mainnet \
  --signer G_SIGNER_3 --signer-weight 1
stellar tx new set-options --source sorocron-admin --network mainnet \
  --master-weight 0 --low-threshold 2 --med-threshold 2 --high-threshold 2
```

Check it on an explorer: thresholds 2/2/2, three signers of weight 1, master
weight 0. Never set the master weight to 0 before the signers are added, or
the account is locked for good.

### 2. Download and check the release

```bash
TAG=v0.4.0   # the audited tag
mkdir -p release && cd release
for f in SHA256SUMS sorocron_registry.wasm sorocron_executor.wasm sorocron_ttl_guardian.wasm; do
  curl -fsSLO "https://github.com/sorocon-labs/sorocron/releases/download/$TAG/$f"
done
sha256sum -c SHA256SUMS
cd ..
```

Optionally rebuild from the tag (`git checkout $TAG && stellar contract build`)
and compare the hashes, to check the release matches the source.

### 3. Deploy

From the repository root, with the deployer key in the environment (not in a
file that could be committed):

```bash
export STELLAR_NETWORK=mainnet
export STELLAR_RPC_URL=https://your-rpc-provider
export STELLAR_SECRET_KEY=S...   # the deployer
npm ci
npm run deploy -w sorocron-keeper-bot -- \
  --wasm-dir "$PWD/release" \
  --admin "$ADMIN" \
  --min-stake 100 \
  --unbonding-period 86400 \
  --unbonding-epoch 86400 \
  --upgrade-delay 172800 \
  --protocol-fee-bps 250 --treasury G_TREASURY \
  --windows 30
```

On mainnet the script always runs in production mode; on testnet, add
`--production` to get the same flow. It:

1. Checks every WASM against `SHA256SUMS` and stops at the first mismatch,
   before sending anything.
2. Prints the network, deployer, admin, parameters and hashes, and waits for
   you to type `deploy mainnet`. Compare the summary with the agreed list.
3. Uploads the three verified WASMs, deploys the registry with the deployer
   as temporary admin, deploys the executor and connects it with
   `set_executor`, and deploys the TTL Guardian.
4. Sets the protocol fee, windows, unbonding epoch and upgrade delay.
5. Calls `propose_admin` with the multisig.
6. Prints the unsigned `accept_admin` transaction for the multisig.
7. Reads each contract's code back from the chain and checks its SHA-256
   against `SHA256SUMS`.
8. Writes `deployments/mainnet.json` with `pendingAdmin` set to the multisig.

Without a terminal (CI), `--confirm "deploy mainnet"` replaces the prompt.
Use it only for rehearsals.

### 4. Accept the admin role with the multisig

Pass the printed XDR to the signers. Each signs it, for example with
`stellar tx sign --sign-with-key <signer>` or Stellar Lab, and once it has
enough signatures one of them submits it with `stellar tx send`. The XDR
expires after a few minutes; if it does, build a fresh one with the SDK:

```ts
const cron = await SoroCron.connect({ network, publicKey: ADMIN });
const { xdr } = await cron.prepareAcceptAdmin();
```

For a rehearsal where the signer keys are at hand, `--accept-signer S...`
(repeatable) signs and submits it in the same run and checks the new admin.

Once it lands, edit `deployments/mainnet.json`: set `admin` to the multisig
and remove `pendingAdmin`.

### 5. Check the deployment

Anyone can run these. Each should match the agreed list.

```bash
REG=$(jq -r .registry deployments/mainnet.json)
stellar contract invoke --id $REG --network mainnet -- config         # admin, executor, min_stake, fee, windows, epoch
stellar contract invoke --id $REG --network mainnet -- pending_admin  # null
stellar contract invoke --id $REG --network mainnet -- version
stellar contract invoke --id $REG --network mainnet -- upgrade_delay  # v5+
for c in registry executor ttlGuardian; do
  id=$(jq -r .$c deployments/mainnet.json)
  stellar contract fetch --id $id --network mainnet --out-file $c.wasm
done
sha256sum registry.wasm executor.wasm ttlGuardian.wasm   # same as SHA256SUMS
```

- `config.admin` is the multisig, and `pending_admin` is empty.
- `config.executor` is the executor in `deployments/mainnet.json`.
- The deployer can no longer call admin functions: simulating
  `set_paused --paused true` with it as the source fails with an
  authorization error.
- The fetched code hashes match `SHA256SUMS` and `deployments/mainnet.json`.

### 6. Record it

Open a pull request with `deployments/mainnet.json`, linking the deployment
issue, the release and the transactions. Keepers and the CLI read the
registry from that file when `STELLAR_NETWORK=mainnet`. Keep the deployer
key offline afterwards; it has no role, but it can be useful as evidence of
who deployed.

## If something goes wrong

- **Hash mismatch before upload:** the files aren't the release's. Download
  them again; never edit `SHA256SUMS`.
- **Failure part way through:** nothing that holds funds has been opened yet
  (no keeper can stake before the parameters are final, and nobody knows the
  addresses). Start again from step 3; the half-made contracts are abandoned.
- **`accept_admin` never lands:** the deployer is still admin. Either get
  the signatures, or propose a corrected admin with `propose_admin` (it
  replaces the pending one), or withdraw it with `cancel_admin_proposal`.
- **Wrong parameter after handover:** the multisig changes it with the SDK's
  `prepare*` admin transactions. The unbonding period can't be changed: if
  it's wrong, redeploy before anyone stakes.

## Testnet rehearsal

Rehearsed on 2026-12-21 with the v0.3.0 release assets (registry interface
v4, so without `--upgrade-delay`), a fresh 2-of-3 multisig and
`--accept-signer` for two of its signers:

| Step | Result |
|---|---|
| Multisig setup (3 signers, master weight 0, thresholds 2) | [`1959ffa1…8bb0`](https://stellar.expert/explorer/testnet/tx/1959ffa147b5b5b84bb010d6ec21b08c0339a0106c36bcd63d3f19fa7a988bb0) |
| Registry | [`CCDEW5LF…SAPPH`](https://stellar.expert/explorer/testnet/contract/CCDEW5LFHZOPMMYW32JDISTDQTOWBOLOETS62Y6HCM2AD7FGWACSAPPH) |
| Executor | [`CATS3WFD…UEQ5F`](https://stellar.expert/explorer/testnet/contract/CATS3WFDUC2T3YEMA3GFNXZEMNBKE4W7C3SSOGUPXFR4QIYAU5TUEQ5F) |
| TTL Guardian | [`CDVJ6U7B…7MDKI`](https://stellar.expert/explorer/testnet/contract/CDVJ6U7BITBJGFFO2YC4WVZKI7OFGNA27PIN7KG2TSEIMZHPENT7MDKI) |
| `propose_admin` (deployer) | [`0a407c3c…1812`](https://stellar.expert/explorer/testnet/tx/0a407c3c85af2ca6697e967ecbd7076dc1f2cdd8f1fdfecf1dd6a4aa6d331812) |
| `accept_admin` (multisig, 2 signatures) | [`a53ae7be…3cc6`](https://stellar.expert/explorer/testnet/tx/a53ae7be31c9cf01c098e4f86ef82bba38180139b9f1630215e0acc080143cc6) |

Afterwards `config()` showed the multisig
(`GAMLSCGUMXDMOK3DN4Z5CR7ZTJ6EIDVXDFYVNRWMJ6Z7ETQPL5FCTF6J`) as admin, a
100 XLM minimum stake, a one-day unbonding period and epoch, a 250 bps
protocol fee, 30-second windows and the executor above. The code read back
from each contract hashed to the release's `SHA256SUMS`:

```text
d9b2492be72e1d23b01b8b3b9fdd79b2a11ad001de2d4331089f0aba833097e6  sorocron_registry.wasm
94d1cdc1ff4fcf33dd80cf375d0835665d9f49f14ea9be4e7e5e18f977a1e75e  sorocron_executor.wasm
589f4bd01c5b359641facab2bb42729b89edbb36d5aeec6efc12c1ee343bf39b  sorocron_ttl_guardian.wasm
```

Testnet resets from time to time, so these links may stop working; rehearse
again before every mainnet deployment.
