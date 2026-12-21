"""Mandatory 900 s cooldown after EVERY swap attempt: success or failure, 1/2/3 BP, Fleet or Retail.

Enforced by the backend on every start request; repeated requests cannot get through, and the lock lifts by itself
after 900 seconds.
"""
import pytest

from app import clock
from conftest import FAIL, VIN1


def _start_body(ops, vtype, bp):
    return {"vin": VIN1, "vehicle_type": vtype, "swap_mode": "ONLINE", "bp_config": bp, "session_id": ops.session["id"]}


@pytest.mark.parametrize("vtype", ["FLEET", "RETAIL"])
@pytest.mark.parametrize("bp", [1, 2, 3])
@pytest.mark.parametrize("how", ["SUCCESS", "FAILED", "FAILED_LATER"])
def test_every_attempt_locks_the_vin_for_900s(client, ops, vtype, bp, how):
    s = ops.start(VIN1, vtype=vtype, bp=bp)
    clock.advance_test_clock(120)
    if how == "SUCCESS":
        ops.end(s["txn_id"], "SUCCESS")
    elif how == "FAILED":
        ops.end(s["txn_id"], "FAILED", FAIL)
    else:                                   # end now, record the failure afterwards
        ops.end(s["txn_id"])
        clock.advance_test_clock(30)
        ops.result(s["txn_id"], "FAILED", FAIL)
        clock.advance_test_clock(-30)       # back to the end time, so the checks below are measured from it

    v = client.get("/api/vehicles/" + VIN1).json()
    assert v["cooldown_active"] and 899 <= v["cooldown_remaining_sec"] <= 900
    assert v["status"] == ("COOLDOWN" if how == "SUCCESS" else "FAILED")

    # repeated requests (refresh, double click, scripts) are all refused by the server
    for _ in range(5):
        r = client.post("/api/swaps/start", json=_start_body(ops, vtype, bp))
        assert r.status_code == 409 and r.json()["detail"]["code"] == "COOLDOWN_ACTIVE"

    clock.advance_test_clock(895)           # 14:55 after the attempt ended
    r = client.post("/api/swaps/start", json=_start_body(ops, vtype, bp))
    assert r.status_code == 409 and 0 < r.json()["detail"]["remaining_sec"] <= 5

    clock.advance_test_clock(6)             # 900 s passed: allowed again, with no manual unlock
    v = client.get("/api/vehicles/" + VIN1).json()
    assert v["status"] == "AVAILABLE" and not v["cooldown_active"]
    assert client.post("/api/swaps/start", json=_start_body(ops, vtype, bp)).status_code == 201
