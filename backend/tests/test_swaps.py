import sqlite3
import threading

import pytest

from app import clock, config
from conftest import FAIL, VIN1, VIN2, VIN3


# ------------------------------------------------------------ P1: vehicles & basics
def test_register_vehicle_and_validation(client):
    r = client.post("/api/vehicles", json={"vin": VIN1.lower(), "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2})
    assert r.status_code == 201 and r.json()["vin"] == VIN1 and r.json()["status"] == "AVAILABLE"
    assert client.post("/api/vehicles", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2}).status_code == 409
    for bad in ({"vin": "SHORT"}, {"vin": VIN2, "bp_config": 4}, {"vin": VIN2, "vehicle_type": "X"}):
        body = {"vin": VIN2, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2, **bad}
        r = client.post("/api/vehicles", json=body)
        assert r.status_code == 422 and r.json()["detail"]["code"] == "VALIDATION_ERROR"


def test_start_requires_valid_open_session(client, ops):
    body = {"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 1, "session_id": 999}
    assert client.post("/api/swaps/start", json=body).status_code == 404
    s = ops.new_session()
    client.post(f"/api/sessions/{s['id']}/close")
    body["session_id"] = s["id"]
    r = client.post("/api/swaps/start", json=body)
    assert r.status_code == 409 and r.json()["detail"]["code"] == "SESSION_CLOSED"


def test_start_end_success_duration_and_unique_ids(client, ops):
    a = ops.start(VIN1)
    assert a["status"] == "IN_PROGRESS" and a["start_ts"].endswith("Z") and a["txn_id"].startswith("SW-")
    b = ops.start(VIN2)
    assert a["txn_id"] != b["txn_id"]
    clock.advance_test_clock(95)
    ended = ops.end(a["txn_id"])
    assert ended["status"] == "AWAITING_RESULT"
    assert 95 <= ended["duration_sec"] < 97
    expect = (clock.parse(ended["end_ts"]) - clock.parse(ended["start_ts"])).total_seconds()
    assert abs(ended["duration_sec"] - expect) < 0.01          # Duration = End - Start
    done = ops.result(a["txn_id"], "SUCCESS")
    assert done["status"] == "SUCCESS" and done["failure_reason"] is None


def test_auto_register_manual_vin(client, ops):
    ops.start("ZZ9ABCDEFGH123456")
    assert client.get("/api/vehicles/ZZ9ABCDEFGH123456").status_code == 200


def test_independent_vehicles_run_simultaneously(client, ops):
    a, b, c = ops.start(VIN1), ops.start(VIN2, mode="OFFLINE", bp=3), ops.start(VIN3, vtype="RETAIL")
    states = {v["vin"]: v for v in client.get("/api/vehicles").json()["items"]}
    assert all(states[v]["status"] == "IN_PROGRESS" for v in (VIN1, VIN2, VIN3))
    ops.end(b["txn_id"], "FAILED", FAIL)
    states = {v["vin"]: v for v in client.get("/api/vehicles").json()["items"]}
    assert states[VIN2]["status"] == "FAILED"                      # red
    assert states[VIN1]["status"] == "IN_PROGRESS" and states[VIN3]["status"] == "IN_PROGRESS"
    assert states[VIN1]["cooldown_active"] is False                # no interference


# ------------------------------------------------------------ P2: cooldown
def test_cooldown_enforced_900s_and_other_vehicles_free(client, ops):
    s = ops.start(VIN1)
    clock.advance_test_clock(60)
    ended = ops.end(s["txn_id"], "SUCCESS")
    r = client.post("/api/swaps/start", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE",
                                              "bp_config": 2, "session_id": ops.session["id"]})
    assert r.status_code == 409
    d = r.json()["detail"]
    assert d["code"] == "COOLDOWN_ACTIVE" and 0 < d["remaining_sec"] <= 900
    expected_until = clock.iso(clock.parse(ended["end_ts"]) + __import__("datetime").timedelta(seconds=900))
    assert d["next_swap_allowed_at"] == expected_until
    ops.start(VIN2)                                                 # other VIN unaffected
    clock.advance_test_clock(890)
    ops.start(VIN1, expect=409)                                     # still locked at ~14:50
    clock.advance_test_clock(15)
    ops.start(VIN1)                                                 # unlocked after 15 min


def test_cooldown_state_card(client, ops):
    s = ops.start(VIN1)
    ops.end(s["txn_id"], "SUCCESS")
    v = client.get("/api/vehicles/" + VIN1).json()
    assert v["status"] == "COOLDOWN" and v["cooldown_active"] and v["next_swap_allowed_at"]
    assert 895 < v["cooldown_remaining_sec"] <= 900
    clock.advance_test_clock(901)
    v = client.get("/api/vehicles/" + VIN1).json()
    assert v["status"] == "AVAILABLE" and not v["cooldown_active"]


def test_cooldown_applies_after_failed_swap_too(client, ops):
    s = ops.start(VIN1)
    ops.end(s["txn_id"], "FAILED", FAIL)
    ops.start(VIN1, expect=409)


def test_cooldown_anchored_on_end_not_result_entry(client, ops):
    """Cooldown runs from the authoritative end timestamp even if the result is entered later."""
    s = ops.start(VIN1)
    ended = ops.end(s["txn_id"])
    clock.advance_test_clock(600)                                   # tester takes 10 min to enter result
    ops.result(s["txn_id"], "SUCCESS")
    v = client.get("/api/vehicles/" + VIN1).json()
    assert 290 < v["cooldown_remaining_sec"] < 310


def test_one_open_swap_per_vin(client, ops):
    s = ops.start(VIN1)
    r = ops.start(VIN1, expect=409)
    assert r["detail"]["code"] == "SWAP_ALREADY_ACTIVE"
    ops.end(s["txn_id"])                                            # awaiting result still blocks
    ops.start(VIN1, expect=409)


def test_concurrent_start_same_vin_only_one_wins(env):
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as c:
        sid = c.post("/api/sessions", json={"testing_date": "2026-12-08", "engineer": "e", "scope": "s"}).json()["id"]
        results = []
        body = {"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2, "session_id": sid}

        def go():
            results.append(c.post("/api/swaps/start", json=body).status_code)
        ts = [threading.Thread(target=go) for _ in range(8)]
        [t.start() for t in ts]; [t.join() for t in ts]
        assert sorted(results) == [201] + [409] * 7
        assert c.get("/api/swaps").json()["total"] == 1


def test_failure_details_mandatory(client, ops):
    s = ops.start(VIN1)
    r = ops.end(s["txn_id"], "FAILED", None, expect=422)
    assert r["detail"]["code"] == "FAILURE_DETAILS_REQUIRED"
    # nothing was changed by the rejected request
    assert client.get(f"/api/swaps/{s['txn_id']}").json()["status"] == "IN_PROGRESS"
    ops.end(s["txn_id"], "FAILED", {"category": "HARDWARE"}, expect=422)          # reason missing
    ops.end(s["txn_id"], "FAILED", {"reason": "x"}, expect=422)                   # category missing
    ended = ops.end(s["txn_id"])
    assert ended["status"] == "AWAITING_RESULT"
    ops.result(s["txn_id"], "FAILED", {"category": "OTHER", "reason": "  "}, expect=422)
    done = ops.result(s["txn_id"], "FAILED", FAIL)
    assert done["status"] == "FAILED" and done["failure_category"] == "HARDWARE" and done["error_code"] == "E101"


def test_success_cannot_carry_failure_details_and_no_silent_success(client, ops):
    s = ops.start(VIN1)
    ops.end(s["txn_id"], "SUCCESS", FAIL, expect=422)
    ended = ops.end(s["txn_id"])
    assert ended["status"] == "AWAITING_RESULT"                     # never silently SUCCESS
    ops.result(s["txn_id"], "SUCCESS", FAIL, expect=422)
    ops.result(s["txn_id"], "SUCCESS")
    ops.result(s["txn_id"], "FAILED", FAIL, expect=409)             # result recorded once only
    ops.end(s["txn_id"], expect=409)


def test_awaiting_result_persists_and_is_not_successful_in_kpis(client, ops):
    s = ops.start(VIN1)
    ops.end(s["txn_id"])
    k = client.get("/api/dashboard/overview").json()["kpis"]
    assert k["total_attempts"] == 0 and k["successful"] == 0 and k["open_swaps"] == 1


def test_void_running_swap(client, ops):
    s = ops.start(VIN1)
    assert client.post(f"/api/swaps/{s['txn_id']}/void", json={"reason": "x"}).status_code == 422
    r = client.post(f"/api/swaps/{s['txn_id']}/void", json={"reason": "Started by mistake"})
    assert r.json()["status"] == "VOIDED"
    ops.start(VIN1)                                                 # voided attempt triggers no cooldown
    s2 = ops.start(VIN2)
    ops.end(s2["txn_id"])
    assert client.post(f"/api/swaps/{s2['txn_id']}/void", json={"reason": "too late"}).status_code == 409
    assert client.get("/api/dashboard/overview").json()["kpis"]["total_attempts"] == 0


def test_session_close_requires_no_open_swaps(client, ops):
    s = ops.start(VIN1)
    assert client.post(f"/api/sessions/{ops.session['id']}/close").status_code == 409
    ops.end(s["txn_id"], "SUCCESS")
    assert client.post(f"/api/sessions/{ops.session['id']}/close").json()["status"] == "CLOSED"


# ------------------------------------------------------------ restart / refresh recovery
def test_cooldown_and_open_swap_survive_backend_restart(env):
    from fastapi.testclient import TestClient
    from app.main import app
    with TestClient(app) as c1:
        sid = c1.post("/api/sessions", json={"testing_date": "2026-12-08", "engineer": "e", "scope": "s"}).json()["id"]
        base = {"vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2, "session_id": sid}
        a = c1.post("/api/swaps/start", json={**base, "vin": VIN1}).json()
        c1.post(f"/api/swaps/{a['txn_id']}/end", json={"result": "SUCCESS"})
        b = c1.post("/api/swaps/start", json={**base, "vin": VIN2}).json()
        before = {v["vin"]: v for v in c1.get("/api/vehicles").json()["items"]}
    # brand-new app instance / connection pool on the same DB file
    with TestClient(app) as c2:
        after = {v["vin"]: v for v in c2.get("/api/vehicles").json()["items"]}
        assert after[VIN1]["status"] == "COOLDOWN"
        assert after[VIN1]["cooldown_until"] == before[VIN1]["cooldown_until"]
        assert after[VIN2]["status"] == "IN_PROGRESS" and after[VIN2]["current_swap"]["start_ts"] == b["start_ts"]
        r = c2.post("/api/swaps/start", json={**base, "vin": VIN1})
        assert r.status_code == 409 and r.json()["detail"]["code"] == "COOLDOWN_ACTIVE"


# ------------------------------------------------------------ integrity (DB level)
def test_db_triggers_protect_records(client, ops, env):
    s = ops.swap(VIN1, "SUCCESS", advance_after=0)
    con = sqlite3.connect(env / "t.db")
    for sql in ("UPDATE swaps SET status='FAILED' WHERE txn_id=?", "UPDATE swaps SET start_ts='2020-01-01T00:00:00.000Z' WHERE txn_id=?",
                "DELETE FROM swaps WHERE txn_id=?"):
        with pytest.raises(sqlite3.DatabaseError):
            con.execute(sql, (s["txn_id"],))
    with pytest.raises(sqlite3.DatabaseError):
        con.execute("DELETE FROM audit_log")


def test_db_unique_open_swap_index(client, ops, env):
    s = ops.start(VIN1)
    con = sqlite3.connect(env / "t.db")
    with pytest.raises(sqlite3.IntegrityError):
        con.execute("INSERT INTO swaps(txn_id,vin,vehicle_type,swap_mode,bp_config,session_id,start_ts,status,created_at,updated_at)"
                    " VALUES ('X1',?,'FLEET','ONLINE',1,?, '2026-01-01T00:00:00.000Z','IN_PROGRESS','x','x')",
                    (VIN1, ops.session["id"]))
    with pytest.raises(sqlite3.IntegrityError):  # FAILED without reason is rejected by CHECK
        con.execute("UPDATE swaps SET status='FAILED', end_ts='2026-01-01T00:00:00.000Z', duration_sec=1 WHERE txn_id=?", (s["txn_id"],))


def test_audit_trail_records_actions(client, ops):
    s = ops.start(VIN1)
    ops.end(s["txn_id"], "FAILED", FAIL)
    actions = [a["action"] for a in client.get("/api/audit").json()["items"]]
    for a in ("SESSION_CREATED", "VEHICLE_AUTO_REGISTERED", "SWAP_STARTED", "SWAP_ENDED", "SWAP_RESULT_RECORDED"):
        assert a in actions


def test_history_filters_and_export(client, ops):
    ops.swap(VIN1, "SUCCESS", mode="ONLINE")
    ops.swap(VIN2, "FAILED", failure=FAIL, mode="OFFLINE")
    assert client.get("/api/swaps?mode=OFFLINE").json()["total"] == 1
    assert client.get("/api/swaps?status=FAILED").json()["items"][0]["vin"] == VIN2
    assert client.get("/api/swaps?mode=BAD").status_code == 422
    assert client.get("/api/swaps?date_from=not-a-date").status_code == 422
    csv_text = client.get("/api/swaps/export.csv").text
    assert csv_text.count("\n") == 3 and "txn_id" in csv_text


def test_websocket_broadcasts_swap_events(client, ops):
    with client.websocket_connect("/ws") as ws:
        assert ws.receive_json()["type"] == "hello"
        ops.start(VIN1)
        types = []
        for _ in range(5):
            msg = ws.receive_json()
            types.append(msg["type"])
            if msg["type"] == "swap_started":
                assert msg["vin"] == VIN1 and "server_now" in msg
                break
        assert "swap_started" in types
