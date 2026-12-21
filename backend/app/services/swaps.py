"""Vehicles, test sessions and the swap lifecycle.

Cooldown design: the cooldown is *derived* from the authoritative `end_ts` of the vehicle's most
recent completed swap attempt (end_ts + COOLDOWN_SECONDS). Nothing is held in memory, so it
survives browser refreshes and backend restarts by construction, and every start request
re-validates it server-side inside a BEGIN IMMEDIATE transaction.
"""
import json
import secrets
from datetime import timedelta
from typing import Optional

from .. import clock, config
from ..db import OPEN_STATES, audit, get_settings, one, rows, tx
from ..errors import ApiError
from . import steps
from ..models import (EndSwapIn, FailureIn, ResultIn, SessionIn, StartSwapIn, SwapResult, VehicleIn,
                      VehiclePatch, VoidIn)

CD = config.COOLDOWN_SECONDS


# --------------------------------------------------------------------- vehicles
def register_vehicle(conn, v: VehicleIn, actor) -> dict:
    now = clock.now_iso()
    with tx(conn):
        if one(conn, "SELECT id FROM vehicles WHERE vin=?", (v.vin,)):
            raise ApiError(409, "VEHICLE_EXISTS", f"Vehicle {v.vin} is already registered")
        conn.execute(
            "INSERT INTO vehicles(vin,label,vehicle_type,swap_mode,bp_config,active,created_at,updated_at)"
            " VALUES (?,?,?,?,?,1,?,?)",
            (v.vin, v.label, v.vehicle_type.value, v.swap_mode.value, v.bp_config, now, now))
        audit(conn, actor, "VEHICLE_REGISTERED", "vehicle", v.vin, v.model_dump(mode="json"))
    return one(conn, "SELECT * FROM vehicles WHERE vin=?", (v.vin,))


def patch_vehicle(conn, vin: str, p: VehiclePatch, actor) -> dict:
    changes = {k: (val.value if hasattr(val, "value") else val)
               for k, val in p.model_dump(exclude_unset=True).items() if val is not None}
    if not changes:
        raise ApiError(422, "NO_CHANGES", "No changes supplied")
    with tx(conn):
        cur = one(conn, "SELECT * FROM vehicles WHERE vin=?", (vin,))
        if not cur:
            raise ApiError(404, "VEHICLE_NOT_FOUND", f"Vehicle {vin} not found")
        open_swap = one(conn, "SELECT 1 x FROM swaps WHERE vin=? AND status IN ('IN_PROGRESS','AWAITING_RESULT')", (vin,))
        if changes.get("active") is False and open_swap:
            raise ApiError(409, "SWAP_ALREADY_ACTIVE", "Cannot deactivate a vehicle with an open swap")
        if "bp_config" in changes and changes["bp_config"] != cur["bp_config"] and open_swap:
            raise ApiError(409, "SWAP_ALREADY_ACTIVE",
                           f"Vehicle {vin} has a swap running as {cur['bp_config']} BP. Finish it, then change the BP configuration.")
        if "active" in changes:
            changes["active"] = 1 if changes["active"] else 0
        sets = ", ".join(f"{k}=?" for k in changes)
        conn.execute(f"UPDATE vehicles SET {sets}, updated_at=? WHERE vin=?",
                     (*changes.values(), clock.now_iso(), vin))
        audit(conn, actor, "VEHICLE_UPDATED", "vehicle", vin,
              {"before": {k: cur[k] for k in changes}, "after": changes})
    return one(conn, "SELECT * FROM vehicles WHERE vin=?", (vin,))


def _cooldown_row(conn, vin):
    """Most recent completed attempt (any result) – the authoritative cooldown anchor."""
    return one(conn, "SELECT txn_id, end_ts FROM swaps WHERE vin=? AND end_ts IS NOT NULL "
                     "AND status IN ('AWAITING_RESULT','SUCCESS','FAILED') ORDER BY end_ts DESC LIMIT 1", (vin,))


def cooldown_info(end_ts: Optional[str], now) -> dict:
    if not end_ts:
        return {"cooldown_active": False, "cooldown_until": None, "cooldown_remaining_sec": 0,
                "cooldown_started_at": None}
    until = clock.parse(end_ts) + timedelta(seconds=CD)
    rem = (until - now).total_seconds()
    return {"cooldown_active": rem > 0, "cooldown_until": clock.iso(until),
            "cooldown_remaining_sec": max(0.0, round(rem, 3)), "cooldown_started_at": end_ts}


