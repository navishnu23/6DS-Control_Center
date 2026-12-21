"""Excel export of the per-swap step timeline (start/end, every step time, overall time, export time)."""
import io
from datetime import datetime, timedelta

from openpyxl import Workbook
from openpyxl.styles import Alignment, Font, PatternFill
from openpyxl.utils import get_column_letter

from .. import clock
from . import steps as st
from . import swaps as sw

DT = "yyyy-mm-dd hh:mm:ss"


def _local(ts, tz):
    if not ts:
        return None
    return (clock.parse(ts) + timedelta(minutes=tz)).replace(tzinfo=None)


def _hms(sec):
    if sec is None:
        return None
    sec = int(round(sec))
    return f"{sec // 3600:02d}:{sec % 3600 // 60:02d}:{sec % 60:02d}"


def _text(c, v):
    """Write user-controlled text as a literal string (never as a formula)."""
    c.value = v
    if isinstance(v, str):
        c.data_type = "s"


def build(conn, f) -> bytes:
    now = clock.now()
    tz = f.tz
    items = sw.list_swaps(conn, f, limit=100000, order="asc")["items"]
    wb = Workbook()
    ws = wb.active
    ws.title = "Swap step timing"
    head_fill = PatternFill("solid", fgColor="1F2937")
    head_font = Font(bold=True, color="FFFFFF")

    ws["A1"] = "6DS Engineering Control Center — swap step timing"
    ws["A1"].font = Font(bold=True, size=14)
    ws["A2"] = "Exported at (current time)"
    ws["B2"] = _local(clock.iso(now), tz)
    ws["B2"].number_format = DT
    ws["A3"] = "Times shown at"
    ws["B3"] = f"UTC{'+' if tz >= 0 else '-'}{abs(tz) // 60:02d}:{abs(tz) % 60:02d} (server clock is the source)"
    ws["A4"] = "Swaps in sheet"
    ws["B4"] = len(items)
    for r in (2, 3, 4):
        ws[f"A{r}"].font = Font(bold=True)

    keys = st.CANONICAL
    cols = ["Transaction ID", "VIN", "Session", "Mode", "Type", "BP", "Station", "Result", "Swap start time",
            "Swap end time", "Overall time taken (hh:mm:ss)", "Overall time (sec)", "Running now?"]
    cols += [f"{st.LABELS[k]} — time" for k in keys]
    cols += [f"{st.LABELS[k]} — Δ from previous (s)" for k in keys]
    cols += ["Failure category", "Failure reason", "Error code"]
    hr = 6
    for i, h in enumerate(cols, 1):
        c = ws.cell(hr, i, h)
        c.fill, c.font = head_fill, head_font
        c.alignment = Alignment(wrap_text=True, vertical="center")
    ws.row_dimensions[hr].height = 48

    for n, s in enumerate(items, hr + 1):
        running = s["status"] in ("IN_PROGRESS",)
        total = s["duration_sec"]
        if total is None and s["status"] in ("IN_PROGRESS", "AWAITING_RESULT"):
            total = max(0.0, (now - clock.parse(s["start_ts"])).total_seconds())  # elapsed to export time
        by = {x["key"]: x for x in s["steps"]}
        vals = [s["txn_id"], s["vin"], s.get("session_code"), s["swap_mode"], s["vehicle_type"], s["bp_config"],
                s["station"], s["status"], _local(s["start_ts"], tz), _local(s["end_ts"], tz), _hms(total),
                round(total, 1) if total is not None else None, "yes (elapsed to export)" if running else "no"]
        vals += [_local(by[k]["ts"], tz) if k in by and by[k]["done"] else None for k in keys]
        vals += [by[k]["since_prev_sec"] if k in by and by[k]["done"] else None for k in keys]
        vals += [s["failure_category"], s["failure_reason"], s["error_code"]]
        for i, v in enumerate(vals, 1):
            c = ws.cell(n, i)
            _text(c, v)
            if isinstance(v, datetime):
                c.number_format = DT
    ws.freeze_panes = ws.cell(hr + 1, 3)
    for i in range(1, len(cols) + 1):
        ws.column_dimensions[get_column_letter(i)].width = 22 if i > 8 else 18
    ws.column_dimensions["A"].width = 26
    ws.auto_filter.ref = f"A{hr}:{get_column_letter(len(cols))}{max(hr, hr + len(items))}"

    # --- summary sheet: average time per step across finished swaps
    fin = [s for s in items if s["status"] in ("SUCCESS", "FAILED")]
    stats = st.step_stats(conn, fin)
    w2 = wb.create_sheet("Average per step")
    heads = ["Step", "Swaps with this step", "Avg Δ from previous (s)", "Min Δ (s)", "Max Δ (s)",
             "Avg time since swap start (s)"]
    for i, h in enumerate(heads, 1):
        c = w2.cell(1, i, h)
        c.fill, c.font = head_fill, head_font
    for r, x in enumerate(stats["steps"], 2):
        for i, v in enumerate([x["label"], x["count"], x["avg_since_prev_sec"], x["min_since_prev_sec"],
                               x["max_since_prev_sec"], x["avg_since_start_sec"]], 1):
            w2.cell(r, i, v)
    r = len(stats["steps"]) + 3
    for lab, v in (("Finished swaps", stats["swaps"]), ("Average overall time (s)", stats["avg_total_sec"]),
                   ("Fastest overall (s)", stats["min_total_sec"]), ("Slowest overall (s)", stats["max_total_sec"])):
        w2.cell(r, 1, lab).font = Font(bold=True)
        w2.cell(r, 2, v)
        r += 1
    w2.column_dimensions["A"].width = 36
    for L in "BCDEF":
        w2.column_dimensions[L].width = 24

    buf = io.BytesIO()
    wb.save(buf)
    return buf.getvalue()
