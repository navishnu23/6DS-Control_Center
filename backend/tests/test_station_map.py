from conftest import VIN1, VIN2, VIN3

from app import db
from app.models import ALLOWED_STATIONS


def test_station_map_only_real_pairs(client, ops):
    ops.swap(VIN1, bp=1, station="ST 01")
    ops.swap(VIN1, bp=1, station="ST 01", result="FAILED", failure={"category": "HARDWARE", "reason": "x"})
    ops.swap(VIN2, bp=3, mode="OFFLINE", station="ST 01")
    ops.swap(VIN2, bp=2, station="ST 02")
    ops.swap(VIN3, bp=2)  # no station recorded → not mapped anywhere
    running = ops.start(VIN3, bp=2, station="  st-02 ")  # open swap counts; station id normalised to "ST 02"
    assert running["station"] == "ST 02"

    m = client.get("/api/station-map").json()["stations"]
    assert [s["station"] for s in m] == list(ALLOWED_STATIONS)  # always the five configured stations, in order
    by = {s["station"]: s for s in m}

    a = {v["vin"]: v for v in by["ST 01"]["vehicles"]}
    assert set(a) == {VIN1, VIN2}
    assert a[VIN1]["bp"] == 1 and a[VIN1]["swaps"] == 2 and a[VIN1]["successes"] == 1 and a[VIN1]["failures"] == 1
    # BP = the vehicle's saved configuration (it was edited to 2 BP before its last swap), at every station
    assert a[VIN2]["bp"] == 2 and a[VIN2]["mode"] == "OFFLINE"

    b = {v["vin"]: v for v in by["ST 02"]["vehicles"]}
    assert set(b) == {VIN2, VIN3}
    assert b[VIN2]["bp"] == 2
    assert b[VIN3]["last_status"] == "IN_PROGRESS" and b[VIN3]["swaps"] == 1
    assert by["ST 02"]["last_mode"] == "ONLINE" and by["ST 02"]["last_ts"] == running["start_ts"]
    assert all(by[s]["vehicles"] == [] and by[s]["swaps"] == 0 for s in ("ST 03", "ST 04", "ST 05"))


def test_station_map_ignores_voided(client, ops):
    s = ops.start(VIN1, station="ST 03")
    r = client.post(f"/api/swaps/{s['txn_id']}/void", json={"reason": "entered by mistake"})
    assert r.status_code == 200, r.text
    assert all(st["vehicles"] == [] for st in client.get("/api/station-map").json()["stations"])


def test_only_dropdown_stations_can_start_a_swap(client, ops):
    for bad in ("ST-X", "1", "INSMOMAG0125K09007FF", "ST 06", "ST 00"):
        ops.start(VIN1, station=bad, expect=422)
    ok = ops.start(VIN1, station="ST 05")
    assert ok["station"] == "ST 05"


def test_old_swaps_at_other_stations_are_kept_but_hidden_from_the_deck(client, ops):
    # a swap recorded before the rule at another station ID (set directly; finalized swaps are read-only, so an open one)
    s = ops.start(VIN1, bp=2, station="ST 01")
    conn = db.connect()
    conn.execute("UPDATE swaps SET station='1' WHERE txn_id=?", (s["txn_id"],)); conn.commit(); conn.close()
    m = client.get("/api/station-map").json()["stations"]
    assert "1" not in {x["station"] for x in m}
    assert client.get(f"/api/swaps/{s['txn_id']}").json()["station"] == "1"  # record untouched
