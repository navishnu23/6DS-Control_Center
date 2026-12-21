"""Vehicle performance, failure intelligence and station analytics (all derived from DB rows)."""
from collections import Counter, defaultdict
from typing import Optional

from .. import clock
from ..db import get_settings, rows
from ..errors import ApiError
from . import swaps as sw
from .queries import Filters, avg, day_key, fetch_swaps, group_stats, norm_reason, pct

CAT_LABEL = {"PURPOSEFUL": "Purposeful Failure", "UNEXPECTED_TECHNICAL": "Unexpected Technical Failure",
             "HARDWARE": "Hardware Failure", "COMMUNICATION": "Communication Failure",
             "OPERATIONAL": "Operational Failure", "OTHER": "Other"}


def _consecutive_failures(items) -> int:
    best = cur = 0
    for r in sorted(items, key=lambda x: x["start_ts"]):
        cur = cur + 1 if r["status"] == "FAILED" else 0
        best = max(best, cur)
    return best


def _repeated_reasons(items, threshold):
    c = Counter()
    label = {}
    for r in items:
        if r["status"] == "FAILED":
            k = norm_reason(r["failure_reason"])
            c[k] += 1
            label.setdefault(k, r["failure_reason"])
    return [{"reason": label[k], "count": n} for k, n in c.most_common() if n >= threshold]


def _vehicle_profile(vin, items, fleet_avg, th):
    g = group_stats(items)
    modes = {m: group_stats([i for i in items if i["swap_mode"] == m]) for m in ("ONLINE", "OFFLINE")}
    reasons = Counter(norm_reason(i["failure_reason"]) for i in items if i["status"] == "FAILED")
    lab = {norm_reason(i["failure_reason"]): i["failure_reason"] for i in items if i["status"] == "FAILED"}
    flags = []
    rep = _repeated_reasons(items, th)
    if rep:
        flags.append({"type": "RECURRING_FAILURE", "message":
                      f"Failure reason '{rep[0]['reason']}' recorded {rep[0]['count']} times."})
    cf = _consecutive_failures(items)
    if cf >= th:
        flags.append({"type": "CONSECUTIVE_FAILURES", "message": f"{cf} consecutive failed attempts."})
    if g["attempts"] >= 4 and g["failure_rate"] is not None and g["failure_rate"] >= 50:
        flags.append({"type": "HIGH_FAILURE_RATE", "message": f"Failure rate {g['failure_rate']}% over {g['attempts']} attempts."})
    if g["attempts"] >= 3 and g["successes"] == 0:
        flags.append({"type": "NO_SUCCESS", "message": "No successful swap recorded."})
    if fleet_avg and g["avg_duration_sec"] and g["attempts"] >= 3 and g["avg_duration_sec"] > 1.5 * fleet_avg:
        flags.append({"type": "SLOW_VEHICLE", "message":
                      f"Average duration {g['avg_duration_sec']} s is >1.5× the overall average ({fleet_avg} s)."})
    last = max((i["start_ts"] for i in items), default=None)
    return {"vin": vin, **g, "online": modes["ONLINE"], "offline": modes["OFFLINE"], "last_swap_at": last,
            "repeated_failure_reasons": [{"reason": lab[k], "count": n} for k, n in reasons.most_common() if n >= 2],
            "flags": flags}


def vehicle_performance(conn, f: Filters):
    data = fetch_swaps(conn, f)
    th = get_settings(conn)["repeat_failure_threshold"]
    by = defaultdict(list)
    for r in data:
        by[r["vin"]].append(r)
    fleet_avg = avg([r["duration_sec"] for r in data])
    reg = {v["vin"]: v for v in rows(conn, "SELECT * FROM vehicles")}
    out = []
    for vin in sorted(set(by) | set(reg)):
        p = _vehicle_profile(vin, by.get(vin, []), fleet_avg, th)
        v = reg.get(vin)
        p.update({"label": v and v["label"], "vehicle_type": v and v["vehicle_type"], "registered": bool(v)})
        out.append(p)
    return {"items": out, "fleet_avg_duration_sec": fleet_avg, "server_now": clock.now_iso()}


def vehicle_history(conn, vin: str, f: Filters):
    f.vin = vin
    if not rows(conn, "SELECT 1 FROM vehicles WHERE vin=?", (vin,)) and not fetch_swaps(conn, f, True):
        raise ApiError(404, "VEHICLE_NOT_FOUND", f"No records for {vin}")
    items = fetch_swaps(conn, f, include_open=True)
    final = [i for i in items if i["status"] in ("SUCCESS", "FAILED")]
    th = get_settings(conn)["repeat_failure_threshold"]
    prof = _vehicle_profile(vin, final, avg([r["duration_sec"] for r in fetch_swaps(conn, Filters())]), th)
    return {"profile": prof, "history": list(reversed(items)), "state": (sw.vehicle_states(conn, vin) or [None])[0]}


