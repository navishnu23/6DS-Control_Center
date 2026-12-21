"""Manual-vs-CNC comparison engine.

Pairing is conservative – a wrong automatic match is worse than a flagged one:
  1. transaction-id match  (manual txn_id or tester-entered external id  ==  CNC id)
  2. reviewer-confirmed pairs (comparison_reviews)
  3. same-VIN pairs whose start times are within the tolerance, *only if the pairing is unique in
     both directions*
  Anything else is MANUAL ONLY / CNC ONLY, or REVIEW REQUIRED when candidates exist but are ambiguous
  (several candidates, competing records, or only a start time outside tolerance).
Originals are never modified; this module only reads.
"""
from collections import Counter, defaultdict
from statistics import median
from typing import Optional

from .. import clock
from ..db import get_settings, rows
from .queries import _bound, day_key, norm_reason

CLASSES = ["MATCHED", "MISMATCH", "MANUAL_ONLY", "CNC_ONLY", "REVIEW_REQUIRED"]


def _manual(r) -> dict:
    return {"txn_id": r["txn_id"], "external_txn_id": r["external_txn_id"], "vin": r["vin"],
            "vehicle_type": r["vehicle_type"], "bp": r["bp_config"], "start": r["start_ts"], "end": r["end_ts"],
            "duration": r["duration_sec"], "status": r["status"], "mode": r["swap_mode"], "station": r["station"],
            "reason": r["failure_reason"], "category": r["failure_category"], "error_code": r["error_code"],
            "session_id": r["session_id"]}


def _cnc(r) -> dict:
    return {"id": r["id"], "import_id": r["import_id"], "txn_id": r["cnc_txn_id"], "vin": r["vin"],
            "vehicle_type": r["vehicle_type"], "bp": r["bp_count"], "start": r["start_ts"], "end": r["end_ts"],
            "duration": r["duration_sec"], "status": r["status"], "status_raw": r["status_raw"],
            "reason": r["reason"], "error_code": r["error_code"], "station": r["station"]}


def _secs(a: str, b: str) -> float:
    return (clock.parse(a) - clock.parse(b)).total_seconds()


def diff_pair(m: dict, c: dict, tol: float) -> list[dict]:
    """Exact field-level differences. severity 'major'/'minor' drive MISMATCH; 'info' is shown only."""
    d = []

    def add(field, mv, cv, msg, sev="major", delta=None):
        d.append({"field": field, "manual": mv, "cnc": cv, "delta_sec": delta, "severity": sev, "message": msg})

    if m["vin"] != c["vin"]:
        add("vin", m["vin"], c["vin"], "VIN does not match.")
    if c["vehicle_type"] and m["vehicle_type"] != c["vehicle_type"]:
        add("vehicle_type", m["vehicle_type"], c["vehicle_type"], "Vehicle type does not match.")
    if c["bp"] and m["bp"] != c["bp"]:
        add("bp_config", m["bp"], c["bp"], "BP configuration does not match.")
    ds = _secs(c["start"], m["start"])
    if abs(ds) > tol:
        add("start_time", m["start"], c["start"], f"Start time differs by {abs(round(ds))} s "
            f"(CNC {'later' if ds > 0 else 'earlier'}).", "minor", round(ds, 1))
    if c["end"] and m["end"]:
        de = _secs(c["end"], m["end"])
        if abs(de) > tol:
            add("end_time", m["end"], c["end"], f"End time differs by {abs(round(de))} s "
                f"(CNC {'later' if de > 0 else 'earlier'}).", "minor", round(de, 1))
    if c["duration"] is not None and m["duration"] is not None:
        dd = c["duration"] - m["duration"]
        if abs(dd) > tol:
            add("duration", round(m["duration"], 1), round(c["duration"], 1),
                f"Duration differs by {abs(round(dd))} s (CNC {'longer' if dd > 0 else 'shorter'}).", "minor",
                round(dd, 1))
    if c["status"] != "UNKNOWN" and m["status"] != c["status"]:
        add("status", m["status"], c["status"], "Swap status does not match.")
    if m["status"] == "FAILED" and c["status"] == "FAILED":
        a, b = norm_reason(m["reason"]), norm_reason(c["reason"])
        if a and b and a not in b and b not in a:
            add("failure_reason", m["reason"], c["reason"], "Failure reason text differs (informational).", "info")
        elif bool(a) != bool(b):
            add("failure_reason", m["reason"], c["reason"], "Failure reason recorded on one side only (informational).",
                "info")
    return d


def classify_pair(m, c, diffs) -> tuple[str, Optional[str]]:
    if c["status"] == "UNKNOWN":
        return "REVIEW_REQUIRED", f"CNC status '{c.get('status_raw')}' is not recognised"
    if any(x["severity"] != "info" for x in diffs):
        return "MISMATCH", None
    return "MATCHED", None