def vehicle_states(conn, vin: Optional[str] = None) -> list[dict]:
    """Live state for every vehicle, derived entirely from persisted records."""
    now = clock.now()
    where, params = ("WHERE vin=?", (vin,)) if vin else ("", ())
    vehicles = rows(conn, f"SELECT * FROM vehicles {where} ORDER BY created_at, vin", params)
    open_by_vin = {r["vin"]: r for r in rows(
        conn, "SELECT * FROM swaps WHERE status IN ('IN_PROGRESS','AWAITING_RESULT')")}
    last_end = {r["vin"]: r["end_ts"] for r in rows(
        conn, "SELECT vin, MAX(end_ts) end_ts FROM swaps WHERE end_ts IS NOT NULL "
              "AND status IN ('AWAITING_RESULT','SUCCESS','FAILED') GROUP BY vin")}
    last_swap = {r["vin"]: r for r in rows(
        conn, "SELECT s.* FROM swaps s JOIN (SELECT vin, MAX(start_ts) m FROM swaps WHERE status IN "
              "('SUCCESS','FAILED') GROUP BY vin) x ON x.vin=s.vin AND x.m=s.start_ts")}
    counts = {r["vin"]: r for r in rows(
        conn, "SELECT vin, COUNT(*) attempts, SUM(status='SUCCESS') ok, SUM(status='FAILED') failed FROM swaps "
              "WHERE status IN ('SUCCESS','FAILED') GROUP BY vin")}
    out = []
    for v in vehicles:
        cd = cooldown_info(last_end.get(v["vin"]), now)
        cur = open_by_vin.get(v["vin"])
        ls = last_swap.get(v["vin"])
        if not v["active"]:
            status = "INACTIVE"
        elif cur:
            status = "IN_PROGRESS"
        elif ls and ls["status"] == "FAILED" and cd["cooldown_active"]:
            status = "FAILED"
        elif cd["cooldown_active"]:
            status = "COOLDOWN"
        else:
            status = "AVAILABLE"
        c = counts.get(v["vin"]) or {"attempts": 0, "ok": 0, "failed": 0}
        item = {**v, "active": bool(v["active"]), "status": status, **cd,
                "next_swap_allowed_at": cd["cooldown_until"] if cd["cooldown_active"] else None,
                "current_swap": None, "awaiting_result": False,
                "last_swap": ls and {k: ls[k] for k in (
                    "txn_id", "start_ts", "end_ts", "duration_sec", "status", "swap_mode", "bp_config",
                    "vehicle_type", "station", "failure_category", "failure_reason", "error_code")},
                "attempts": c["attempts"], "successes": c["ok"] or 0, "failures": c["failed"] or 0,
                "server_now": clock.iso(now)}
        if cur:
            item["current_swap"] = steps.attach(conn, [{k: cur[k] for k in (
                "txn_id", "start_ts", "end_ts", "duration_sec", "status", "swap_mode", "bp_config",
                "vehicle_type", "station", "session_id")}])[0]
            item["awaiting_result"] = cur["status"] == "AWAITING_RESULT"
        # "mode/type" shown on the card: active swap config, else last swap, else vehicle default.
        # BP comes from ONE place: the vehicle record (Vehicle Management). A running swap keeps the BP it started
        # with (swap records are immutable); BP cannot be changed while a swap is open, so the two always agree.
        ref = cur or ls
        item["display_mode"] = ref["swap_mode"] if ref else v["swap_mode"]
        item["display_bp"] = cur["bp_config"] if cur else v["bp_config"]
        item["display_type"] = ref["vehicle_type"] if ref else v["vehicle_type"]
        out.append(item)
    return out


def vehicle_detail(conn, vin: str) -> dict:
    st = vehicle_states(conn, vin)
    if not st:
        raise ApiError(404, "VEHICLE_NOT_FOUND", f"Vehicle {vin} not found")
    fails = rows(conn, "SELECT txn_id,start_ts,end_ts,duration_sec,swap_mode,bp_config,station,failure_category,"
                       "failure_reason,error_code,failure_description,remarks FROM swaps WHERE vin=? "
                       "AND status='FAILED' ORDER BY start_ts DESC", (vin,))
    return {**st[0], "failure_history": fails}


