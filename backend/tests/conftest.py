import csv
import io
import os
import sys
import tempfile
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))

from fastapi.testclient import TestClient  # noqa: E402

VIN1, VIN2, VIN3 = "HF1NWL500P1502832", "HF1NWL500P1502833", "HF1NWL500P1502834"


@pytest.fixture()
def env(tmp_path, monkeypatch):
    monkeypatch.setenv("SIXDS_DB", str(tmp_path / "t.db"))
    monkeypatch.setenv("SIXDS_DATA_DIR", str(tmp_path))
    # functional tests drive the API without signing in; sign-in and roles are covered in test_auth.py
    monkeypatch.setenv("SIXDS_AUTH", "0")
    from app import clock
    clock.set_test_offset(0)
    yield tmp_path
    clock.set_test_offset(0)


@pytest.fixture()
def client(env):
    from app.main import app
    with TestClient(app) as c:
        yield c


class Ops:
    """Helpers that drive the public API only."""
    def __init__(self, c):
        self.c = c
        self.session = None

    def new_session(self, **kw):
        body = {"testing_date": "2026-12-08", "engineer": "T. Engineer", "scope": "Unit test", **kw}
        r = self.c.post("/api/sessions", json=body)
        assert r.status_code == 201, r.text
        self.session = r.json()
        return self.session

    def start(self, vin=VIN1, vtype="FLEET", mode="ONLINE", bp=2, station=None, ext=None, expect=201):
        if not self.session:
            self.new_session()
        # A registered vehicle swaps with its saved BP configuration. To run it with another BP, the engineer edits
        # the vehicle first (Vehicle Management), exactly as here.
        veh = next((v for v in self.c.get("/api/vehicles").json()["items"] if v["vin"] == vin), None)
        if veh and veh["bp_config"] != bp and not veh["current_swap"]:
            assert self.c.patch(f"/api/vehicles/{vin}", json={"bp_config": bp}).status_code == 200
        r = self.c.post("/api/swaps/start", json={
            "vin": vin, "vehicle_type": vtype, "swap_mode": mode, "bp_config": bp,
            "session_id": self.session["id"], "station": station, "external_txn_id": ext})
        assert r.status_code == expect, r.text
        return r.json()

    def end(self, txn, result=None, failure=None, expect=200):
        body = {}
        if result:
            body["result"] = result
        if failure:
            body["failure"] = failure
        r = self.c.post(f"/api/swaps/{txn}/end", json=body)
        assert r.status_code == expect, r.text
        return r.json()

    def result(self, txn, result, failure=None, expect=200):
        r = self.c.post(f"/api/swaps/{txn}/result", json={"result": result, "failure": failure})
        assert r.status_code == expect, r.text
        return r.json()

    def swap(self, vin=VIN1, result="SUCCESS", dur=120, failure=None, advance_after=901, **kw):
        """Full swap: start, run `dur` seconds on the test clock, end, record result, clear cooldown."""
        from app import clock
        s = self.start(vin, **kw)
        clock.advance_test_clock(dur)
        self.end(s["txn_id"])
        out = self.result(s["txn_id"], result, failure)
        clock.advance_test_clock(advance_after)
        return out


FAIL = {"category": "HARDWARE", "reason": "Latch jam", "error_code": "E101", "description": "d"}


@pytest.fixture()
def ops(client):
    return Ops(client)


def make_csv(rows, header=("Transaction ID", "VIN", "VType", "BP Count", "Start Time", "End Time",
                           "Duration", "Status", "Reason", "Station")):
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(header)
    w.writerows(rows)
    return buf.getvalue().encode()


def upload_import(c, content, filename="cnc.csv", mapping=None, **opts):
    r = c.post("/api/cnc/preview", files={"file": (filename, content)})
    assert r.status_code == 200, r.text
    prev = r.json()
    body = {"upload_id": prev["upload_id"], "mapping": mapping or prev["auto_mapping"], **opts}
    r2 = c.post("/api/cnc/import", json=body)
    return prev, r2
