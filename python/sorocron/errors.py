"""Stable registry error decoding."""

ERRORS = {
    1: "Paused", 2: "JobNotFound", 3: "InvalidInterval", 4: "InvalidFee",
    5: "InvalidAmount", 6: "ForbiddenTarget", 7: "JobNotDue",
    8: "InsufficientJobBalance", 9: "MaxRunsReached", 10: "ResolverRejected",
    11: "KeeperNotFound", 12: "InsufficientStake", 13: "KeeperUnbonding",
    14: "UnbondingNotStarted", 15: "UnbondingNotFinished", 16: "ExecutorNotSet",
    17: "ExecutorAlreadySet", 18: "NoPendingAdmin", 19: "JobPaused",
    20: "JobExpired", 21: "IntervalTooShort", 22: "TooManyArgs",
    23: "TargetFailed", 24: "InvalidBatchSize", 25: "LengthMismatch",
    26: "KeeperNotAllowed", 27: "NotAssignedKeeper", 28: "TargetHalted",
    29: "InvalidCalendar", 30: "InvalidSetting", 31: "TooManyKeepers",
    32: "AwaitingDependency", 33: "NoPendingUpgrade", 34: "UpgradeNotReady",
    35: "NoPendingOwner",
}


class SoroCronError(RuntimeError):
    """A registry rejection with a stable code and name."""

    def __init__(self, code: int | None, message: str):
        self.code = code
        self.name = ERRORS.get(code, "Unknown") if code is not None else "Unknown"
        super().__init__(f"{self.name} (#{code}): {message}" if code else message)


def error_from_message(message: str) -> SoroCronError:
    import re

    match = re.search(r"(?:Contract|Error)[^#]*#(\d+)", message)
    return SoroCronError(int(match.group(1)) if match else None, message)
