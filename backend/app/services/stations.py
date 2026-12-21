"""Station → VIN map, read-only.

There is no station table: a station is the ID recorded on each swap. A VIN is mapped to a station when at least
one (non-voided) swap of that VIN was recorded at that station. The BP configuration is the vehicle's saved one
(Vehicle Management); the latest swap at that station gives the swap mode and vehicle type used there.
Nothing is inferred or invented.
"""
from ..db import rows
from ..models import ALLOWED_STATIONS


def station_map(conn) -> dict:
    pairs = rows(conn, """
        WITH s AS (
          SELECT TRIM(station) AS station, vin, bp_config, swap_mode, vehicle_type, status, start_ts,
                 ROW_NUMBER() OVER (PARTITION BY TRIM(station), vin ORDER BY start_ts DESC, txn_id DESC) AS rn
          FROM swaps WHERE station IS NOT NULL AND TRIM(station) <> '' AND status <> 'VOIDED'
        )
        SELECT s.station, s.vin, v.label,
               -- BP is the vehicle's saved configuration (Vehicle Management); the swap's value only if unregistered
               COALESCE(MAX(v.bp_config), MAX(CASE WHEN s.rn = 1 THEN s.bp_config END)) AS bp,
               MAX(CASE WHEN s.rn = 1 THEN s.swap_mode END) AS mode,
               MAX(CASE WHEN s.rn = 1 THEN s.vehicle_type END) AS vehicle_type,
               MAX(CASE WHEN s.rn = 1 THEN s.status END) AS last_status,
               COUNT(*) AS swaps,
               SUM(s.status = 'SUCCESS') AS successes,
               SUM(s.status = 'FAILED') AS failures,
               MAX(s.start_ts) AS last_ts
        FROM s LEFT JOIN vehicles v ON v.vin = s.vin
        GROUP BY s.station, s.vin
        ORDER BY s.station, s.vin
    """)
    # Only the configured stations (ST 01 – ST 05) are shown, always all five, in order. Swaps recorded at any other
    # station ID are left untouched in the database and still appear in history and analytics.
    out: dict[str, dict] = {s: {"station": s, "vehicles": [], "swaps": 0, "last_ts": None, "last_mode": None}
                            for s in ALLOWED_STATIONS}
    for p in pairs:
        st = out.get(p["station"])
        if st is None:
            continue
        st["vehicles"].append({k: p[k] for k in ("vin", "label", "bp", "mode", "vehicle_type", "last_status", "swaps",
                                                 "successes", "failures", "last_ts")})
        st["swaps"] += p["swaps"]
        if not st["last_ts"] or p["last_ts"] > st["last_ts"]:
            st["last_ts"], st["last_mode"] = p["last_ts"], p["mode"]
    return {"stations": list(out.values())}