def run_comparison(conn, tolerance: Optional[float] = None, import_id: Optional[int] = None,
                   date_from=None, date_to=None, tz: int = 0, review_window: Optional[float] = None,
                   vin: Optional[str] = None) -> dict:
    st = get_settings(conn)
    tol = st["compare_tolerance_sec"] if tolerance is None else tolerance
    window = max(st["review_window_sec"] if review_window is None else review_window, tol)
    lo, hi = _bound(date_from, False), _bound(date_to, True)

    mc, mp, cc, cp = ["status IN ('SUCCESS','FAILED')"], [], ["1=1"], []
    for col, ph in (("start_ts >=", lo), ("start_ts <", hi)):
        if ph:
            mc.append(f"{col} ?"); mp.append(ph); cc.append(f"{col} ?"); cp.append(ph)
    if vin:
        mc.append("vin=?"); mp.append(vin.upper()); cc.append("vin=?"); cp.append(vin.upper())
    if import_id:
        cc.append("import_id=?"); cp.append(import_id)
    manuals = [_manual(r) for r in rows(conn, f"SELECT * FROM swaps WHERE {' AND '.join(mc)} ORDER BY start_ts", mp)]
    cncs = [_cnc(r) for r in rows(conn, f"SELECT * FROM cnc_records WHERE {' AND '.join(cc)} ORDER BY start_ts", cp)]
    reviews = rows(conn, "SELECT * FROM comparison_reviews")
    confirmed = {(r["manual_txn_id"], r["cnc_record_id"]) for r in reviews if r["decision"] == "CONFIRMED_MATCH"}
    rejected = {(r["manual_txn_id"], r["cnc_record_id"]) for r in reviews if r["decision"] == "REJECTED_MATCH"}
    review_by_pair = {(r["manual_txn_id"], r["cnc_record_id"]): r for r in reviews}

    pairs: list[tuple[dict, dict, str]] = []
    used_m, used_c = set(), set()
    mby = {m["txn_id"]: m for m in manuals}
    cby = {c["id"]: c for c in cncs}

    # 1 ── transaction id
    cnc_by_tid = defaultdict(list)
    for c in cncs:
        if c["txn_id"]:
            cnc_by_tid[c["txn_id"].strip().upper()].append(c)
    for m in manuals:
        for key in filter(None, (m["external_txn_id"], m["txn_id"])):
            cand = [c for c in cnc_by_tid.get(key.strip().upper(), []) if c["id"] not in used_c
                    and (m["txn_id"], c["id"]) not in rejected]
            if len(cand) == 1 and m["txn_id"] not in used_m:
                pairs.append((m, cand[0], "TRANSACTION_ID"))
                used_m.add(m["txn_id"]); used_c.add(cand[0]["id"])
                break

    # 2 ── reviewer-confirmed
    for mt, cid in sorted(confirmed):
        if mt in mby and cid in cby and mt not in used_m and cid not in used_c:
            pairs.append((mby[mt], cby[cid], "MANUAL_REVIEW"))
            used_m.add(mt); used_c.add(cid)

    # 3 ── attribute matching (VIN + time), unique in both directions only
    rem_m = [m for m in manuals if m["txn_id"] not in used_m]
    rem_c = [c for c in cncs if c["id"] not in used_c]
    cvin = defaultdict(list)
    for c in rem_c:
        cvin[c["vin"]].append(c)
    strict, near = {}, {}
    strict_rev, near_rev = defaultdict(list), defaultdict(list)
    for m in rem_m:
        s_list, n_list = [], []
        for c in cvin.get(m["vin"], []):
            if (m["txn_id"], c["id"]) in rejected:
                continue
            dt = abs(_secs(c["start"], m["start"]))
            if dt <= tol:
                s_list.append(c)
            elif dt <= window:
                n_list.append(c)
        strict[m["txn_id"]], near[m["txn_id"]] = s_list, n_list
        for c in s_list:
            strict_rev[c["id"]].append(m)
        for c in n_list:
            near_rev[c["id"]].append(m)
    for m in rem_m:
        s = strict[m["txn_id"]]
        if len(s) == 1 and len(strict_rev[s[0]["id"]]) == 1 and s[0]["id"] not in used_c:
            pairs.append((m, s[0], "ATTRIBUTES"))
            used_m.add(m["txn_id"]); used_c.add(s[0]["id"])

    # ── build rows
    out = []
    for m, c, method in pairs:
        diffs = diff_pair(m, c, tol)
        cls, why = classify_pair(m, c, diffs)
        out.append(_row(cls, method, m, c, diffs, why, [], review_by_pair.get((m["txn_id"], c["id"]))))

    for m in rem_m:
        if m["txn_id"] in used_m:
            continue
        cands = [c for c in strict[m["txn_id"]] + near[m["txn_id"]] if c["id"] not in used_c]
        if not cands:
            out.append(_row("MANUAL_ONLY", None, m, None, [], "No CNC record found for this swap", [], None))
            continue
        if len(cands) == 1 and len(strict_rev.get(cands[0]["id"], [])) + len(near_rev.get(cands[0]["id"], [])) == 1:
            c = cands[0]
            diffs = diff_pair(m, c, tol)
            ds = abs(_secs(c["start"], m["start"]))
            why = (f"Same VIN, but start times differ by {round(ds)} s (outside the {round(tol)} s tolerance). "
                   "Confirm or reject this pairing.")
            out.append(_row("REVIEW_REQUIRED", "CANDIDATE", m, c, diffs, why, [c["id"]], None))
        else:
            why = f"{len(cands)} possible CNC candidates / competing records – cannot match automatically"
            out.append(_row("REVIEW_REQUIRED", "AMBIGUOUS", m, None, [], why, [c["id"] for c in cands], None))
    handled = {r["cnc"]["id"] for r in out if r["cnc"]}
    for c in rem_c:
        if c["id"] in handled:
            continue
        cands = strict_rev.get(c["id"], []) + near_rev.get(c["id"], [])
        if cands:
            why = f"{len(cands)} possible manual swap(s) – cannot match automatically"
            out.append(_row("REVIEW_REQUIRED", "AMBIGUOUS", None, c, [], why, [m["txn_id"] for m in cands], None))
        else:
            out.append(_row("CNC_ONLY", None, None, c, [], "No manual swap found for this CNC record", [], None))

    out.sort(key=lambda r: r["sort_ts"], reverse=True)
    for i, r in enumerate(out, 1):
        r["row_id"] = i
        r["date"] = day_key(r["sort_ts"], tz)
    return {"summary": _summary(out, manuals, cncs, tol, window), "rows": out, "tolerance_sec": tol,
            "review_window_sec": window, "server_now": clock.now_iso()}