# ------------------------------------------------------------------- failures
def failure_intelligence(conn, f: Filters):
    th = get_settings(conn)["repeat_failure_threshold"]
    data = fetch_swaps(conn, f)
    fails = [r for r in data if r["status"] == "FAILED"]
    n, nf = len(data), len(fails)

    freq = Counter(); lab = {}
    for r in fails:
        k = norm_reason(r["failure_reason"]); freq[k] += 1; lab.setdefault(k, r["failure_reason"])
    cats = Counter(r["failure_category"] for r in fails)
    codes = Counter((r["error_code"] or "").strip().upper() for r in fails if (r["error_code"] or "").strip())

    def seg(key, vals=None):
        g = defaultdict(list)
        for r in data:
            g[r[key]].append(r)
        return [{"key": k, **group_stats(v)} for k, v in sorted(g.items(), key=lambda kv: str(kv[0]))]

    by_vin = defaultdict(list)
    for r in data:
        by_vin[r["vin"]].append(r)
    vin_cmp = sorted(({"vin": v, **group_stats(i)} for v, i in by_vin.items()),
                     key=lambda x: (-x["failures"], x["vin"]))

    # repeated patterns
    patterns = []
    for vin, items in by_vin.items():
        for rr in _repeated_reasons(items, th):
            patterns.append({"scope": "VIN", "subject": vin, "pattern": rr["reason"], "count": rr["count"],
                             "message": f"{vin}: '{rr['reason']}' failed {rr['count']} times."})
        cf = _consecutive_failures(items)
        if cf >= th:
            patterns.append({"scope": "VIN", "subject": vin, "pattern": "consecutive failures", "count": cf,
                             "message": f"{vin}: {cf} consecutive failed attempts."})
    for k, c in freq.items():
        if c >= th:
            patterns.append({"scope": "ALL", "subject": "all vehicles", "pattern": lab[k], "count": c,
                             "message": f"'{lab[k]}' recorded {c} times across "
                                        f"{len({r['vin'] for r in fails if norm_reason(r['failure_reason']) == k})} vehicle(s)."})
    for code, c in codes.items():
        if c >= th:
            patterns.append({"scope": "ERROR_CODE", "subject": code, "pattern": code, "count": c,
                             "message": f"Error code {code} appeared {c} times."})
    patterns.sort(key=lambda p: -p["count"])

    daily = defaultdict(list)
    for r in data:
        daily[day_key(r["start_ts"], f.tz)].append(r)
    trend = [{"date": d, "attempts": len(v), "failures": sum(1 for r in v if r["status"] == "FAILED"),
              "failure_rate": pct(sum(1 for r in v if r["status"] == "FAILED"), len(v))} for d, v in sorted(daily.items())]

    unexpected = [r for r in fails if r["failure_category"] == "UNEXPECTED_TECHNICAL"]
    return {
        "totals": {"attempts": n, "failures": nf, "failure_rate": pct(nf, n),
                   "purposeful": cats.get("PURPOSEFUL", 0), "unexpected": len(unexpected)},
        "frequency": [{"reason": lab[k], "count": c, "share": pct(c, nf)} for k, c in freq.most_common(15)],
        "categories": [{"category": k, "label": CAT_LABEL.get(k, k), "count": c, "share": pct(c, nf)}
                       for k, c in cats.most_common()],
        "error_codes": [{"code": k, "count": c, "share": pct(c, nf)} for k, c in codes.most_common(15)],
        "by_vehicle": vin_cmp, "by_mode": seg("swap_mode"), "by_bp": seg("bp_config"),
        "by_type": seg("vehicle_type"), "trend": trend, "repeated_patterns": patterns,
        "unexpected_failures": [{k: r[k] for k in ("txn_id", "vin", "start_ts", "failure_reason", "error_code",
                                                  "swap_mode", "bp_config", "station")} for r in reversed(unexpected)][:50],
        "observations": _observations(data, fails, cats, codes, by_vin, th),
        "disclaimer": "Observations are statistical prompts for engineering review. They are not root causes.",
        "server_now": clock.now_iso(),
    }


