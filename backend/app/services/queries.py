"""Shared filter model + helpers. All analytics start from rows fetched here (real DB records)."""
from dataclasses import dataclass
from datetime import datetime, timedelta, timezone
from typing import Optional

from .. import clock
from ..db import rows
from ..errors import ApiError


@dataclass
class Filters:
    date_from: Optional[str] = None
    date_to: Optional[str] = None
    mode: Optional[str] = None
    vehicle_type: Optional[str] = None
    bp: Optional[int] = None
    vin: Optional[str] = None
    station: Optional[str] = None
    session_id: Optional[int] = None
    status: Optional[str] = None
    tz: int = 0  # client UTC offset in minutes (east positive) – only used for day bucketing


def _bound(v: Optional[str], end: bool) -> Optional[str]:
    if not v:
        return None
    try:
        if len(v) == 10:  # plain date → UTC day boundary
            d = datetime.fromisoformat(v).replace(tzinfo=timezone.utc)
            return clock.iso(d + timedelta(days=1) if end else d)
        return clock.iso(clock.parse(v))
    except ValueError:
        raise ApiError(422, "BAD_DATE", f"Invalid date filter: {v}")


def swap_where(f: Filters, include_open=False, alias="s"):
    a = alias + "."
    c, p = [], []
    if include_open:
        c.append("1=1")
    else:
        c.append(f"{a}status IN ('SUCCESS','FAILED')")
    lo, hi = _bound(f.date_from, False), _bound(f.date_to, True)
    if lo:
        c.append(f"{a}start_ts >= ?"); p.append(lo)
    if hi:
        c.append(f"{a}start_ts < ?"); p.append(hi)
    for col, val in (("swap_mode", f.mode), ("vehicle_type", f.vehicle_type), ("bp_config", f.bp),
                     ("vin", f.vin.strip().upper() if f.vin else None), ("session_id", f.session_id)):
        if val not in (None, ""):
            c.append(f"{a}{col} = ?"); p.append(val)
    if f.station:
        c.append(f"{a}station = ?"); p.append(f.station)
    if f.status:
        c.append(f"{a}status = ?"); p.append(f.status.upper())
    return " AND ".join(c), p


def fetch_swaps(conn, f: Filters, include_open=False):
    where, params = swap_where(f, include_open)
    return rows(conn, f"SELECT s.* FROM swaps s WHERE {where} ORDER BY s.start_ts", params)


def day_key(ts: str, tz_min: int) -> str:
    return (clock.parse(ts) + timedelta(minutes=tz_min)).strftime("%Y-%m-%d")


def hour_key(ts: str, tz_min: int) -> int:
    return (clock.parse(ts) + timedelta(minutes=tz_min)).hour


def pct(n, d):
    return round(100.0 * n / d, 1) if d else None


def avg(vals):
    vals = [v for v in vals if v is not None]
    return round(sum(vals) / len(vals), 1) if vals else None


def percentile(vals, q):
    vals = sorted(v for v in vals if v is not None)
    if not vals:
        return None
    k = (len(vals) - 1) * q
    f, c = int(k), min(int(k) + 1, len(vals) - 1)
    return round(vals[f] + (vals[c] - vals[f]) * (k - f), 1)


def norm_reason(s: Optional[str]) -> str:
    return " ".join((s or "").lower().split())


def group_stats(items):
    n = len(items)
    ok = sum(1 for i in items if i["status"] == "SUCCESS")
    return {"attempts": n, "successes": ok, "failures": n - ok, "success_rate": pct(ok, n),
            "failure_rate": pct(n - ok, n), "avg_duration_sec": avg([i["duration_sec"] for i in items])}