# --------------------------------------------------------------------- sessions
def create_session(conn, s: SessionIn, actor) -> dict:
    now = clock.now_iso()
    with tx(conn):
        code = None
        for _ in range(20):
            code = f"TS-{s.testing_date.replace('-', '')}-{secrets.token_hex(2).upper()}"
            if not one(conn, "SELECT 1 x FROM test_sessions WHERE session_code=?", (code,)):
                break
        cur = conn.execute(
            "INSERT INTO test_sessions(session_code,testing_date,engineer,scope,vehicle_list,bp_configs,swap_modes,"
            "remarks,status,created_at) VALUES (?,?,?,?,?,?,?,?,'OPEN',?)",
            (code, s.testing_date, s.engineer.strip(), s.scope.strip(), json.dumps(s.vehicle_list),
             json.dumps(s.bp_configs), json.dumps([m.value for m in s.swap_modes]), s.remarks, now))
        audit(conn, actor, "SESSION_CREATED", "session", code, s.model_dump(mode="json"))
        sid = cur.lastrowid
    return get_session(conn, sid)


def _session_out(r: dict) -> dict:
    r = dict(r)
    for k in ("vehicle_list", "bp_configs", "swap_modes"):
        r[k] = json.loads(r[k] or "[]")
    return r


def get_session(conn, sid: int) -> dict:
    r = one(conn, "SELECT * FROM test_sessions WHERE id=?", (sid,))
    if not r:
        raise ApiError(404, "SESSION_NOT_FOUND", f"Session {sid} not found")
    out = _session_out(r)
    st = one(conn, "SELECT COUNT(*) total, SUM(status='SUCCESS') ok, SUM(status='FAILED') failed, "
                   "SUM(status IN ('IN_PROGRESS','AWAITING_RESULT')) open_count, SUM(status='VOIDED') voided, "
                   "AVG(CASE WHEN status IN ('SUCCESS','FAILED') THEN duration_sec END) avg_dur "
                   "FROM swaps WHERE session_id=?", (sid,))
    att = (st["ok"] or 0) + (st["failed"] or 0)
    out["stats"] = {"attempts": att, "successes": st["ok"] or 0, "failures": st["failed"] or 0,
                    "open": st["open_count"] or 0, "voided": st["voided"] or 0,
                    "success_rate": round(100 * (st["ok"] or 0) / att, 1) if att else None,
                    "avg_duration_sec": round(st["avg_dur"], 1) if st["avg_dur"] is not None else None}
    return out


def list_sessions(conn) -> list[dict]:
    return [get_session(conn, r["id"]) for r in
            rows(conn, "SELECT id FROM test_sessions ORDER BY created_at DESC")]


def close_session(conn, sid: int, actor) -> dict:
    with tx(conn):
        s = one(conn, "SELECT * FROM test_sessions WHERE id=?", (sid,))
        if not s:
            raise ApiError(404, "SESSION_NOT_FOUND", f"Session {sid} not found")
        if s["status"] == "CLOSED":
            raise ApiError(409, "SESSION_CLOSED", "Session already closed")
        if one(conn, "SELECT 1 x FROM swaps WHERE session_id=? AND status IN ('IN_PROGRESS','AWAITING_RESULT')", (sid,)):
            raise ApiError(409, "SESSION_HAS_OPEN_SWAPS", "Finish or void open swaps before closing the session")
        conn.execute("UPDATE test_sessions SET status='CLOSED', closed_at=? WHERE id=?", (clock.now_iso(), sid))
        audit(conn, actor, "SESSION_CLOSED", "session", s["session_code"])
    return get_session(conn, sid)


# ------------------------------------------------------------------------ swaps
def _txn_id(conn, now) -> str:
    for _ in range(50):
        t = f"SW-{now:%Y%m%d}-{secrets.token_hex(3).upper()}"
        if not one(conn, "SELECT 1 x FROM swaps WHERE txn_id=?", (t,)):
            return t
    raise ApiError(500, "TXN_ID_GENERATION", "Could not allocate transaction id")


