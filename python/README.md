# SoroCron Python client

The package wraps `stellar-sdk`'s Soroban transaction and RPC primitives so
Python bots can read and operate the SoroCron registry without hand-encoding
every `ScVal`.

```bash
cd python
python -m venv .venv && . .venv/bin/activate
pip install -e '.[test]'
```

```python
from sorocron import SoroCron, Network, schedule, SoroCronError
from stellar_sdk import scval

cron = SoroCron(
    rpc_url="https://soroban-testnet.stellar.org",
    network=Network.TESTNET,
    secret_key="S...",  # load from a secret manager in production
    contract_id="C...",
)

job_id = cron.create(
    target="C...",
    function="increment",
    args=[scval.to_uint32(1)],
    schedule=schedule.interval(3600),
    fee_per_run=5_000_000,
    deposit=50_000_000,
)
cron.fund(job_id, 10_000_000)
print(cron.get_job(job_id), cron.is_due(job_id))
```

`args` are `stellar_sdk.scval` values, encoded as the target's own function
expects. All amounts are integer stroops. Reads can be used without a secret key;
writes require one. Contract error codes become `SoroCronError` with both the
stable numeric code and the named registry error.
