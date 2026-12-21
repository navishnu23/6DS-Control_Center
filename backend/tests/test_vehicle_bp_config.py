"""The vehicle's saved BP configuration (Vehicle Management) is the single source of truth."""
from conftest import VIN1, VIN2, Ops


def _veh(c, vin):
    return next(v for v in c.get("/api/vehicles").json()["items"] if v["vin"] == vin)


def _map_bp(c, vin):
    for st in c.get("/api/station-map").json()["stations"]:
        for v in st["vehicles"]:
            if v["vin"] == vin:
                return v["bp"]


def test_edit_bp_applies_everywhere_and_keeps_history(client):
    o = Ops(client)
    r = client.post("/api/vehicles", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 1})
    assert r.status_code == 201, r.text
    first = o.swap(VIN1, bp=1, station="ST 01")                 # history: one 1 BP swap
    assert first["bp_config"] == 1

    r = client.patch(f"/api/vehicles/{VIN1}", json={"bp_config": 3})
    assert r.status_code == 200, r.text
    v = _veh(client, VIN1)
    assert v["bp_config"] == 3 and v["display_bp"] == 3, "cards / start form / 3D use the saved value, not the last swap"
    assert _map_bp(client, VIN1) == 3, "station view (Swap Hub) uses the saved value"

    # the browser sends a stale value: the server still uses the vehicle's saved configuration
    r = client.post("/api/swaps/start", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 1,
                                              "session_id": o.session["id"], "station": "ST 01"})
    assert r.status_code == 201, r.text
    s = r.json()
    assert s["bp_config"] == 3
    assert sum(1 for x in s["steps"] if x["key"].endswith("_IN_STATION")) == 3

    # history is untouched: the earlier swap is still a 1 BP swap
    old = client.get(f"/api/swaps/{first['txn_id']}").json()
    assert old["bp_config"] == 1 and old["status"] == "SUCCESS"


def test_bp_change_refused_while_a_swap_runs(client):
    o = Ops(client)
    client.post("/api/vehicles", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2})
    s = o.start(VIN1, bp=2, station="ST 02")
    r = client.patch(f"/api/vehicles/{VIN1}", json={"bp_config": 1})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "SWAP_ALREADY_ACTIVE"
    assert _veh(client, VIN1)["bp_config"] == 2
    # other edits (label) are still allowed during a swap
    assert client.patch(f"/api/vehicles/{VIN1}", json={"label": "bench 1"}).status_code == 200
    assert client.get(f"/api/swaps/{s['txn_id']}").json()["bp_config"] == 2


def test_new_vin_registered_by_a_swap_uses_the_chosen_bp(client):
    o = Ops(client)
    s = o.start(VIN2, bp=3, station="ST 03")                    # unknown VIN: auto-registered with the chosen BP
    assert s["bp_config"] == 3 and _veh(client, VIN2)["bp_config"] == 3
