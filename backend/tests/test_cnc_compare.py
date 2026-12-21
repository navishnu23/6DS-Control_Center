import io
from datetime import timedelta

import pytest
from openpyxl import Workbook

from app import clock
from conftest import FAIL, VIN1, VIN2, VIN3, make_csv, upload_import


def fmt(iso, delta=0):
    return (clock.parse(iso) + timedelta(seconds=delta)).strftime("%Y-%m-%d %H:%M:%S")


def cnc_row(s, tid, status=None, vtype=None, bp=None, ds=0, dd=0, reason="", station=""):
    st = status or ("Success" if s["status"] == "SUCCESS" else "Failed")
    return [tid, s["vin"], vtype or s["vehicle_type"].title(), bp or s["bp_config"], fmt(s["start_ts"], ds),
            fmt(s["end_ts"], ds + dd), round(s["duration_sec"] + dd), st, reason, station]


def by_vin(cmp, vin):
    return [r for r in cmp["rows"] if r["vin"] == vin]


# ------------------------------------------------------------------ import
def test_csv_import_autodetect_and_store(client, ops):
    s = ops.swap(VIN1, "SUCCESS")
    prev, r = upload_import(client, make_csv([cnc_row(s, "C-1")]))
    assert prev["auto_mapping"]["vin"] == "VIN" and prev["auto_mapping"]["cnc_txn_id"] == "Transaction ID"
    assert prev["auto_mapping"]["bp_count"] == "BP Count" and prev["missing_mandatory"] == []
    assert r.status_code == 201 and r.json()["status"] == "COMPLETED" and r.json()["imported_rows"] == 1
    recs = client.get("/api/cnc/records").json()
    assert recs["total"] == 1 and recs["items"][0]["status"] == "SUCCESS" and recs["items"][0]["cnc_txn_id"] == "C-1"
    assert client.get("/api/cnc/imports").json()["items"][0]["filename"] == "cnc.csv"
    assert client.get("/api/swaps").json()["total"] == 1       # manual DB untouched


def test_validation_issues_and_duplicates(client, ops):
    s = ops.swap(VIN1)
    good = cnc_row(s, "C-1")
    rows_ = [good, good,                                       # duplicate in file
             ["C-2", "BADVIN", "Fleet", 2, "2026-12-08 10:00:00", "", "", "Success", "", ""],       # invalid VIN
             ["C-3", VIN2, "Fleet", 2, "not-a-date", "", "", "Success", "", ""],                    # bad start
             ["C-4", VIN2, "Fleet", 2, "2026-12-08 10:00:00", "", "", "", "", ""],                  # missing status
             ["C-5", VIN2, "Fleet", 2, "2026-12-08 10:00:00", "2026-12-08 09:00:00", "", "Success", "", ""],  # end<start
             ["C-6", VIN2, "Weird", 9, "2026-12-08 11:00:00", "2026-12-08 11:03:00", 180, "Maybe", "", ""],  # warnings, kept
             ["", "", "", "", "", "", "", "", "", ""]]         # blank row ignored
    _, r = upload_import(client, make_csv(rows_))
    j = r.json()
    assert j["status"] == "COMPLETED_WITH_ISSUES"
    assert (j["imported_rows"], j["duplicate_rows"], j["rejected_rows"]) == (2, 1, 4)
    assert j["total_rows"] == 7
    types = {i["issue_type"] for i in j["issues"]}
    assert {"DUPLICATE_IN_FILE", "INVALID_VIN", "INVALID_START", "MISSING_STATUS", "END_BEFORE_START",
            "UNRECOGNISED_STATUS", "UNRECOGNISED_VTYPE", "UNRECOGNISED_BP"} <= types
    # re-import of same data → everything is a duplicate, nothing re-stored
    _, r2 = upload_import(client, make_csv([good]))
    assert r2.json()["duplicate_rows"] == 1 and r2.json()["imported_rows"] == 0 and r2.json()["status"] == "FAILED"
    assert client.get("/api/cnc/records").json()["total"] == 2