def start_swap(conn, req: StartSwapIn, actor) -> dict:
    with tx(conn):
        now = clock.now()  # authoritative server timestamp, taken inside the write lock
        sess = one(conn, "SELECT * FROM test_sessions WHERE id=?", (req.session_id,))
        if not sess:
            raise ApiError(404, "SESSION_NOT_FOUND", f"Session {req.session_id} not found")
        if sess["status"] != "OPEN":
            raise ApiError(409, "SESSION_CLOSED", "Test session is closed")
        veh = one(conn, "SELECT * FROM vehicles WHERE vin=?", (req.vin,))
        if veh and not veh["active"]:
            raise ApiError(409, "VEHICLE_INACTIVE", f"Vehicle {req.vin} is inactive")
        if not veh:  # manual-entry VIN: register so per-vehicle state/history exist
            conn.execute(
                "INSERT INTO vehicles(vin,label,vehicle_type,swap_mode,bp_config,active,created_at,updated_at)"
                " VALUES (?,?,?,?,?,1,?,?)",
                (req.vin, None, req.vehicle_type.value, req.swap_mode.value, req.bp_config,
                 clock.iso(now), clock.iso(now)))
            audit(conn, actor, "VEHICLE_AUTO_REGISTERED", "vehicle", req.vin, {"via": "manual VIN entry"})
        if one(conn, "SELECT 1 x FROM swaps WHERE vin=? AND status IN ('IN_PROGRESS','AWAITING_RESULT')", (req.vin,)):
            raise ApiError(409, "SWAP_ALREADY_ACTIVE", f"Vehicle {req.vin} already has an open swap")
        last = _cooldown_row(conn, req.vin)
        if last:
            cd = cooldown_info(last["end_ts"], now)
            if cd["cooldown_active"]:
                raise ApiError(409, "COOLDOWN_ACTIVE",
                               f"Vehicle {req.vin} is in cooldown until {cd['cooldown_until']}",
                               next_swap_allowed_at=cd["cooldown_until"],
                               remaining_sec=cd["cooldown_remaining_sec"])
        # A registered vehicle always swaps with its saved BP configuration (Vehicle Management is the single source);
        # the BP sent by the browser is only used for a brand-new VIN being registered by this start.
        bp = veh["bp_config"] if veh else req.bp_config
        tid = _txn_id(conn, now)
        ts = clock.iso(now)
        conn.execute(
            "INSERT INTO swaps(txn_id,external_txn_id,vin,vehicle_type,swap_mode,bp_config,station,session_id,"
            "start_ts,status,started_by,created_at,updated_at) VALUES (?,?,?,?,?,?,?,?,?,'IN_PROGRESS',?,?,?)",
            (tid, (req.external_txn_id or "").strip() or None, req.vin, req.vehicle_type.value,
             req.swap_mode.value, bp, (req.station or "").strip() or None, req.session_id, ts,
             actor, ts, ts))
        # Start stamps no step: "Vehicle key switched off" and "Key fob inserted" are separate, independent buttons.
        audit(conn, actor, "SWAP_STARTED", "swap", tid, {"vin": req.vin, "start_ts": ts})
    return get_swap(conn, tid)


def _validate_failure(result: SwapResult, f: Optional[FailureIn]):
    if result == SwapResult.FAILED:
        missing = []
        if not f or not f.category:
            missing.append("failure.category")
        if not f or not (f.reason or "").strip():
            missing.append("failure.reason")
        if missing:
            raise ApiError(422, "FAILURE_DETAILS_REQUIRED",
                           "Failure classification and reason are mandatory for a failed swap", missing=missing)
    elif f and any([f.category, (f.reason or "").strip(), (f.error_code or "").strip(),
                    (f.description or "").strip()]):
        raise ApiError(422, "FAILURE_NOT_ALLOWED", "Failure details can only be supplied for a failed swap")


def _finalize(conn, row, result: SwapResult, f: Optional[FailureIn], remarks, ext, actor):
    _validate_failure(result, f)
    failed = result == SwapResult.FAILED
    conn.execute(
        "UPDATE swaps SET status=?, failure_category=?, failure_reason=?, error_code=?, failure_description=?, "
        "remarks=COALESCE(?,remarks), external_txn_id=COALESCE(?,external_txn_id), ended_by=COALESCE(ended_by,?), "
        "updated_at=? WHERE txn_id=?",
        (result.value, f.category.value if failed else None, (f.reason or "").strip() if failed else None,
         ((f.error_code or "").strip() or None) if failed else None,
         ((f.description or "").strip() or None) if failed else None,
         (remarks or "").strip() or None, (ext or "").strip() or None, actor, clock.now_iso(), row["txn_id"]))
    end_ts = one(conn, "SELECT end_ts FROM swaps WHERE txn_id=?", (row["txn_id"],))["end_ts"]
    steps.stamp(conn, row["txn_id"], steps.FAILED if failed else steps.COMPLETED, end_ts, actor, 99)
    audit(conn, actor, "SWAP_RESULT_RECORDED", "swap", row["txn_id"],
          {"result": result.value, "failure": f.model_dump(mode="json") if failed and f else None})


