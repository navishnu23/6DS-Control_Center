"""Per-swap step timeline.

Fixed order (one in/out pair per battery: 1, 2 or 3 BP):
  1. VEHICLE_KEY_OFF      Vehicle key switched off           - its own button
  2. KEY_FOB_INSERTED     Key fob inserted                   - its own button
  3. TOTP_BLE_RECEIVED    TOTP BLE command received
  4. BPn_IN_STATION       n-th BP placed in station
  5. BPn_FROM_STATION     n-th BP received from station
  6. SWAP_COMPLETED       Swap completed                     - stamped by the Completed button
  -  SWAP_FAILED          Swap failed (always the last button, usable at any point)
Start stamps no step. Key off and key fob are independent: each click records only that one step through
its own call and can never record the other; a repeated click is rejected.
All timestamps come from the server clock and are append-only.

Legacy swaps (started before the Key OFF step existed) had the key fob stamped by Start with seq 0. They keep
their original plan (no key-off step) so historical records read exactly as they were recorded.
"""
from typing import Iterable, Optional

from .. import clock
from ..db import audit, one, rows, tx
from ..errors import ApiError

ORD = {1: "1st", 2: "2nd", 3: "3rd"}
KEY_OFF, KEY_FOB = "VEHICLE_KEY_OFF", "KEY_FOB_INSERTED"
COMPLETED, FAILED = "SWAP_COMPLETED", "SWAP_FAILED"
CANONICAL = ([KEY_OFF, KEY_FOB, "TOTP_BLE_RECEIVED"] + [f"BP{i}_IN_STATION" for i in (1, 2, 3)]
             + [f"BP{i}_FROM_STATION" for i in (1, 2, 3)] + [COMPLETED, FAILED])
LABELS = {KEY_OFF: "Vehicle key switched off", KEY_FOB: "Key fob inserted",
          "TOTP_BLE_RECEIVED": "TOTP BLE command received", COMPLETED: "Swap completed", FAILED: "Swap failed"}
for _i in (1, 2, 3):
    LABELS[f"BP{_i}_IN_STATION"] = f"{ORD[_i]} BP placed in station"
    LABELS[f"BP{_i}_FROM_STATION"] = f"{ORD[_i]} BP received from station"


def is_legacy(events: Iterable[dict]) -> bool:
    """A swap from before the key-off step: its key fob was stamped by Start (seq 0)."""
    return any(e["step_key"] == KEY_FOB and e["seq"] == 0 for e in events)


def plan(bp: int, legacy: bool = False) -> list[str]:
    """Ordered keys of the buttons for a swap with `bp` batteries, ending with Completed (Failed is separate)."""
    keys = ([] if legacy else [KEY_OFF]) + [KEY_FOB, "TOTP_BLE_RECEIVED"]
    keys += [f"BP{i}_IN_STATION" for i in range(1, bp + 1)]
    keys += [f"BP{i}_FROM_STATION" for i in range(1, bp + 1)]
    return keys + [COMPLETED]


def mid_steps(bp: int, legacy: bool = False) -> list[str]:
    return plan(bp, legacy)[:-1]


def _secs(a: str, b: str) -> float:
    return round((clock.parse(b) - clock.parse(a)).total_seconds(), 3)


def build(swap: dict, events: list[dict]) -> list[dict]:
    """Button list for one swap: every planned step (done or pending) + the Failed button."""
    by = {e["step_key"]: e for e in events}
    out, prev_ts = [], None
    for key in plan(swap["bp_config"], is_legacy(events)) + [FAILED]:
        e = by.get(key)
        item = {"key": key, "label": LABELS[key], "done": bool(e), "ts": e["ts"] if e else None,
                "since_start_sec": None, "since_prev_sec": None,
                "kind": "complete" if key == COMPLETED else "fail" if key == FAILED else "step"}
        if e:
            item["since_start_sec"] = max(0.0, _secs(swap["start_ts"], e["ts"]))
            if prev_ts and key != FAILED:
                item["since_prev_sec"] = max(0.0, _secs(prev_ts, e["ts"]))
            elif key == FAILED:  # gap from the last stamped step before the failure
                prior = [x["ts"] for k, x in by.items() if k != FAILED and x["ts"] <= e["ts"]]
                if prior:
                    item["since_prev_sec"] = max(0.0, _secs(max(prior), e["ts"]))
            if key != FAILED:
                prev_ts = e["ts"]
        out.append(item)
    return out


