import io

from openpyxl import load_workbook

from app import clock
from conftest import VIN1, VIN2


def step(client, txn, key, expect=200):
    r = client.post(f"/api/swaps/{txn}/step", json={"key": key})
    assert r.status_code == expect, r.text
    return r.json()


KEYS = ("VEHICLE_KEY_OFF", "KEY_FOB_INSERTED")


def test_start_stamps_nothing_and_plan_for_bp_counts(client, ops):
    one = ops.start(VIN1, bp=1)
    assert [s["key"] for s in one["steps"]] == ["VEHICLE_KEY_OFF", "KEY_FOB_INSERTED", "TOTP_BLE_RECEIVED",
                                                "BP1_IN_STATION", "BP1_FROM_STATION", "SWAP_COMPLETED", "SWAP_FAILED"]
    assert not any(s["done"] for s in one["steps"])  # Start stamps no step
    assert one["next_step"] == "VEHICLE_KEY_OFF"
    three = ops.start(VIN2, bp=3)
    keys = [s["key"] for s in three["steps"]]
    assert keys == ["VEHICLE_KEY_OFF", "KEY_FOB_INSERTED", "TOTP_BLE_RECEIVED", "BP1_IN_STATION", "BP2_IN_STATION",
                    "BP3_IN_STATION", "BP1_FROM_STATION", "BP2_FROM_STATION", "BP3_FROM_STATION", "SWAP_COMPLETED",
                    "SWAP_FAILED"]


def test_key_off_and_key_fob_are_independent(client, ops):
    t = ops.start(VIN1, bp=1)["txn_id"]
    clock.advance_test_clock(4)
    s = step(client, t, "VEHICLE_KEY_OFF")
    by = {x["key"]: x for x in s["steps"]}
    assert by["VEHICLE_KEY_OFF"]["done"] and not by["KEY_FOB_INSERTED"]["done"]  # key off never records key fob
    assert s["next_step"] == "KEY_FOB_INSERTED"
    assert step(client, t, "VEHICLE_KEY_OFF", 409)["detail"]["code"] == "STEP_ALREADY_RECORDED"
    clock.advance_test_clock(6)
    s = step(client, t, "KEY_FOB_INSERTED")
    by = {x["key"]: x for x in s["steps"]}
    assert by["KEY_FOB_INSERTED"]["done"] and by["KEY_FOB_INSERTED"]["ts"] != by["VEHICLE_KEY_OFF"]["ts"]
    assert 5 <= by["KEY_FOB_INSERTED"]["since_prev_sec"] < 7 and 3 <= by["VEHICLE_KEY_OFF"]["since_start_sec"] < 5
    assert step(client, t, "KEY_FOB_INSERTED", 409)["detail"]["code"] == "STEP_ALREADY_RECORDED"
    # key fob cannot be recorded before key off on another swap, and does not record key off
    u = ops.start(VIN2, bp=1)["txn_id"]
    r = step(client, u, "KEY_FOB_INSERTED", 409)
    assert r["detail"]["code"] == "STEP_OUT_OF_ORDER" and r["detail"]["expected"] == "VEHICLE_KEY_OFF"
    assert not any(x["done"] for x in client.get(f"/api/swaps/{u}").json()["steps"])


def test_legacy_swap_keeps_its_original_steps(client, ops):
    """Swaps recorded before the key-off step (key fob stamped by Start, seq 0) read exactly as before."""
    import sqlite3
    from app import config
    t = ops.start(VIN1, bp=1)
    conn = sqlite3.connect(config.db_path())
    conn.execute("INSERT INTO swap_events(txn_id,step_key,seq,ts,recorded_by) VALUES (?,?,0,?,?)",
                 (t["txn_id"], "KEY_FOB_INSERTED", t["start_ts"], "legacy"))
    conn.commit()
    conn.close()
    d = client.get(f"/api/swaps/{t['txn_id']}").json()
    assert [s["key"] for s in d["steps"]][:2] == ["KEY_FOB_INSERTED", "TOTP_BLE_RECEIVED"]
    assert d["steps"][0]["done"] and d["next_step"] == "TOTP_BLE_RECEIVED"
    step(client, t["txn_id"], "TOTP_BLE_RECEIVED")
    assert step(client, t["txn_id"], "VEHICLE_KEY_OFF", 422)["detail"]["code"] == "UNKNOWN_STEP"


