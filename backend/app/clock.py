"""Single authoritative time source (server UTC). Offset hook exists for tests only."""
from datetime import datetime, timedelta, timezone

UTC = timezone.utc
_offset = timedelta(0)


def now() -> datetime:
    return datetime.now(UTC) + _offset


def set_test_offset(seconds: float) -> None:
    global _offset
    _offset = timedelta(seconds=seconds)


def advance_test_clock(seconds: float) -> None:
    global _offset
    _offset += timedelta(seconds=seconds)


def iso(dt: datetime) -> str:
    dt = dt.astimezone(UTC)
    return dt.strftime("%Y-%m-%dT%H:%M:%S.") + f"{dt.microsecond // 1000:03d}Z"


def now_iso() -> str:
    return iso(now())


def parse(s: str) -> datetime:
    dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
    if dt.tzinfo is None:
        dt = dt.replace(tzinfo=UTC)
    return dt.astimezone(UTC)
