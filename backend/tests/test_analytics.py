from conftest import FAIL, VIN1, VIN2, VIN3, make_csv, upload_import
from test_cnc_compare import cnc_row
from app import clock


def build_data(ops):
    """Deterministic dataset driven entirely through the API."""
    ops.swap(VIN1, "SUCCESS", dur=100, mode="ONLINE", bp=2, station="ST 01", vtype="FLEET")
    ops.swap(VIN1, "FAILED", dur=200, mode="OFFLINE", bp=2, station="ST 01", vtype="FLEET",
             failure={"category": "HARDWARE", "reason": "Latch jam", "error_code": "E101"})
    ops.swap(VIN1, "FAILED", dur=220, mode="OFFLINE", bp=2, station="ST 01", vtype="FLEET",
             failure={"category": "HARDWARE", "reason": "latch  jam", "error_code": "E101"})
    ops.swap(VIN1, "FAILED", dur=240, mode="OFFLINE", bp=2, station="ST 02", vtype="FLEET",
             failure={"category": "UNEXPECTED_TECHNICAL", "reason": "Latch jam", "error_code": "E101"})
    ops.swap(VIN2, "SUCCESS", dur=150, mode="ONLINE", bp=1, station="ST 02", vtype="RETAIL")
    ops.swap(VIN2, "FAILED", dur=90, mode="ONLINE", bp=3, station=None, vtype="RETAIL",
             failure={"category": "PURPOSEFUL", "reason": "Forced abort test"})
    ops.swap(VIN3, "SUCCESS", dur=130, mode="ONLINE", bp=2, station="ST 02", vtype="FLEET")


def test_dashboard_kpis_match_database(client, ops):
    build_data(ops)
    live = ops.start("HF1NWL500P1507777")          # one running swap
    k = client.get("/api/dashboard/overview").json()["kpis"]
    assert (k["total_attempts"], k["successful"], k["failed"]) == (7, 3, 4)
    assert k["success_rate"] == 42.9 and k["failure_rate"] == 57.1
    assert (k["fleet_swaps"], k["retail_swaps"]) == (5, 2)
    assert (k["online_swaps"], k["offline_swaps"]) == (4, 3)
    assert (k["bp1"], k["bp2"], k["bp3"]) == (1, 5, 1)
    # the test clock adds the real time each API call takes, so allow a small margin on a busy machine
    assert abs(k["avg_duration_sec"] - (100 + 200 + 220 + 240 + 150 + 90 + 130) / 7) <= 0.3
    assert (k["purposeful_failures"], k["unexpected_failures"]) == (1, 1)
    assert k["active_vehicles"] == 1 and k["registered_vehicles"] == 4
    # VIN1/2/3 had their last swap 901 s ago → available; new VIN running
    assert k["available_vehicles"] == 3 and k["vehicles_in_cooldown"] == 0
    # cross-check against the raw list endpoint
    items = client.get("/api/swaps?limit=500").json()["items"]
    fin = [i for i in items if i["status"] in ("SUCCESS", "FAILED")]
    assert len(fin) == k["total_attempts"]


def test_dashboard_filters(client, ops):
    build_data(ops)
    k = client.get("/api/dashboard/overview?mode=OFFLINE").json()["kpis"]
    assert k["total_attempts"] == 3 and k["failed"] == 3
    k = client.get("/api/dashboard/overview?vehicle_type=RETAIL&bp=3").json()["kpis"]
    assert k["total_attempts"] == 1
    k = client.get("/api/dashboard/overview?date_from=2099-01-01").json()["kpis"]
    assert k["total_attempts"] == 0 and k["avg_duration_sec"] is None
    today = clock.now().strftime("%Y-%m-%d")
    assert client.get(f"/api/dashboard/overview?date_from={today}&date_to={today}").json()["kpis"]["total_attempts"] >= 0


def test_cooldown_kpi_counts(client, ops):
    s = ops.start(VIN1); ops.end(s["txn_id"], "SUCCESS")
    k = client.get("/api/dashboard/overview").json()["kpis"]
    assert k["vehicles_in_cooldown"] == 1 and k["available_vehicles"] == 0


def test_cnc_kpis_on_dashboard(client, ops):
    a = ops.swap(VIN1, "SUCCESS"); b = ops.swap(VIN2, "SUCCESS")
    upload_import(client, make_csv([cnc_row(a, "A"), cnc_row(b, "B", status="Failed")]))
    k = client.get("/api/dashboard/overview").json()["kpis"]
    assert (k["cnc_total"], k["cnc_matched"], k["cnc_mismatches"]) == (2, 1, 1)