def test_steps_must_be_in_order_and_once(client, ops):
    t = ops.start(VIN1, bp=2)["txn_id"]
    r = step(client, t, "BP1_IN_STATION", 409)
    assert r["detail"]["code"] == "STEP_OUT_OF_ORDER" and r["detail"]["expected"] == "VEHICLE_KEY_OFF"
    for k in KEYS:
        step(client, t, k)
    clock.advance_test_clock(5)
    s = step(client, t, "TOTP_BLE_RECEIVED")
    assert s["steps"][2]["done"] and 5 <= s["steps"][2]["since_prev_sec"] < 7
    assert step(client, t, "TOTP_BLE_RECEIVED", 409)["detail"]["code"] == "STEP_ALREADY_RECORDED"
    assert step(client, t, "BP3_IN_STATION", 422)["detail"]["code"] == "UNKNOWN_STEP"  # 2 BP swap has no 3rd BP
    assert step(client, t, "SWAP_COMPLETED", 422)["detail"]["code"] == "UNKNOWN_STEP"  # not a stamp button


def test_completed_requires_all_steps_failed_always_allowed(client, ops):
    t = ops.start(VIN1, bp=2)["txn_id"]
    r = client.post(f"/api/swaps/{t}/end", json={"result": "SUCCESS", "require_steps": True})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "STEPS_INCOMPLETE"
    for k in KEYS + ("TOTP_BLE_RECEIVED", "BP1_IN_STATION", "BP2_IN_STATION", "BP1_FROM_STATION", "BP2_FROM_STATION"):
        clock.advance_test_clock(3)
        s = step(client, t, k)
    assert s["steps_ready_to_complete"] is True
    clock.advance_test_clock(4)
    r = client.post(f"/api/swaps/{t}/end", json={"result": "SUCCESS", "require_steps": True})
    assert r.status_code == 200
    d = r.json()
    done = {x["key"]: x for x in d["steps"]}
    assert done["SWAP_COMPLETED"]["done"] and done["SWAP_COMPLETED"]["ts"] == d["end_ts"] and not done["SWAP_FAILED"]["done"]
    assert step(client, t, "TOTP_BLE_RECEIVED", 409)["detail"]["code"] == "SWAP_NOT_RUNNING"

    # failure is possible mid-way (only the first steps done)
    f = ops.start(VIN2, bp=3)["txn_id"]
    step(client, f, "VEHICLE_KEY_OFF")
    ended = client.post(f"/api/swaps/{f}/end", json={}).json()
    r = client.post(f"/api/swaps/{f}/result", json={"result": "FAILED", "failure": {"category": "HARDWARE", "reason": "latch"}})
    assert r.status_code == 200
    d = client.get(f"/api/swaps/{f}").json()
    sd = {x["key"]: x for x in d["steps"]}
    assert sd["SWAP_FAILED"]["done"] and sd["SWAP_FAILED"]["ts"] == ended["end_ts"] and not sd["SWAP_COMPLETED"]["done"]


def test_stats_and_xlsx_export(client, ops):
    t = ops.start(VIN1, bp=1)["txn_id"]
    step(client, t, "VEHICLE_KEY_OFF")
    step(client, t, "KEY_FOB_INSERTED")
    clock.advance_test_clock(10)
    step(client, t, "TOTP_BLE_RECEIVED")
    step(client, t, "BP1_IN_STATION")
    step(client, t, "BP1_FROM_STATION")
    clock.advance_test_clock(20)
    client.post(f"/api/swaps/{t}/end", json={"result": "SUCCESS", "require_steps": True})
    running = ops.start(VIN2, bp=1)["txn_id"]
    stats = client.get("/api/analytics/steps").json()
    assert stats["swaps"] == 1 and 29 <= stats["avg_total_sec"] <= 32
    totp = next(s for s in stats["steps"] if s["key"] == "TOTP_BLE_RECEIVED")
    assert 9 <= totp["avg_since_prev_sec"] <= 12
    r = client.get("/api/swaps/export.xlsx?tz=330")
    assert r.status_code == 200 and r.content[:2] == b"PK"
    wb = load_workbook(io.BytesIO(r.content))
    ws = wb["Swap step timing"]
    hdr = [c.value for c in ws[6]]
    assert "Overall time taken (hh:mm:ss)" in hdr and "Vehicle key switched off — time" in hdr and "Key fob inserted — time" in hdr
    rows = {ws.cell(n, 1).value: n for n in range(7, ws.max_row + 1)}
    assert t in rows and running in rows
    assert ws.cell(rows[t], hdr.index("Overall time taken (hh:mm:ss)") + 1).value == "00:00:30"
    assert ws.cell(rows[running], hdr.index("Running now?") + 1).value.startswith("yes")
    assert ws["B2"].value is not None  # export (current) time
    assert "Average per step" in wb.sheetnames


def test_step_records_are_append_only(client, ops):
    import sqlite3
    from app import config
    step(client, ops.start(VIN1, bp=1)["txn_id"], "VEHICLE_KEY_OFF")  # Start stamps nothing; record one step
    conn = sqlite3.connect(config.db_path())
    for sql in ("DELETE FROM swap_events", "UPDATE swap_events SET ts='x'"):
        try:
            conn.execute(sql)
            assert False, sql
        except sqlite3.DatabaseError as e:
            assert "append-only" in str(e)