def _observations(data, fails, cats, codes, by_vin, th):
    obs = []
    nf = len(fails)

    def add(title, detail, basis):
        obs.append({"title": title, "detail": detail, "basis": basis})
    names = {"swap_mode": lambda k: k.title(), "bp_config": lambda k: f"{k} BP", "vehicle_type": lambda k: k.title()}
    for key, label in (("swap_mode", "mode"), ("bp_config", "BP configuration"), ("vehicle_type", "vehicle type")):
        g = defaultdict(list)
        for r in data:
            g[r[key]].append(r)
        stats = {k: group_stats(v) for k, v in g.items() if len(v) >= 5}
        if len(stats) >= 2:
            hi = max(stats, key=lambda k: stats[k]["failure_rate"])
            lo = min(stats, key=lambda k: stats[k]["failure_rate"])
            if stats[hi]["failure_rate"] - stats[lo]["failure_rate"] >= 15:
                add(f"Failure rate differs by {label}",
                    f"{names[key](hi)} shows a failure rate of {stats[hi]['failure_rate']}% "
                    f"(n={stats[hi]['attempts']}) versus {names[key](lo)} at {stats[lo]['failure_rate']}% "
                    f"(n={stats[lo]['attempts']}). Possibly worth reviewing test conditions for this split; "
                    "sample sizes are small and no cause is implied.", {"split": label})
    if nf >= 3 and codes:
        code, c = codes.most_common(1)[0]
        if c >= 3 and c / nf >= 0.4:
            add("One error code dominates failures",
                f"Error code {code} accounts for {c} of {nf} failures ({pct(c, nf)}%). Worth reviewing the "
                "associated logs; this does not by itself identify a cause.", {"error_code": code})
    if nf >= 3:
        vin, items = max(by_vin.items(), key=lambda kv: sum(1 for r in kv[1] if r["status"] == "FAILED"))
        vf = sum(1 for r in items if r["status"] == "FAILED")
        if vf >= 3 and vf / nf >= 0.5:
            add("Failures concentrated on one vehicle",
                f"{vin} accounts for {vf} of {nf} failures ({pct(vf, nf)}%). This may indicate a vehicle-specific "
                "condition or test-procedure factor; review before generalising.", {"vin": vin})
    st = defaultdict(list)
    for r in data:
        if r["station"]:
            st[r["station"]].append(r)
    ranked = sorted(((k, group_stats(v)) for k, v in st.items() if len(v) >= 5), key=lambda kv: -kv[1]["failure_rate"])
    if ranked and ranked[0][1]["failure_rate"] >= 40:
        add("Elevated failure rate at a station",
            f"Station '{ranked[0][0]}' shows {ranked[0][1]['failure_rate']}% failures (n={ranked[0][1]['attempts']}). "
            "Possible station-related factor worth reviewing.", {"station": ranked[0][0]})
    if cats.get("UNEXPECTED_TECHNICAL"):
        add("Unexpected technical failures present",
            f"{cats['UNEXPECTED_TECHNICAL']} failure(s) were classified as unexpected technical failures and are "
            "listed below for review.", {})
    ordered = sorted(data, key=lambda r: r["start_ts"])
    if len(ordered) >= 12:
        half = len(ordered) // 2
        a, b = ordered[:half], ordered[half:]
        ra = pct(sum(1 for r in a if r["status"] == "FAILED"), len(a))
        rb = pct(sum(1 for r in b if r["status"] == "FAILED"), len(b))
        if rb - ra >= 15:
            add("Failure rate rising over time",
                f"Failure rate in the later half of the selected period is {rb}% versus {ra}% in the earlier half. "
                "Consider whether test conditions or configuration changed.", {})
    return obs


# --------------------------------------------------------------------- stations
def station_analytics(conn, f: Filters, compare: Optional[list[str]] = None):
    th = get_settings(conn)["repeat_failure_threshold"]
    data = fetch_swaps(conn, f)
    by = defaultdict(list)
    for r in data:
        by[r["station"] or "(unassigned)"].append(r)
    items = []
    for name, v in sorted(by.items()):
        g = group_stats(v)
        rep = [x for x in _repeated_reasons(v, max(2, th - 1))]
        items.append({"station": name, **g,
                      "online": group_stats([i for i in v if i["swap_mode"] == "ONLINE"]),
                      "offline": group_stats([i for i in v if i["swap_mode"] == "OFFLINE"]),
                      "repeated_issues": rep,
                      "vehicles": len({i["vin"] for i in v})})
    sel = None
    if compare:
        want = set(compare)
        sel = [i for i in items if i["station"] in want]
    return {"items": items, "compare": sel, "assigned_swaps": sum(len(v) for k, v in by.items() if k != "(unassigned)"),
            "unassigned_swaps": len(by.get("(unassigned)", [])), "server_now": clock.now_iso()}
