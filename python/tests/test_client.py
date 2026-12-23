import pytest
from stellar_sdk import Address, scval

from sorocron import SoroCronError, error_from_message, schedule
from sorocron.client import Network, SoroCron, _decode, job_update_scval

REGISTRY = "CDQPGH3YKV22VYFCZ4WUSOWFBM26PZDCTATCNBRUKLOUYAIJWDCQ6PE4"
OWNER = "GA3MGO7TF2Y4KIUEMD7CHD4KMHLVOF5WF7R2UBI4LTPVAG7KSDNVNF53"


def test_registry_error_is_named():
    error = error_from_message("simulation failed: Error(Contract, #8)")
    assert isinstance(error, SoroCronError)
    assert error.code == 8
    assert error.name == "InsufficientJobBalance"


def test_schedule_helpers_validate_bounds():
    assert schedule.interval(60).seconds == 60
    assert schedule.daily(9, 30).values == (9, 30)
    assert schedule.monthly(31, 0, 0).tag == "Monthly"
    for bad in (
        lambda: schedule.interval(0),
        lambda: schedule.daily(24, 0),
        lambda: schedule.weekly(7, 0, 0),
        lambda: schedule.monthly(0, 0, 0),
    ):
        with pytest.raises(ValueError):
            bad()


def test_job_settings_are_encoded_as_the_registry_struct():
    value = job_update_scval(
        "increment", [scval.to_uint32(1)], schedule.interval(3600), 5, keepers=[OWNER], after=7
    )
    fields = scval.from_struct(value)
    # A Soroban struct is a map sorted by field name.
    assert list(fields) == sorted(fields)
    assert set(fields) == {
        "after", "args", "end_at", "fee_per_run", "function", "interval",
        "keepers", "max_fee_per_run", "max_runs", "resolver", "schedule",
    }
    assert fields["interval"] == scval.to_uint64(3600)
    assert fields["schedule"] == scval.to_enum("Interval", None)
    assert fields["resolver"] == scval.to_void()
    assert fields["after"] == scval.to_uint64(7)

    daily = scval.from_struct(job_update_scval("f", [], schedule.daily(9, 30), 5))
    assert daily["interval"] == scval.to_uint64(0)
    assert daily["schedule"] == scval.to_vec(
        [scval.to_symbol("Daily"), scval.to_uint32(9), scval.to_uint32(30)]
    )


def test_results_are_decoded_with_addresses_as_strings():
    native = scval.to_native(scval.to_struct({"id": scval.to_uint64(3), "owner": scval.to_address(OWNER)}))
    assert _decode(native) == {"id": 3, "owner": OWNER}
    assert _decode([Address(REGISTRY)]) == [REGISTRY]


def test_writes_need_a_key():
    cron = SoroCron("http://localhost:1", Network.LOCAL, REGISTRY)
    with pytest.raises(ValueError, match="secret key"):
        cron.fund(1, 10)
