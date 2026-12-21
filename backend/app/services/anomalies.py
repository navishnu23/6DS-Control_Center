"""Engineering alerts. These are *detections for review*, never confirmed faults."""
from collections import Counter, defaultdict
from statistics import median

from .. import clock, config
from ..db import get_settings, rows
from ..models import VIN_STRICT_RE
from . import compare as cmp
from .queries import norm_reason

DISCLAIMER = "Detected anomaly for engineering review – not a confirmed technical fault."


def detect(conn) -> dict:
    st = get_settings(conn)
    now = clock.now()
    alerts = []

    def add(sev, typ, title, detail, **ref):
        alerts.append({"severity": sev, "type": typ, "title": title, "detail": detail, "refs": ref,
                       "note": DISCLAIMER})

    swaps = rows(conn, "SELECT * FROM swaps WHERE status <> 'VOIDED' ORDER BY start_ts")
    final = [s for s in swaps if s["status"] in ("SUCCESS", "FAILED")]

    # long / short durations
    durs = [s["duration_sec"] for s in final]
    med = median(durs) if len(durs) >= 8 else None
    for s in final:
        d = s["duration_sec"]
        if d > st["long_swap_sec"] or (med and d > max(3 * med, 120) and d > 0):
            add("warning", "LONG_DURATION", f"Unusually long swap: {s['vin']}",
                f"{s['txn_id']} took {round(d)} s (threshold {st['long_swap_sec']} s"
                + (f", median {round(med)} s" if med else "") + ").", txn_id=s["txn_id"], vin=s["vin"])
        elif d < st["short_swap_sec"]:
            add("info", "SHORT_DURATION", f"Unusually short swap: {s['vin']}",
                f"{s['txn_id']} lasted only {round(d)} s (minimum expected {st['short_swap_sec']} s).",
                txn_id=s["txn_id"], vin=s["vin"])

    # incomplete transactions
    for s in swaps:
        if s["status"] == "IN_PROGRESS":
            age = (now - clock.parse(s["start_ts"])).total_seconds()
            if age > st["stale_open_sec"]:
                add("warning", "INCOMPLETE_TRANSACTION", f"Swap still open: {s['vin']}",
                    f"{s['txn_id']} has been running for {round(age / 60)} min without being ended.",
                    txn_id=s["txn_id"], vin=s["vin"])
        elif s["status"] == "AWAITING_RESULT":
            age = (now - clock.parse(s["end_ts"])).total_seconds()
            if age > 300:
                add("warning", "INCOMPLETE_TRANSACTION", f"Result not recorded: {s['vin']}",
                    f"{s['txn_id']} ended {round(age / 60)} min ago but has no Success/Failed result.",
                    txn_id=s["txn_id"], vin=s["vin"])

    # duplicate manual transactions (same VIN, near-identical start)
    byvin = defaultdict(list)
    for s in swaps:
        byvin[s["vin"]].append(s)
    for vin, items in byvin.items():
        for a, b in zip(items, items[1:]):
            gap = (clock.parse(b["start_ts"]) - clock.parse(a["start_ts"])).total_seconds()
            if gap < 60:
                add("warning", "DUPLICATE_TRANSACTION", f"Possible duplicate: {vin}",
                    f"{a['txn_id']} and {b['txn_id']} started {round(gap)} s apart.", vin=vin,
                    txn_id=b["txn_id"])
            elif a["end_ts"] and (clock.parse(b["start_ts"]) - clock.parse(a["end_ts"])).total_seconds() < config.COOLDOWN_SECONDS - 1:
                add("critical", "COOLDOWN_SEQUENCE", f"Cooldown sequence violated: {vin}",
                    f"{b['txn_id']} started before 15 min after {a['txn_id']} ended. (Should be impossible – "
                    "check data integrity.)", vin=vin, txn_id=b["txn_id"])

    # invalid VIN records (manual + CNC)
    for v in rows(conn, "SELECT vin FROM vehicles"):
        if not VIN_STRICT_RE.match(v["vin"]):
            add("info", "INVALID_VIN", f"Non-standard VIN: {v['vin']}",
                "Contains I, O or Q, which are not used in ISO 3779 VINs. May be a typing error.", vin=v["vin"])
    for imp in rows(conn, "SELECT i.id, i.filename, "
                          "SUM(c.issue_type IN ('INVALID_VIN','MISSING_VIN')) bad_vin, "
                          "SUM(c.issue_type='DUPLICATE_IN_FILE' OR c.issue_type='DUPLICATE_EXISTING') dups, "
                          "SUM(c.issue_type='MISSING_END_AND_DURATION') miss_end, "
                          "SUM(c.issue_type IN ('MISSING_START','INVALID_START','INVALID_END')) bad_ts "
                          "FROM cnc_imports i JOIN cnc_issues c ON c.import_id=i.id GROUP BY i.id"):
        if imp["bad_vin"]:
            add("warning", "INVALID_VIN", f"{imp['bad_vin']} CNC row(s) with invalid VIN",
                f"Import #{imp['id']} ({imp['filename']}) rejected rows with missing/invalid VIN.", import_id=imp["id"])
        if imp["dups"]:
            add("info", "DUPLICATE_TRANSACTION", f"{imp['dups']} duplicate CNC row(s) skipped",
                f"Import #{imp['id']} ({imp['filename']}).", import_id=imp["id"])
        if imp["miss_end"] or imp["bad_ts"]:
            add("warning", "MISSING_TIMESTAMP", f"CNC rows with missing/invalid timestamps",
                f"Import #{imp['id']}: {imp['miss_end'] or 0} without end/duration, {imp['bad_ts'] or 0} unparseable.",
                import_id=imp["id"])

    # CNC sequence anomalies: overlap or <15 min gap per VIN
    cnc = rows(conn, "SELECT id, vin, start_ts, end_ts FROM cnc_records ORDER BY vin, start_ts")
    cv = defaultdict(list)
    for c in cnc:
        cv[c["vin"]].append(c)
    for vin, items in cv.items():
        for a, b in zip(items, items[1:]):
            if a["end_ts"]:
                gap = (clock.parse(b["start_ts"]) - clock.parse(a["end_ts"])).total_seconds()
                if gap < 0:
                    add("warning", "UNEXPECTED_SEQUENCE", f"Overlapping CNC transactions: {vin}",
                        f"CNC records #{a['id']} and #{b['id']} overlap by {round(-gap)} s.", vin=vin)
                elif gap < config.COOLDOWN_SECONDS:
                    add("info", "UNEXPECTED_SEQUENCE", f"CNC swaps closer than 15 min: {vin}",
                        f"CNC records #{a['id']} and #{b['id']} are {round(gap / 60, 1)} min apart.", vin=vin)

    # repeated failure patterns
    th = st["repeat_failure_threshold"]
    for vin, items in byvin.items():
        fails = [s for s in items if s["status"] == "FAILED"]
        c = Counter(norm_reason(s["failure_reason"]) for s in fails)
        for k, n in c.items():
            if n >= th:
                lab = next(s["failure_reason"] for s in fails if norm_reason(s["failure_reason"]) == k)
                add("warning", "REPEATED_FAILURE", f"Repeated failure: {vin}",
                    f"'{lab}' recorded {n} times.", vin=vin)
        fin = [s for s in items if s["status"] in ("SUCCESS", "FAILED")]
        if len(fin) >= 4 and len(fails) / len(fin) >= 0.5:
            add("warning", "UNUSUAL_ACTIVITY", f"High failure share: {vin}",
                f"{len(fails)} of {len(fin)} attempts failed.", vin=vin)

    # CNC mismatches summary
    cs = cmp.run_comparison(conn)["summary"]
    if cs["mismatch"] or cs["review_required"]:
        add("warning", "CNC_MISMATCH", "Manual vs CNC differences found",
            f"{cs['mismatch']} mismatched and {cs['review_required']} review-required transactions.", page="compare")
    if cs["total_cnc"] and cs["manual_only"]:
        add("info", "CNC_MISMATCH", "Manual-only records",
            f"{cs['manual_only']} manual swap(s) have no CNC counterpart (check CNC file coverage).", page="compare")

    order = {"critical": 0, "warning": 1, "info": 2}
    alerts.sort(key=lambda a: order[a["severity"]])
    return {"alerts": alerts, "counts": dict(Counter(a["severity"] for a in alerts)),
            "disclaimer": DISCLAIMER, "server_now": clock.now_iso()}
