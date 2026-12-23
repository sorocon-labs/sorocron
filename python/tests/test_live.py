"""Against a local network with SoroCron deployed, as in CI's end-to-end job."""

import json
import os
import urllib.request

import pytest
from stellar_sdk import Keypair, scval

from sorocron import Network, SoroCron, SoroCronError, schedule

DEPLOYMENT = os.environ.get("SOROCRON_DEPLOYMENT")
pytestmark = pytest.mark.skipif(not DEPLOYMENT, reason="SOROCRON_DEPLOYMENT is not set")


def test_create_fund_read_update_and_cancel():
    with open(DEPLOYMENT) as f:
        deployment = json.load(f)
    owner = Keypair.random()
    urllib.request.urlopen(f"http://localhost:8000/friendbot?addr={owner.public_key}").read()
    cron = SoroCron(
        "http://localhost:8000/rpc", Network.LOCAL, deployment["registry"], owner.secret
    )

    call = ("increment", [scval.to_uint32(1)])
    job_id = cron.create(
        deployment["counter"], *call, schedule.interval(86_400), fee_per_run=1_000_000, deposit=5_000_000
    )
    job = cron.get_job(job_id)
    assert job["owner"] == owner.public_key
    assert job["target"] == deployment["counter"]
    assert job["balance"] == 5_000_000
    assert cron.is_due(job_id) is True
    assert cron.fund(job_id, 1_000_000) == 6_000_000

    cron.update(job_id, *call, schedule.daily(9, 30), 2_000_000, max_runs=3)
    job = cron.get_job(job_id)
    assert (job["fee_per_run"], job["max_runs"], job["schedule"]) == (2_000_000, 3, ["Daily", 9, 30])
    assert cron.is_due(job_id) in (True, False)

    assert cron.cancel(job_id) == 6_000_000
    assert cron.get_job(job_id) is None
    with pytest.raises(SoroCronError) as error:
        cron.fund(job_id, 1)
    assert error.value.name == "JobNotFound"