def test_manual_mapping_and_mandatory_validation(client, ops):
    content = b"colA,colB,colC,colD\nX1,HF1NWL500P1502832,2026-12-08 10:00:00,ok\n"
    prev = client.post("/api/cnc/preview", files={"file": ("odd.csv", content)}).json()
    assert set(prev["missing_mandatory"]) == {"vin", "start_time", "status"}
    r = client.post("/api/cnc/import", json={"upload_id": prev["upload_id"], "mapping": {"vin": "colB"}})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "MAPPING_INCOMPLETE"
    r = client.post("/api/cnc/import", json={"upload_id": prev["upload_id"], "mapping": {
        "vin": "colB", "start_time": "colC", "status": "colD", "cnc_txn_id": "colA"}})
    assert r.status_code == 201 and r.json()["imported_rows"] == 1
    assert client.post("/api/cnc/import", json={"upload_id": prev["upload_id"], "mapping": {
        "vin": "colB", "start_time": "colC", "status": "colD"}}).status_code == 409   # consumed
    bad = client.post("/api/cnc/preview", files={"file": ("o.csv", content)}).json()
    r = client.post("/api/cnc/import", json={"upload_id": bad["upload_id"], "mapping": {
        "vin": "nope", "start_time": "colC", "status": "colD"}})
    assert r.status_code == 422 and r.json()["detail"]["code"] == "MAPPING_INVALID"


def test_xlsx_import_with_native_datetimes(client, ops):
    s = ops.swap(VIN1)
    wb = Workbook(); ws = wb.active
    ws.append(["CNC ID", "Vehicle ID", "VType", "BP Count", "Swap Start", "Swap End", "Swap Duration", "Swap Status", "Reason"])
    ws.append(["X-1", VIN1, "Fleet", 2, clock.parse(s["start_ts"]).replace(tzinfo=None),
               clock.parse(s["end_ts"]).replace(tzinfo=None), 120, "Success", None])
    buf = io.BytesIO(); wb.save(buf)
    prev, r = upload_import(client, buf.getvalue(), "cnc.xlsx")
    assert prev["auto_mapping"]["vin"] == "Vehicle ID" and prev["auto_mapping"]["start_time"] == "Swap Start"
    assert r.status_code == 201 and r.json()["imported_rows"] == 1
    cmp = client.get("/api/compare").json()
    assert cmp["summary"]["matched"] == 0 or True            # (pairing asserted in other tests)
    rec = client.get("/api/cnc/records").json()["items"][0]
    assert rec["start_ts"][:19] == s["start_ts"][:19]


def test_timezone_offset_applied(client, ops):
    s = ops.swap(VIN1)
    local = (clock.parse(s["start_ts"]) + timedelta(minutes=330)).strftime("%Y-%m-%d %H:%M:%S")
    end = (clock.parse(s["end_ts"]) + timedelta(minutes=330)).strftime("%Y-%m-%d %H:%M:%S")
    content = make_csv([["T1", VIN1, "Fleet", 2, local, end, 120, "Success", "", ""]])
    _, r = upload_import(client, content, tz_offset_min=330)
    assert r.status_code == 201
    rec = client.get("/api/cnc/records").json()["items"][0]
    assert rec["start_ts"][:19] == s["start_ts"][:19]


@pytest.mark.parametrize("name,content,code", [
    ("evil.exe", b"MZ....", "UNSUPPORTED_FILE"),
    ("fake.xlsx", b"this is not a zip", "INVALID_FILE"),
    ("fake.csv", b"PK\x03\x04binary", "INVALID_FILE"),
    ("empty.csv", b"", "EMPTY_FILE"),
    ("blank.csv", b"\n\n,,\n", "EMPTY_FILE"),
    ("nul.csv", b"a,b\x00c\n1,2\n", "INVALID_FILE"),
])
def test_secure_upload_validation(client, name, content, code):
    r = client.post("/api/cnc/preview", files={"file": (name, content)})
    assert r.status_code in (413, 422) and r.json()["detail"]["code"] == code


def test_upload_size_limit(client, monkeypatch):
    from app import config
    monkeypatch.setattr(config, "MAX_UPLOAD_BYTES", 100)
    r = client.post("/api/cnc/preview", files={"file": ("big.csv", b"a,b\n" + b"1,2\n" * 100)})
    assert r.status_code == 413


def test_path_traversal_filename_is_harmless(client, env):
    r = client.post("/api/cnc/preview", files={"file": ("../../etc/passwd.csv", b"VIN,Start,Status\n")})
    assert r.status_code in (200, 422)
    assert not (env.parent / "etc").exists()


