"""Write clearly-labelled DEMONSTRATION data into a *separate* database, plus a matching demo CNC CSV.

    python scripts/seed_demo.py --db /path/to/demo.db [--cnc samples/DEMO_cnc_export.csv]

Refuses to touch the default production database. Every record is tagged DEMO (engineer, scope, remarks,
vehicle labels). Never use this data as real transaction data.
"""
import argparse
import csv
import os
import random
import sys
from datetime import timedelta
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent))
ap = argparse.ArgumentParser()
ap.add_argument("--db", required=True)
ap.add_argument("--cnc", default=None, help="where to write the demo CNC CSV")
args = ap.parse_args()
if Path(args.db).name == "sixds.db":
    sys.exit("Refusing to seed demo data into a file named sixds.db (the default real database).")
os.environ["SIXDS_DB"] = args.db

from app import clock, db  # noqa: E402

db.init_db()
conn = db.connect()
rnd = random.Random(6)
now = clock.now()
VINS = ["HF1DMX500P0000001", "HF1DMX500P0000002", "HF1DMX500P0000003", "HF1DMX500P0000004", "HF1DMX500P0000005"]
TYPES = ["FLEET", "FLEET", "RETAIL", "FLEET", "RETAIL"]
STATIONS = ["ST 01", "ST 02", "ST 03"]  # only the dropdown stations (ST 01 – ST 05) are allowed
REASONS = [("HARDWARE", "Latch jam", "E101"), ("COMMUNICATION", "Handshake timeout", "E207"),
           ("PURPOSEFUL", "Forced abort test", None), ("UNEXPECTED_TECHNICAL", "Unexpected door sensor fault", "E330"),
           ("OPERATIONAL", "Wrong BP seated", None)]
ts = lambda d: clock.iso(d)

with db.tx(conn):
    for v, t in zip(VINS, TYPES):
        conn.execute("INSERT INTO vehicles(vin,label,vehicle_type,swap_mode,bp_config,active,created_at,updated_at) "
                     "VALUES (?,?,?,?,?,1,?,?)", (v, f"DEMO bench {v[-1]}", t, "ONLINE", 2, ts(now), ts(now)))
    sessions = []
    for i, d in enumerate((4, 2, 0)):
        day = (now - timedelta(days=d)).strftime("%Y-%m-%d")
        cur = conn.execute(
            "INSERT INTO test_sessions(session_code,testing_date,engineer,scope,vehicle_list,bp_configs,swap_modes,remarks,status,created_at)"
            " VALUES (?,?,?,?,?,?,?,?,?,?)",
            (f"TS-DEMO-{i + 1:02d}", day, "DEMO engineer", "DEMONSTRATION DATA – not real test results", '["' + '","'.join(VINS) + '"]',
             "[1,2,3]", '["ONLINE","OFFLINE"]', "DEMO DATA", "CLOSED" if d else "OPEN", ts(now - timedelta(days=d)), ),)
        sessions.append(cur.lastrowid)
    n = 0
    rows = []
    for day_back, sid in zip((4, 2, 0), sessions):
        base = (now - timedelta(days=day_back)).replace(hour=9, minute=0, second=0, microsecond=0)
        if day_back == 0:
            base = now - timedelta(hours=5)
        for vi, vin in enumerate(VINS):
            t = base + timedelta(minutes=vi * 3)
            for k in range(4 if day_back else 2):
                mode = "OFFLINE" if (vi + k) % 3 == 0 else "ONLINE"
                bp = rnd.choice([1, 2, 2, 3])
                dur = rnd.uniform(150, 330) + (90 if mode == "OFFLINE" else 0)
                fail_p = 0.55 if vi == 1 else 0.18
                failed = rnd.random() < fail_p
                start = t
                end = start + timedelta(seconds=dur)
                cat = reason = code = None
                if failed:
                    cat, reason, code = REASONS[0] if vi == 1 and rnd.random() < .7 else rnd.choice(REASONS)
                st = rnd.choice(STATIONS) if rnd.random() < .85 else None
                n += 1
                rows.append((f"SW-DEMO-{n:04d}", vin, TYPES[vi], mode, bp, st, sid, ts(start), ts(end), round(dur, 3),
                             "FAILED" if failed else "SUCCESS", cat, reason, code, "DEMO"))
                t = end + timedelta(minutes=rnd.randint(16, 40))
    # one running swap + one swap that ended 6 min ago (cooldown) – only if those VINs have no later activity
    for r in rows:
        conn.execute("INSERT INTO swaps(txn_id,vin,vehicle_type,swap_mode,bp_config,station,session_id,start_ts,end_ts,duration_sec,"
                     "status,failure_category,failure_reason,error_code,remarks,created_at,updated_at) "
                     "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)", (*r, r[7], r[8]))
    last_end = {}
    for r in rows:
        last_end[r[1]] = max(last_end.get(r[1], ""), r[8])
    # keep demo plausible: only add live states if the vin's last real end is > 15 min ago
    live = [(VINS[0], 'run', now - timedelta(seconds=140)), (VINS[2], 'cool', now - timedelta(minutes=6))]
    for vin, kind, start in live:
        if last_end.get(vin, "") > ts(start - timedelta(minutes=1)):
            continue
        n += 1
        if kind == 'run':
            conn.execute("INSERT INTO swaps(txn_id,vin,vehicle_type,swap_mode,bp_config,station,session_id,start_ts,status,remarks,created_at,updated_at)"
                         " VALUES (?,?,?,?,?,?,?,?,'IN_PROGRESS','DEMO',?,?)", (f"SW-DEMO-{n:04d}", vin, TYPES[VINS.index(vin)], "ONLINE", 2, "DEMO-ST-01", sessions[-1], ts(start), ts(start), ts(start)))
        else:
            end = start + timedelta(seconds=210)
            conn.execute("INSERT INTO swaps(txn_id,vin,vehicle_type,swap_mode,bp_config,station,session_id,start_ts,end_ts,duration_sec,status,remarks,created_at,updated_at)"
                         " VALUES (?,?,?,?,?,?,?,?,?,?,'SUCCESS','DEMO',?,?)", (f"SW-DEMO-{n:04d}", vin, TYPES[VINS.index(vin)], "ONLINE", 2, "DEMO-ST-02", sessions[-1], ts(start), ts(end), 210.0, ts(start), ts(end)))
    # step records for the demo swaps (key fob = start, completed/failed = end) so the step line is consistent
    conn.execute("INSERT OR IGNORE INTO swap_events(txn_id,step_key,seq,ts,recorded_by) "
                 "SELECT txn_id,'KEY_FOB_INSERTED',0,start_ts,'seed_demo' FROM swaps")
    conn.execute("INSERT OR IGNORE INTO swap_events(txn_id,step_key,seq,ts,recorded_by) "
                 "SELECT txn_id,CASE status WHEN 'SUCCESS' THEN 'SWAP_COMPLETED' ELSE 'SWAP_FAILED' END,99,end_ts,'seed_demo' "
                 "FROM swaps WHERE status IN ('SUCCESS','FAILED') AND end_ts IS NOT NULL")
    db.audit(conn, "seed_demo", "DEMO_DATA_SEEDED", "system", None, {"note": "demonstration data only"})
