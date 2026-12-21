from collections import Counter, defaultdict

from .. import clock
from ..db import get_settings, one, rows
from . import compare as cmp
from . import swaps as sw
from .queries import Filters, avg, day_key, fetch_swaps, group_stats, hour_key, pct, percentile


def overview(conn, f: Filters) -> dict:
    data = fetch_swaps(conn, f)
    n = len(data)
    ok = sum(1 for r in data if r["status"] == "SUCCESS")
    failed = n - ok
    states = sw.vehicle_states(conn)
    live = [s for s in states if s["active"]]
    active = sum(1 for s in live if s["status"] == "IN_PROGRESS")
    cooldown = sum(1 for s in live if s["cooldown_active"] and s["status"] != "IN_PROGRESS")
    available = sum(1 for s in live if s["status"] == "AVAILABLE")
    cat = Counter(r["failure_category"] for r in data if r["status"] == "FAILED")
    open_n = one(conn, "SELECT COUNT(*) n FROM swaps WHERE status IN ('IN_PROGRESS','AWAITING_RESULT')")["n"]

    cnc = one(conn, "SELECT COUNT(*) n FROM cnc_records")["n"]
    cs = cmp.run_comparison(conn, date_from=f.date_from, date_to=f.date_to)["summary"]

    kpis = {
        "total_attempts": n, "successful": ok, "failed": failed,
        "success_rate": pct(ok, n), "failure_rate": pct(failed, n),
        "active_vehicles": active, "available_vehicles": available, "vehicles_in_cooldown": cooldown,
        "registered_vehicles": len(states), "open_swaps": open_n,
        "fleet_swaps": sum(1 for r in data if r["vehicle_type"] == "FLEET"),
        "retail_swaps": sum(1 for r in data if r["vehicle_type"] == "RETAIL"),
        "online_swaps": sum(1 for r in data if r["swap_mode"] == "ONLINE"),
        "offline_swaps": sum(1 for r in data if r["swap_mode"] == "OFFLINE"),
        "bp1": sum(1 for r in data if r["bp_config"] == 1), "bp2": sum(1 for r in data if r["bp_config"] == 2),
        "bp3": sum(1 for r in data if r["bp_config"] == 3),
        "avg_duration_sec": avg([r["duration_sec"] for r in data]),
        "purposeful_failures": cat.get("PURPOSEFUL", 0),
        "unexpected_failures": cat.get("UNEXPECTED_TECHNICAL", 0),
        "cnc_total": cnc, "cnc_matched": cs["matched"], "cnc_mismatches": cs["mismatch"],
    }
    daily = defaultdict(list)
    for r in data:
        daily[day_key(r["start_ts"], f.tz)].append(r)
    trend = [{"date": d, **group_stats(v), "success": sum(1 for r in v if r["status"] == "SUCCESS"),
              "failed": sum(1 for r in v if r["status"] == "FAILED")} for d, v in sorted(daily.items())]
    return {"kpis": kpis, "trend": trend, "server_now": clock.now_iso(),
            "failure_categories": [{"category": k, "count": v} for k, v in cat.most_common()],
            "bp_distribution": [{"name": f"{b} BP", "value": kpis[f"bp{b}"]} for b in (1, 2, 3)],
            "recent": rows(conn, "SELECT txn_id,vin,swap_mode,bp_config,status,start_ts,end_ts,duration_sec,"
                                 "failure_reason FROM swaps ORDER BY start_ts DESC LIMIT 8")}


def engineering(conn, f: Filters) -> dict:
    data = fetch_swaps(conn, f)
    durs = [r["duration_sec"] for r in data]
    buckets = [(0, 60), (60, 120), (120, 180), (180, 300), (300, 420), (420, 600), (600, 900), (900, 10**9)]
    hist = []
    for lo, hi in buckets:
        label = f"{lo // 60}–{hi // 60} min" if hi < 10**9 else f"{lo // 60}+ min"
        hist.append({"bucket": label, "count": sum(1 for d in durs if lo <= d < hi)})
    daily = defaultdict(list)
    hourly = defaultdict(list)
    for r in data:
        daily[day_key(r["start_ts"], f.tz)].append(r)
        hourly[hour_key(r["start_ts"], f.tz)].append(r)

    def split(key):
        g = defaultdict(list)
        for r in data:
            g[r[key]].append(r)
        return [{"key": k, **group_stats(v)} for k, v in sorted(g.items(), key=lambda kv: str(kv[0]))]
    return {
        "summary": {**group_stats(data), "min_duration_sec": min(durs) if durs else None,
                    "max_duration_sec": max(durs) if durs else None,
                    "p50_duration_sec": percentile(durs, .5), "p90_duration_sec": percentile(durs, .9)},
        "daily": [{"date": d, **group_stats(v)} for d, v in sorted(daily.items())],
        "hourly": [{"hour": h, **group_stats(hourly[h])} for h in sorted(hourly)],
        "duration_histogram": hist,
        "by_mode": split("swap_mode"), "by_type": split("vehicle_type"), "by_bp": split("bp_config"),
        "server_now": clock.now_iso(),
    }