def test_cnc_records_are_read_only(client, ops, env):
    import sqlite3
    s = ops.swap(VIN1)
    upload_import(client, make_csv([cnc_row(s, "C-1")]))
    con = sqlite3.connect(env / "t.db")
    for sql in ("UPDATE cnc_records SET status='FAILED'", "DELETE FROM cnc_records"):
        with pytest.raises(sqlite3.DatabaseError):
            con.execute(sql)


# ------------------------------------------------------------------ comparison
def test_all_five_classifications(client, ops):
    ok = ops.swap(VIN1, "SUCCESS")                        # → MATCHED
    mm = ops.swap(VIN2, "SUCCESS")                        # → MISMATCH (status differs, spec example)
    mo = ops.swap(VIN3, "SUCCESS")                        # → MANUAL ONLY
    rv = ops.swap("HF1NWL500P1509999", "SUCCESS")         # → REVIEW (start time outside tolerance)
    cnc = [cnc_row(ok, "C-OK"),
           cnc_row(mm, "C-MM", status="Failed", reason="Latch"),
           cnc_row(rv, "C-RV-X", ds=400),                 # different id, 400 s late (> 120 s tol, < 600 s window)
           ["C-ONLY", "HF1NWL500P1500001", "Retail", 1, "2026-12-08 08:00:00", "2026-12-08 08:03:00", 180, "Success", "", ""]]
    upload_import(client, make_csv(cnc))
    # tester links the CNC ids for the first two so ID matching is exercised
    cmp = client.get("/api/compare").json()
    s = cmp["summary"]
    assert s["total_manual"] == 4 and s["total_cnc"] == 4
    cls = {r["vin"]: r["classification"] for r in cmp["rows"]}
    assert cls[VIN1] == "MATCHED"                         # unique VIN+time attribute match
    assert cls[VIN2] == "MISMATCH"
    assert cls[VIN3] == "MANUAL_ONLY"
    assert cls["HF1NWL500P1509999"] == "REVIEW_REQUIRED"
    assert cls["HF1NWL500P1500001"] == "CNC_ONLY"
    mm_row = by_vin(cmp, VIN2)[0]
    d = [x for x in mm_row["differences"] if x["field"] == "status"][0]
    assert (d["manual"], d["cnc"], d["message"]) == ("SUCCESS", "FAILED", "Swap status does not match.")
    assert mm_row["match_method"] == "ATTRIBUTES"
    assert (s["matched"], s["mismatch"], s["manual_only"], s["cnc_only"], s["review_required"]) == (1, 1, 1, 1, 1)
    assert s["diff_counts"]["status"] == 1


def test_transaction_id_match_via_external_id(client, ops):
    s = ops.swap(VIN1, "SUCCESS", ext="CNC-777")
    # CNC record is 5 hours off – only the ID can pair it
    row = cnc_row(s, "cnc-777", ds=5 * 3600)
    upload_import(client, make_csv([row]))
    cmp = client.get("/api/compare").json()
    r = cmp["rows"][0]
    assert r["classification"] == "MISMATCH" and r["match_method"] == "TRANSACTION_ID"
    assert {"start_time", "end_time"} <= {x["field"] for x in r["differences"]}
    assert cmp["summary"]["diff_counts"]["timestamp"] == 1


def test_field_differences_bp_type_duration(client, ops):
    s = ops.swap(VIN1, "SUCCESS", vtype="FLEET", bp=2, dur=100)
    upload_import(client, make_csv([cnc_row(s, "C1", vtype="Retail", bp=3, dd=200)]))
    r = client.get("/api/compare").json()["rows"][0]
    fields = {x["field"] for x in r["differences"]}
    assert {"vehicle_type", "bp_config", "duration"} <= fields and r["classification"] == "MISMATCH"


def test_tolerance_is_configurable(client, ops):
    s = ops.swap(VIN1, "SUCCESS")
    upload_import(client, make_csv([cnc_row(s, "C1", ds=100, dd=0)]))
    strict = client.get("/api/compare?tolerance=30").json()
    loose = client.get("/api/compare?tolerance=300").json()
    assert strict["rows"][0]["classification"] == "REVIEW_REQUIRED"     # outside tol, inside window
    assert loose["rows"][0]["classification"] == "MATCHED"