print(f"Seeded DEMO data into {args.db}")

if args.cnc:
    swaps = db.rows(conn, "SELECT * FROM swaps WHERE status IN ('SUCCESS','FAILED') ORDER BY start_ts")
    fmt = lambda s, d=0: (clock.parse(s) + timedelta(seconds=d)).strftime("%Y-%m-%d %H:%M:%S")
    out = []
    for i, s in enumerate(swaps):
        r = i % 12
        if r == 11:
            continue                                            # manual-only
        status = "Success" if s["status"] == "SUCCESS" else "Failed"
        ds = dd = 0
        bp = s["bp_config"]
        if r == 3:
            status = "Failed" if status == "Success" else "Success"   # status mismatch
        if r == 5:
            ds, dd = 7, 4                                           # tiny drift – still matched
        if r == 7:
            dd = 180                                                # duration mismatch
        if r == 9:
            bp = 1 if bp != 1 else 2                                # BP mismatch
        out.append([f"CNC-DEMO-{i + 1:05d}", s["vin"], s["vehicle_type"].title(), bp, fmt(s["start_ts"], ds),
                    fmt(s["end_ts"], ds + dd), round(s["duration_sec"] + dd), status, s["failure_reason"] or "", s["station"] or ""])
    out.append(["CNC-DEMO-X0001", VINS[3], "Fleet", 2, fmt(clock.iso(now - timedelta(days=3, hours=2))), fmt(clock.iso(now - timedelta(days=3, hours=2) + timedelta(seconds=200))), 200, "Success", "", "DEMO-ST-03"])
    out.append(out[0])                                              # duplicate row
    out.append(["CNC-DEMO-X0002", "BADVIN", "Fleet", 2, "2026-12-01 10:00:00", "", "", "Success", "", ""])   # invalid VIN
    Path(args.cnc).parent.mkdir(parents=True, exist_ok=True)
    with open(args.cnc, "w", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["Transaction ID", "VIN", "VType", "BP Count", "Start Time", "End Time", "Duration", "Status", "Reason", "Station"])
        w.writerows(out)
    print(f"Wrote DEMO CNC export: {args.cnc} ({len(out)} rows)")
conn.close()
