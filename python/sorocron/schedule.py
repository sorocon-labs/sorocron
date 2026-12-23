"""Schedule and argument helpers matching the TypeScript SDK."""

from dataclasses import dataclass


@dataclass(frozen=True)
class Schedule:
    tag: str
    values: tuple[int, ...] = ()

    def as_scval(self):
        return {self.tag: list(self.values)} if self.values else self.tag


class schedule:
    @staticmethod
    def interval(seconds: int) -> Schedule:
        if seconds <= 0:
            raise ValueError("interval must be positive")
        return Schedule("Interval")

    @staticmethod
    def daily(hour: int, minute: int) -> Schedule:
        if not 0 <= hour < 24 or not 0 <= minute < 60:
            raise ValueError("daily time is outside UTC bounds")
        return Schedule("Daily", (hour, minute))

    @staticmethod
    def weekly(weekday: int, hour: int, minute: int) -> Schedule:
        if not 0 <= weekday < 7 or not 0 <= hour < 24 or not 0 <= minute < 60:
            raise ValueError("weekly time is outside UTC bounds")
        return Schedule("Weekly", (weekday, hour, minute))