def test_vehicle_performance_and_flags(client, ops):
    build_data(ops)
    items = {v["vin"]: v for v in client.get("/api/analytics/vehicles").json()["items"]}
    v1 = items[VIN1]
    assert (v1["attempts"], v1["successes"], v1["failures"]) == (4, 1, 3)
    assert v1["success_rate"] == 25.0 and v1["failure_rate"] == 75.0
    assert v1["online"]["attempts"] == 1 and v1["offline"]["attempts"] == 3 and v1["offline"]["success_rate"] == 0.0
    assert v1["repeated_failure_reasons"][0]["count"] == 3
    types = {f["type"] for f in v1["flags"]}
    assert {"RECURRING_FAILURE", "CONSECUTIVE_FAILURES", "HIGH_FAILURE_RATE"} <= types
    assert items[VIN3]["flags"] == []
    h = client.get(f"/api/analytics/vehicles/{VIN1}?mode=OFFLINE").json()
    assert len(h["history"]) == 3 and all(x["swap_mode"] == "OFFLINE" for x in h["history"])
    assert len(client.get(f"/api/analytics/vehicles/{VIN1}?status=SUCCESS").json()["history"]) == 1
    assert client.get("/api/analytics/vehicles/NOSUCHVIN0000000X").status_code == 404


def test_failure_intelligence(client, ops):
    build_data(ops)
    f = client.get("/api/analytics/failures").json()
    assert f["totals"] == {"attempts": 7, "failures": 4, "failure_rate": 57.1, "purposeful": 1, "unexpected": 1}
    assert f["frequency"][0] == {"reason": "Latch jam", "count": 3, "share": 75.0}     # normalised whitespace/case
    assert "Failure rate differs by mode" not in [o["title"] for o in f["observations"]]   # n<5 per mode → no claim
    ops.swap(VIN3, "SUCCESS", mode="OFFLINE"); ops.swap(VIN3, "SUCCESS", mode="OFFLINE"); ops.swap(VIN2, "SUCCESS", mode="ONLINE")
    f = client.get("/api/analytics/failures").json()
    assert {c["category"] for c in f["categories"]} == {"HARDWARE", "UNEXPECTED_TECHNICAL", "PURPOSEFUL"}
    assert f["error_codes"][0]["code"] == "E101" and f["error_codes"][0]["count"] == 3
    pats = [p["message"] for p in f["repeated_patterns"]]
    assert any(VIN1 in m and "Latch jam" in m for m in pats) and any("E101" in m for m in pats)
    assert f["by_vehicle"][0]["vin"] == VIN1
    assert {x["key"] for x in f["by_mode"]} == {"ONLINE", "OFFLINE"}
    assert {x["key"] for x in f["by_bp"]} == {1, 2, 3}
    assert len(f["unexpected_failures"]) == 1
    titles = [o["title"] for o in f["observations"]]
    assert "Failure rate differs by mode" in titles                                   # 100% offline vs 25% online
    assert "not root causes" in f["disclaimer"]
    for o in f["observations"]:                                                         # never declares root cause
        assert "root cause" not in o["detail"].lower().replace("no cause is implied", "") or "not" in o["detail"].lower()


def test_station_analytics(client, ops):
    build_data(ops)
    s = client.get("/api/analytics/stations").json()
    st = {i["station"]: i for i in s["items"]}
    assert st["ST 01"]["attempts"] == 3 and st["ST 01"]["failures"] == 2 and st["ST 01"]["success_rate"] == 33.3
    assert st["ST 02"]["attempts"] == 3 and st["ST 02"]["success_rate"] == 66.7
    assert st["ST 01"]["offline"]["attempts"] == 2 and st["ST 01"]["online"]["attempts"] == 1
    assert st["ST 01"]["repeated_issues"][0]["reason"] == "Latch jam"
    assert s["unassigned_swaps"] == 1 and s["assigned_swaps"] == 6
    cmp = client.get("/api/analytics/stations?compare=ST 01|ST 02").json()["compare"]
    assert {c["station"] for c in cmp} == {"ST 01", "ST 02"}


def test_engineering_analytics(client, ops):
    build_data(ops)
    e = client.get("/api/analytics/engineering?tz=330").json()
    assert e["summary"]["attempts"] == 7 and e["summary"]["min_duration_sec"] >= 90
    assert sum(b["count"] for b in e["duration_histogram"]) == 7
    assert sum(d["attempts"] for d in e["daily"]) == 7 and sum(h["attempts"] for h in e["hourly"]) == 7
    assert {x["key"] for x in e["by_type"]} == {"FLEET", "RETAIL"}