def _row(cls, method, m, c, diffs, why, cand_ids, review):
    ref = m or c
    return {"classification": cls, "match_method": method, "manual": m, "cnc": c, "differences": diffs,
            "review_reason": why if cls in ("REVIEW_REQUIRED", "MANUAL_ONLY", "CNC_ONLY") else None,
            "candidate_ids": cand_ids, "vin": ref["vin"], "sort_ts": ref["start"],
            "mode": m["mode"] if m else "UNKNOWN", "vehicle_type": (m or c)["vehicle_type"] or "UNKNOWN",
            "review": review and {"decision": review["decision"], "note": review["note"],
                                  "reviewer": review["reviewer"], "created_at": review["created_at"]}}


def _summary(out, manuals, cncs, tol, window) -> dict:
    cnt = Counter(r["classification"] for r in out)
    s = {"total_manual": len(manuals), "total_cnc": len(cncs), "matched": cnt["MATCHED"],
         "mismatch": cnt["MISMATCH"], "manual_only": cnt["MANUAL_ONLY"], "cnc_only": cnt["CNC_ONLY"],
         "review_required": cnt["REVIEW_REQUIRED"]}
    dc = Counter()
    for r in out:
        fields = {x["field"] for x in r["differences"] if x["severity"] != "info"}
        if fields & {"start_time", "end_time"}:
            dc["timestamp"] += 1
        for f, k in (("duration", "duration"), ("status", "status"), ("bp_config", "bp"),
                     ("vehicle_type", "vehicle_type"), ("vin", "vin")):
            if f in fields:
                dc[k] += 1
    s["diff_counts"] = {k: dc.get(k, 0) for k in ("timestamp", "duration", "status", "bp", "vehicle_type", "vin")}
    paired_deltas = [x["delta_sec"] for r in out if r["classification"] in ("MATCHED", "MISMATCH")
                     for x in r["differences"] if x["field"] == "start_time"]
    all_pairs = [(_secs(r["cnc"]["start"], r["manual"]["start"])) for r in out
                 if r["manual"] and r["cnc"] and r["match_method"] in ("TRANSACTION_ID", "MANUAL_REVIEW")]
    s["start_offset_hint"] = None
    if len(all_pairs) >= 3:
        med = median(all_pairs)
        if abs(med) > tol and sum(1 for d in all_pairs if abs(d - med) <= tol) >= 0.7 * len(all_pairs):
            s["start_offset_hint"] = {
                "median_offset_sec": round(med, 1),
                "message": f"Most ID-matched pairs show a consistent start-time offset of about {round(med / 60, 1)} "
                           "min. This usually means CNC timestamps are in a different time zone – re-import "
                           "with the correct CNC time-zone offset."}

    def grp(keyfn):
        g = defaultdict(Counter)
        for r in out:
            g[keyfn(r)][r["classification"]] += 1
        return [{"key": k, "total": sum(v.values()), **{c.lower(): v.get(c, 0) for c in CLASSES}}
                for k, v in sorted(g.items(), key=lambda kv: str(kv[0]))]
    s["by_vin"] = grp(lambda r: r["vin"])
    s["by_date"] = grp(lambda r: r["date"])
    s["by_mode"] = grp(lambda r: r["mode"])
    s["by_vehicle_type"] = grp(lambda r: r["vehicle_type"])
    return s