def attach(conn, swaps: list[dict]) -> list[dict]:
    """Add `steps` (+ `next_step`) to each swap dict using one query per 500 swaps."""
    ids = [s["txn_id"] for s in swaps]
    ev: dict[str, list[dict]] = {}
    for i in range(0, len(ids), 500):
        chunk = ids[i:i + 500]
        for r in rows(conn, f"SELECT * FROM swap_events WHERE txn_id IN ({','.join('?' * len(chunk))}) "
                            "ORDER BY seq, id", chunk):
            ev.setdefault(r["txn_id"], []).append(r)
    for s in swaps:
        events = ev.get(s["txn_id"], [])
        s["steps"] = build(s, events)
        done = {e["step_key"] for e in events}
        nxt = (next((k for k in mid_steps(s["bp_config"], is_legacy(events)) if k not in done), None)
               if s["status"] == "IN_PROGRESS" else None)
        s["next_step"] = nxt
        s["steps_ready_to_complete"] = s["status"] == "IN_PROGRESS" and nxt is None
    return swaps


def stamp(conn, txn_id: str, key: str, ts: str, actor: Optional[str], seq: int):
    conn.execute("INSERT OR IGNORE INTO swap_events(txn_id,step_key,seq,ts,recorded_by) VALUES (?,?,?,?,?)",
                 (txn_id, key, seq, ts, actor))


def _events(conn, txn_id: str) -> list[dict]:
    return rows(conn, "SELECT step_key, seq FROM swap_events WHERE txn_id=?", (txn_id,))


def missing_steps(conn, swap: dict) -> list[str]:
    ev = _events(conn, swap["txn_id"])
    done = {r["step_key"] for r in ev}
    return [k for k in mid_steps(swap["bp_config"], is_legacy(ev)) if k not in done]


def record_step(conn, txn_id: str, key: str, actor) -> dict:
    from .swaps import get_swap
    with tx(conn):
        now = clock.now()
        row = one(conn, "SELECT * FROM swaps WHERE txn_id=?", (txn_id,))
        if not row:
            raise ApiError(404, "SWAP_NOT_FOUND", f"Swap {txn_id} not found")
        if row["status"] != "IN_PROGRESS":
            raise ApiError(409, "SWAP_NOT_RUNNING", f"Swap {txn_id} is {row['status']}; steps can only be stamped while it runs")
        order = mid_steps(row["bp_config"], is_legacy(_events(conn, txn_id)))
        if key not in order:
            raise ApiError(422, "UNKNOWN_STEP", f"'{key}' is not a step for a {row['bp_config']} BP swap")
        missing = missing_steps(conn, row)
        if key not in missing:
            raise ApiError(409, "STEP_ALREADY_RECORDED", f"'{LABELS[key]}' is already recorded")
        if key != missing[0]:
            raise ApiError(409, "STEP_OUT_OF_ORDER", f"Next step must be '{LABELS[missing[0]]}'",
                           expected=missing[0])
        ts = clock.iso(now)
        stamp(conn, txn_id, key, ts, actor, order.index(key))
        audit(conn, actor, "SWAP_STEP", "swap", txn_id, {"step": key, "ts": ts})
    return get_swap(conn, txn_id)


def step_stats(conn, swaps: list[dict]) -> dict:
    """Average time per step across finished swaps (real records only)."""
    attach(conn, swaps)
    agg: dict[str, dict] = {}
    totals = [s["duration_sec"] for s in swaps if s["duration_sec"] is not None]
    for s in swaps:
        for st in s["steps"]:
            if not st["done"]:
                continue
            a = agg.setdefault(st["key"], {"key": st["key"], "label": st["label"], "gaps": [], "elapsed": []})
            if st["since_prev_sec"] is not None:
                a["gaps"].append(st["since_prev_sec"])
            a["elapsed"].append(st["since_start_sec"])
    items = []
    for k in CANONICAL:
        a = agg.get(k)
        if not a:
            continue
        g, e = a["gaps"], a["elapsed"]
        items.append({"key": k, "label": a["label"], "count": len(e),
                      "avg_since_prev_sec": round(sum(g) / len(g), 2) if g else None,
                      "min_since_prev_sec": min(g) if g else None, "max_since_prev_sec": max(g) if g else None,
                      "avg_since_start_sec": round(sum(e) / len(e), 2)})
    return {"steps": items, "swaps": len(swaps),
            "avg_total_sec": round(sum(totals) / len(totals), 2) if totals else None,
            "min_total_sec": min(totals) if totals else None, "max_total_sec": max(totals) if totals else None}