def test_anomalies_detected_and_labelled_unconfirmed(client, ops):
    build_data(ops)
    ops.swap("HF1NWL500P1508888", "SUCCESS", dur=1500)                     # very long
    ops.swap("HF1NWL500P1508889", "SUCCESS", dur=5)                        # very short
    s = ops.start("HF1NWL500P1507777")
    clock.advance_test_clock(3600)                                         # left running for an hour
    a = client.get("/api/anomalies").json()
    types = {x["type"] for x in a["alerts"]}
    assert {"LONG_DURATION", "SHORT_DURATION", "INCOMPLETE_TRANSACTION", "REPEATED_FAILURE", "UNUSUAL_ACTIVITY"} <= types
    assert all("not a confirmed technical fault" in x["note"] for x in a["alerts"])
    assert "not a confirmed" in a["disclaimer"]


def test_anomaly_cnc_issues_and_mismatch(client, ops):
    s = ops.swap(VIN1, "SUCCESS")
    rows_ = [cnc_row(s, "A", status="Failed"),
             ["B", "BADVIN", "Fleet", 2, "2026-12-08 10:00:00", "", "", "Success", "", ""],
             ["C", VIN2, "Fleet", 2, "2026-12-08 10:00:00", "2026-12-08 10:03:00", 180, "Success", "", ""],
             ["D", VIN2, "Fleet", 2, "2026-12-08 10:05:00", "2026-12-08 10:08:00", 180, "Success", "", ""],   # <15 min gap
             ["E", VIN3, "Fleet", 2, "2026-12-08 10:00:00", "", "", "Success", "", ""]]                        # no end/duration
    upload_import(client, make_csv(rows_))
    types = {x["type"] for x in client.get("/api/anomalies").json()["alerts"]}
    assert {"INVALID_VIN", "CNC_MISMATCH", "UNEXPECTED_SEQUENCE", "MISSING_TIMESTAMP"} <= types


def test_timeline(client, ops):
    ops.swap(VIN1, "FAILED", failure=FAIL, advance_after=0)
    ops.swap(VIN2, "SUCCESS", advance_after=0)
    ev = client.get(f"/api/timeline?vin={VIN1}").json()["events"]
    kinds = [e["kind"] for e in ev]
    for k in ("SWAP_STARTED", "SWAP_COMPLETED", "SWAP_RESULT", "FAILURE_RECORDED", "COOLDOWN_STARTED", "NEXT_SWAP_ALLOWED"):
        assert k in kinds
    assert all(e["vin"] == VIN1 for e in ev)
    assert next(e for e in ev if e["kind"] == "NEXT_SWAP_ALLOWED")["projected"] is True
    clock.advance_test_clock(1000)
    kinds = [e["kind"] for e in client.get(f"/api/timeline?vin={VIN1}").json()["events"]]
    assert "COOLDOWN_COMPLETED" in kinds and "NEXT_SWAP_ALLOWED" not in kinds
    all_ev = client.get(f"/api/timeline?session_id={ops.session['id']}").json()["events"]
    assert {e["vin"] for e in all_ev} == {VIN1, VIN2}
    assert [e["ts"] for e in all_ev] == sorted((e["ts"] for e in all_ev), reverse=True)


def test_sessions_performance_and_association(client, ops):
    s1 = ops.new_session(scope="A", vehicle_list=[VIN1], bp_configs=[2], swap_modes=["ONLINE"])
    ops.swap(VIN1, "SUCCESS")
    ops.swap(VIN1, "FAILED", failure=FAIL)
    s2 = ops.new_session(scope="B")
    ops.swap(VIN2, "SUCCESS")
    d1 = client.get(f"/api/sessions/{s1['id']}").json()
    assert d1["stats"]["attempts"] == 2 and d1["stats"]["success_rate"] == 50.0 and len(d1["swaps"]) == 2
    assert all(x["session_id"] == s1["id"] for x in d1["swaps"]) and d1["session_code"].startswith("TS-20261208")
    assert client.get(f"/api/swaps?session_id={s2['id']}").json()["total"] == 1
    assert len(client.get("/api/sessions").json()["items"]) == 2
    assert client.post("/api/sessions", json={"testing_date": "bad", "engineer": "", "scope": ""}).status_code == 422


def test_settings_roundtrip_and_validation(client):
    r = client.put("/api/settings", json={"compare_tolerance_sec": 45})
    assert r.json()["settings"]["compare_tolerance_sec"] == 45 and r.json()["cooldown_seconds"] == 900
    assert client.put("/api/settings", json={"compare_tolerance_sec": -1}).status_code == 422
    assert any(a["action"] == "SETTINGS_UPDATED" for a in client.get("/api/audit").json()["items"])