def end_swap(conn, txn_id: str, req: EndSwapIn, actor) -> dict:
    with tx(conn):
        now = clock.now()
        row = one(conn, "SELECT * FROM swaps WHERE txn_id=?", (txn_id,))
        if not row:
            raise ApiError(404, "SWAP_NOT_FOUND", f"Swap {txn_id} not found")
        if row["status"] != "IN_PROGRESS":
            raise ApiError(409, "SWAP_NOT_RUNNING", f"Swap {txn_id} is {row['status']}, not running")
        if req.result is not None:
            _validate_failure(req.result, req.failure)  # fail before touching the record
        if req.require_steps and req.result == SwapResult.SUCCESS:
            miss = steps.missing_steps(conn, row)
            if miss:
                raise ApiError(409, "STEPS_INCOMPLETE", "Record every step before marking the swap completed",
                               missing=[steps.LABELS[k] for k in miss])
        start = clock.parse(row["start_ts"])
        duration = max(0.0, round((now - start).total_seconds(), 3))
        conn.execute("UPDATE swaps SET end_ts=?, duration_sec=?, status='AWAITING_RESULT', ended_by=?, updated_at=? "
                     "WHERE txn_id=?", (clock.iso(now), duration, actor, clock.iso(now), txn_id))
        audit(conn, actor, "SWAP_ENDED", "swap", txn_id, {"end_ts": clock.iso(now), "duration_sec": duration})
        if req.result is not None:
            _finalize(conn, row, req.result, req.failure, req.remarks, req.external_txn_id, actor)
        elif req.remarks or req.external_txn_id:
            conn.execute("UPDATE swaps SET remarks=COALESCE(?,remarks), external_txn_id=COALESCE(?,external_txn_id) "
                         "WHERE txn_id=?", ((req.remarks or "").strip() or None,
                                            (req.external_txn_id or "").strip() or None, txn_id))
    return get_swap(conn, txn_id)


def record_result(conn, txn_id: str, req: ResultIn, actor) -> dict:
    with tx(conn):
        row = one(conn, "SELECT * FROM swaps WHERE txn_id=?", (txn_id,))
        if not row:
            raise ApiError(404, "SWAP_NOT_FOUND", f"Swap {txn_id} not found")
        if row["status"] != "AWAITING_RESULT":
            raise ApiError(409, "SWAP_NOT_AWAITING_RESULT",
                           f"Swap {txn_id} is {row['status']}; a result can only be recorded once after the swap ends")
        _finalize(conn, row, req.result, req.failure, req.remarks, req.external_txn_id, actor)
    return get_swap(conn, txn_id)


def void_swap(conn, txn_id: str, req: VoidIn, actor) -> dict:
    """Retire a swap that was started by mistake. Record is kept (never deleted) and audited;
    only a still-running swap can be voided, so a real completed attempt can never dodge cooldown."""
    with tx(conn):
        row = one(conn, "SELECT * FROM swaps WHERE txn_id=?", (txn_id,))
        if not row:
            raise ApiError(404, "SWAP_NOT_FOUND", f"Swap {txn_id} not found")
        if row["status"] != "IN_PROGRESS":
            raise ApiError(409, "SWAP_NOT_VOIDABLE", "Only a running swap can be voided")
        conn.execute("UPDATE swaps SET status='VOIDED', void_reason=?, updated_at=? WHERE txn_id=?",
                     (req.reason.strip(), clock.now_iso(), txn_id))
        audit(conn, actor, "SWAP_VOIDED", "swap", txn_id, {"reason": req.reason})
    return get_swap(conn, txn_id)


def get_swap(conn, txn_id: str) -> dict:
    r = one(conn, "SELECT s.*, t.session_code FROM swaps s JOIN test_sessions t ON t.id=s.session_id "
                  "WHERE s.txn_id=?", (txn_id,))
    if not r:
        raise ApiError(404, "SWAP_NOT_FOUND", f"Swap {txn_id} not found")
    r["server_now"] = clock.now_iso()
    steps.attach(conn, [r])
    return r


def list_swaps(conn, f, limit=200, offset=0, order="desc"):
    from .queries import swap_where
    where, params = swap_where(f, include_open=True)
    total = one(conn, f"SELECT COUNT(*) n FROM swaps s WHERE {where}", params)["n"]
    data = rows(conn, f"SELECT s.*, t.session_code FROM swaps s JOIN test_sessions t ON t.id=s.session_id "
                      f"WHERE {where} ORDER BY s.start_ts {'ASC' if order == 'asc' else 'DESC'} LIMIT ? OFFSET ?",
                (*params, limit, offset))
    steps.attach(conn, data)
    return {"total": total, "items": data, "server_now": clock.now_iso()}
