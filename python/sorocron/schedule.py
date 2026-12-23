"""When a job runs, matching the TypeScript SDK's `schedule` helpers."""

from dataclasses import dataclass

from stellar_sdk import scval, xdr


@dataclass(frozen=True)
class Schedule:
    tag: str
    values: tuple[int, ...] = ()
    #: Seconds between runs; 0 for calendar schedules, as the registry expects.
    seconds: int = 0

    def to_scval(self) -> xdr.SCVal:
        values = [scval.to_uint32(v) for v in self.values]
        return scval.to_enum(self.tag, values or None)


def _check_time(hour: int, minute: int) -> None:
    if not 0 <= hour < 24 or not 0 <= minute < 60:
        raise ValueError("time is outside 00:00 to 23:59 UTC")


class schedule:
    """Builds a :class:`Schedule`. Calendar times are UTC."""

    @staticmethod
    def interval(seconds: int) -> Schedule:
        if seconds <= 0:
            raise ValueError("interval must be positive")
        return Schedule("Interval", seconds=seconds)

    @staticmethod
    def daily(hour: int, minute: int) -> Schedule:
        _check_time(hour, minute)
        return Schedule("Daily", (hour, minute))

    @staticmethod
    def weekly(weekday: int, hour: int, minute: int) -> Schedule:
        """`weekday` 0 is Monday."""
        if not 0 <= weekday < 7:
            raise ValueError("weekday must be 0 (Monday) to 6 (Sunday)")
        _check_time(hour, minute)
        return Schedule("Weekly", (weekday, hour, minute))

    @staticmethod
    def monthly(day: int, hour: int, minute: int) -> Schedule:
        """Days past the end of a month run on its last day. Needs registry v8."""
        if not 1 <= day <= 31:
            raise ValueError("day must be 1 to 31")
        _check_time(hour, minute)
        return Schedule("Monthly", (day, hour, minute))