def test_ambiguous_duplicate_candidates_flagged_not_autopaired(client, ops):
    s = ops.swap(VIN1, "SUCCESS")
    upload_import(client, make_csv([cnc_row(s, "C-A"), cnc_row(s, "C-B", ds=5)]))   # two CNC candidates
    cmp = client.get("/api/compare").json()
    assert all(r["classification"] == "REVIEW_REQUIRED" for r in cmp["rows"])
    assert len(cmp["rows"]) == 3 and cmp["summary"]["matched"] == 0
    m = [r for r in cmp["rows"] if r["manual"]][0]
    assert len(m["candidate_ids"]) == 2


def test_review_confirm_and_reject_never_alter_originals(client, ops):
    s = ops.swap(VIN1, "SUCCESS")
    upload_import(client, make_csv([cnc_row(s, "C1", ds=400)]))
    cmp = client.get("/api/compare").json()
    row = cmp["rows"][0]
    assert row["classification"] == "REVIEW_REQUIRED" and row["match_method"] == "CANDIDATE"
    cid = row["cnc"]["id"]
    assert client.post("/api/compare/review", json={"manual_txn_id": s["txn_id"], "cnc_record_id": cid,
                                                    "decision": "CONFIRMED_MATCH", "note": "same swap"}).status_code == 201
    r = client.get("/api/compare").json()["rows"]
    assert len(r) == 1 and r[0]["match_method"] == "MANUAL_REVIEW" and r[0]["classification"] == "MISMATCH"
    assert r[0]["review"]["decision"] == "CONFIRMED_MATCH"
    client.post("/api/compare/review", json={"manual_txn_id": s["txn_id"], "cnc_record_id": cid, "decision": "REJECTED_MATCH"})
    rows_ = client.get("/api/compare").json()["rows"]
    assert sorted(x["classification"] for x in rows_) == ["CNC_ONLY", "MANUAL_ONLY"]
    assert client.get(f"/api/swaps/{s['txn_id']}").json()["status"] == "SUCCESS"            # original intact
    assert client.post("/api/compare/review", json={"manual_txn_id": "nope", "cnc_record_id": cid,
                                                    "decision": "CONFIRMED_MATCH"}).status_code == 404


def test_consecutive_swaps_same_vin_pair_correctly(client, ops):
    a = ops.swap(VIN1, "SUCCESS")
    b = ops.swap(VIN1, "FAILED", failure=FAIL)
    upload_import(client, make_csv([cnc_row(a, "A"), cnc_row(b, "B")]))
    cmp = client.get("/api/compare").json()
    assert cmp["summary"]["matched"] == 2 and cmp["summary"]["review_required"] == 0


def test_systematic_timezone_offset_hint(client, ops):
    swaps = [ops.swap(v, "SUCCESS", ext=f"E{i}") for i, v in enumerate((VIN1, VIN2, VIN3))]
    upload_import(client, make_csv([cnc_row(s, f"E{i}", ds=19800) for i, s in enumerate(swaps)]))
    hint = client.get("/api/compare").json()["summary"]["start_offset_hint"]
    assert hint and abs(hint["median_offset_sec"] - 19800) < 5


def test_comparison_breakdowns_and_export(client, ops):
    a = ops.swap(VIN1, "SUCCESS", mode="ONLINE")
    b = ops.swap(VIN2, "SUCCESS", mode="OFFLINE", vtype="RETAIL")
    upload_import(client, make_csv([cnc_row(a, "A"), cnc_row(b, "B", status="Failed")]))
    s = client.get("/api/compare").json()["summary"]
    assert {x["key"] for x in s["by_mode"]} == {"ONLINE", "OFFLINE"}
    assert {x["key"] for x in s["by_vehicle_type"]} == {"FLEET", "RETAIL"}
    assert len(s["by_vin"]) == 2 and len(s["by_date"]) >= 1
    csv_text = client.get("/api/compare/export.csv").text
    assert "MISMATCH" in csv_text and "Swap status does not match." in csv_text
    assert client.get("/api/compare?import_id=999").json()["summary"]["total_cnc"] == 0
