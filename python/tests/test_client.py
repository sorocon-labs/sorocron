from sorocron import SoroCronError, error_from_message, schedule


def test_registry_error_is_named():
    error = error_from_message("simulation failed: Error(Contract, #8)")
    assert error.code == 8
    assert error.name == "InsufficientJobBalance"


def test_schedule_helpers_validate_bounds():
    assert schedule.interval(60).tag == "Interval"
    assert schedule.daily(9, 30).values == (9, 30)
    try:
        schedule.weekly(7, 0, 0)
    except ValueError:
        pass
    else:
        raise AssertionError("invalid weekday accepted")
