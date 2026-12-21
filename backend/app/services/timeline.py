from datetime import timedelta
from typing import Optional

from .. import clock, config
from ..db import rows
from . import steps as stp

LABELS = {"SWAP_STARTED": "Swap started", "SWAP_COMPLETED": "Swap completed", "SWAP_RESULT": "Swap result",
          "FAILURE_RECORDED": "Failure recorded", "COOLDOWN_STARTED": "Cooldown started",
          "COOLDOWN_COMPLETED": "Cooldown completed", "NEXT_SWAP_ALLOWED": "Next swap allowed",
          "SWAP_VOIDED": "Swap voided", "SWAP_STEP": "Swap step"}


def build(conn, vin: Optional[str] = None, session_id: Optional[int] = None, date_from=None, date_to=None,
          limit: int = 1000):
    from .queries import Filters, fetch_swaps
    f = Filters(vin=vin, session_id=session_id, date_from=date_from, date_to=date_to)
    now = clock.now()
    ev = []
    swaps = stp.attach(conn, fetch_swaps(conn, f, include_open=True))
    for s in swaps:
        base = {"vin": s["vin"], "txn_id": s["txn_id"], "session_id": s["session_id"], "mode": s["swap_mode"],
                "bp": s["bp_config"]}

        def add(kind, ts, detail, projected=False, tone="info", label=None):
            ev.append({**base, "kind": kind, "label": label or LABELS[kind], "ts": ts, "detail": detail,
                       "projected": projected, "tone": tone})
        add("SWAP_STARTED", s["start_ts"], f"{s['swap_mode'].title()} · {s['bp_config']} BP · {s['vehicle_type'].title()}",
            tone="start")
        for st in s["steps"]:  # button steps between start and end (completed/failed = end)
            # legacy swaps: the key fob was stamped by Start, so it is already the "Swap started" event
            if st["done"] and st["kind"] == "step" and not (st["key"] == stp.KEY_FOB and st["ts"] == s["start_ts"]):
                gap = f"+{round(st['since_prev_sec'])} s from previous" if st["since_prev_sec"] is not None else ""
                add("SWAP_STEP", st["ts"], gap, tone="info", label=st["label"])
        if s["status"] == "VOIDED":
            add("SWAP_VOIDED", s["updated_at"], s["void_reason"], tone="warn")
            continue
        if s["end_ts"]:
            add("SWAP_COMPLETED", s["end_ts"], f"Duration {round(s['duration_sec'])} s", tone="info")
            if s["status"] in ("SUCCESS", "FAILED"):
                add("SWAP_RESULT", s["end_ts"], s["status"].title(), tone="ok" if s["status"] == "SUCCESS" else "fail")
            if s["status"] == "FAILED":
                add("FAILURE_RECORDED", s["end_ts"], f"{s['failure_category']}: {s['failure_reason']}"
                    + (f" [{s['error_code']}]" if s["error_code"] else ""), tone="fail")
            add("COOLDOWN_STARTED", s["end_ts"], "15-minute VIN cooldown", tone="warn")
            until = clock.parse(s["end_ts"]) + timedelta(seconds=config.COOLDOWN_SECONDS)
            if until <= now:
                add("COOLDOWN_COMPLETED", clock.iso(until), "Vehicle unlocked", tone="ok")
            else:
                add("NEXT_SWAP_ALLOWED", clock.iso(until), "Projected unlock time", projected=True, tone="ok")
    ev.sort(key=lambda e: (e["ts"], list(LABELS).index(e["kind"])), reverse=True)
    return {"events": ev[:limit], "total": len(ev), "server_now": clock.now_iso()}
