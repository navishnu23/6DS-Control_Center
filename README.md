# 6DS Engineering Control Center

EV battery-swap testing & validation platform: live multi-vehicle swap monitoring, strict VIN-wise cooldown,
manual-vs-CNC reconciliation, and engineering analytics.

```
backend/    FastAPI + SQLite (raw SQL, versioned migrations)     – the source of truth
frontend/   React + TypeScript + Vite, Framer Motion, Recharts   – thin client, no business rules
e2e/        Playwright browser suite (spawns its own backend on a throw-away DB)
```

## Run

```bash
# backend (creates backend/data/sixds.db on first start)
cd backend && pip install -r requirements.txt
python3 -m uvicorn app.main:app --port 8000

# frontend – either build once and let the backend serve it …
cd frontend && npm install && npm run build      # then open http://localhost:8000
# … or run the dev server with API/WebSocket proxy
npm run dev                                       # http://localhost:5173
```

Environment: `SIXDS_DB` (database file), `SIXDS_DATA_DIR` (uploads & default DB location).

### Demonstration data (optional, clearly labelled)
```bash
cd backend && python3 scripts/seed_demo.py --db /path/to/demo.db --cnc samples/DEMO_cnc_export.csv
SIXDS_DB=/path/to/demo.db python3 -m uvicorn app.main:app --port 8000
```
Everything is tagged `DEMO`; the script refuses to write into the default `sixds.db`. A ready-made demo CNC export
(`backend/samples/DEMO_cnc_export.csv`) contains matches, status/duration/BP mismatches, a CNC-only row,
a manual-only gap, a duplicate and an invalid VIN. **Real use starts with an empty database** – no dummy data is ever
created implicitly.

## Tests
```bash
cd backend && python3 -m pytest tests -q          # 58 API / integrity / engine tests
cd frontend && npm run build
cd .. && NODE_PATH=$(npm root -g) node e2e/run.js # real-browser end-to-end (needs playwright)
```

## Key design decisions

| Concern | Decision |
|---|---|
| **Time authority** | Only the server clock (UTC, ms) is used. The browser computes an offset from `/api/time` (RTT-corrected) purely to *display* timers. |
| **15-min cooldown** | Not stored state – *derived* from the vehicle's latest completed swap `end_ts + 900 s`, re-validated inside a `BEGIN IMMEDIATE` write transaction on every start. Survives refresh and restart by construction. Applies after success **and** failure. Fixed, not configurable. |
| **End of swap** | Two steps so the timer stops at the click, not at form submission: `POST /end` stops the clock (status `AWAITING_RESULT`, cooldown already running); `POST /result` records Success/Failed. A swap can never be silently marked successful; failed requires category + reason. |
| **One open swap per VIN** | Service check **and** a partial unique index (`status IN ('IN_PROGRESS','AWAITING_RESULT')`). 8-thread race test: exactly one winner. |
| **Immutability** | DB triggers: swaps cannot be deleted, core fields/`start_ts`/`end_ts` are immutable, finalized rows are read-only; `cnc_records` and `audit_log` are append-only. |
| **Void** | A *running* swap started by mistake can be voided (reason required, audited, record kept, no cooldown). An ended swap cannot be voided. |
| **CNC comparison** | Pairing order: transaction ID → reviewer-confirmed → VIN+time unique in both directions. Anything ambiguous / outside tolerance is `REVIEW_REQUIRED`, never guessed. Reviewer decisions live in `comparison_reviews`; originals are never touched. Failure-reason text differences are informational only. A consistent offset across ID-matched pairs triggers a time-zone hint. |
| **CNC upload security** | Extension + magic-byte checks, zip-bomb guard, size/row caps, server-chosen filenames, text/NUL checks, openpyxl read-only mode, CSV export neutralises formula injection. |
| **Anomalies / failure intelligence** | Descriptive, hedged language; minimum-sample guards; every alert carries "not a confirmed technical fault". |
| **PostgreSQL path** | Plain parameterised SQL, ISO-text UTC timestamps, versioned `MIGRATIONS` list; triggers map to plpgsql, partial unique index is native. |

## Statuses
Vehicle card: 🟢 AVAILABLE · 🔵 IN_PROGRESS (incl. awaiting result) · 🟡 COOLDOWN · 🔴 FAILED (last swap failed, while its
cooldown runs) · ⚪ INACTIVE. Swap: `IN_PROGRESS → AWAITING_RESULT → SUCCESS | FAILED` (or `VOIDED` from `IN_PROGRESS`).

## API (all under `/api`)
| Area | Endpoints |
|---|---|
| Meta | `GET /health`, `GET /time`, `WS /ws` |
| Vehicles | `GET/POST /vehicles`, `GET/PATCH /vehicles/{vin}` |
| Sessions | `GET/POST /sessions`, `GET /sessions/{id}`, `POST /sessions/{id}/close` |
| Swaps | `POST /swaps/start`, `POST /swaps/{txn}/end`, `POST /swaps/{txn}/result`, `POST /swaps/{txn}/void`, `GET /swaps`, `GET /swaps/{txn}`, `GET /swaps/export.csv` |
| Dashboards | `GET /monitor`, `GET /dashboard/overview`, `GET /analytics/engineering` |
| CNC | `POST /cnc/preview`, `POST /cnc/import`, `GET /cnc/imports[/{id}]`, `GET /cnc/records` |
| Comparison | `GET /compare`, `POST /compare/review`, `GET /compare/export.csv` |
| Analytics | `GET /analytics/vehicles[/{vin}]`, `GET /analytics/failures`, `GET /analytics/stations`, `GET /anomalies`, `GET /timeline` |
| System | `GET/PUT /settings`, `GET /audit` |

Errors are uniform: `{"detail": {"code": "COOLDOWN_ACTIVE", "message": "...", ...extra}}`
(`SWAP_ALREADY_ACTIVE`, `FAILURE_DETAILS_REQUIRED`, `VALIDATION_ERROR`, `MAPPING_INCOMPLETE`, …).

## Not included (per specification)
BP serial-number tracking, evidence management, automated report generation.

## Swap step line (per vehicle)
Every running swap shows one line of buttons, stamped with the server clock and recorded in order. Start
swap begins the timer but stamps no step. Each button is independent: a click records only that one step
through its own API call and never touches any other step (Vehicle key off and Key fob inserted cannot
trigger each other; a second click on a recorded step is rejected with `STEP_ALREADY_RECORDED`).
1. **Vehicle key switched off** – first manual step
2. **Key fob inserted**
3. **TOTP BLE command received**
4. **1st / 2nd / 3rd BP placed in station**
5. **1st / 2nd / 3rd BP received from station**
6. **Swap completed** – unlocks after all steps; stops the timer and records Success
7. **Swap failed** – always the last button, usable at any point; stops the timer and asks for the failure details

Swaps recorded before the key-off step existed (key fob stamped by Start) keep their original step line,
so historical records read exactly as they were recorded.

Step times show on the monitor card, the swap-history drawer and the Overview ("Average time per swap step").
**Swap History → Excel (step times)** downloads an .xlsx with start time, end time, overall time taken,
export (current) time, every step time and the gap between steps, plus an "Average per step" sheet.
