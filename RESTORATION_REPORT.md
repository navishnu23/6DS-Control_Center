# 6DS Control Center (4) – Restoration Report
Date: 2026-12-18

## 1. Original problem
The backend crashed on start with `ImportError: cannot import name 'analytics' from 'app.services'`.
A file-by-file comparison with the original archive `..\6DS-Control-Center (4).zip` (11 Dec 2026) found **49 files
missing** from the working folder, not only the services:

| Area | Missing |
|---|---|
| `backend/app/services/` | all 11 files (`__init__`, analytics, anomalies, cnc, compare, dashboard, queries, steps, swap_xlsx, swaps, timeline) |
| `frontend/src/pages/` | all 14 page components |
| `frontend/src/assets/` | hero.png |
| `frontend/dist/assets/` | all 23 built JS/CSS bundles (the UI could not have loaded either) |

Every file that was still present was byte-identical to the archive, so the folder is the archive minus these
subfolders (most likely an incomplete copy/sync).

## 2. Recovered files
All 49 files were restored **unchanged** from `6DS-Control-Center (4).zip` (only files that did not exist were
copied; nothing was overwritten), each verified by SHA-256 against the archive.
No service logic was rewritten or invented.

Cross-check: a fresh `tsc -b && vite build` of the restored sources produced output **byte-identical** to the
restored `frontend/dist` – sources and build are a matching pair.

## 3. Newly created files
| File | Purpose |
|---|---|
| `db_backups/sixds_backup_20261218_102237.db` | verified database backup |
| `db_backups/sixds_backup_20261218_102237.counts.json` | baseline table row counts |
| `RESTORATION_REPORT.md` | this report |
| `frontend/node_modules/` | dependencies installed by `npm ci` from the existing lockfile |

## 4. Modified files
| File | Change | Reason |
|---|---|---|
| `start.bat` | bind `127.0.0.1` instead of `0.0.0.0`; fall back to `%LOCALAPPDATA%\Programs\Python\Python312\python.exe` when `python` is not on PATH | localhost-only requirement; Python is not on PATH |
| `start.sh` | bind `127.0.0.1` instead of `0.0.0.0` | localhost-only requirement |
| `e2e/run.js` (line 177) | wait for the "Swap completed" toast **of the VIN under test** | test defect, see §9 |

No application source file (backend or frontend) was modified.

## 5. Database
- Active DB: `backend/data/sixds.db` (`SIXDS_DB` / `SIXDS_DATA_DIR` not set).
- Backup: `db_backups/sixds_backup_20261218_102237.db` – made with SQLite's online backup API;
  `integrity_check = ok`; row counts identical to the source.
- **The database contains no operational data**: schema + 2 migrations only; 0 vehicles, 0 sessions, 0 swaps,
  0 CNC records, 0 settings overrides. There was no historical data to lose.
- After restoration, tests and the live start: integrity `ok`, all 12 tables' row counts **unchanged**.
  Backend and E2E tests ran on separate temporary databases only.

## 6. Backend startup
Running: `python -m uvicorn app.main:app --host 127.0.0.1 --port 8000` (Python 3.12.10).
Listening socket verified as `127.0.0.1:8000` only.

Live read-only smoke test – 23/23 HTTP checks + WebSocket passed:
`/api/health` (`cooldown_seconds: 900`), `/api/time`, `/`, vehicles, sessions, swaps, monitor, dashboard overview,
engineering/vehicle/failure/station/step analytics, anomalies, timeline, CNC imports/records, compare, settings,
audit, CSV/XLSX exports, 404 error shape (`SWAP_NOT_FOUND`), and `ws://127.0.0.1:8000/ws` (receives `hello`).

## 7. Frontend
Served by the backend from the restored `frontend/dist` at http://localhost:8000 (HTTP 200).
Type-check (`tsc -b`) and production build: pass.

## 8. Backend tests
`python -m pytest tests -q` → **63 passed, 0 failed** (1 third-party deprecation warning: starlette/httpx).

## 9. E2E tests (Playwright, real Chromium)
`node e2e/run.js` → **35/35 passed** after the test fix below.

First runs: 34/35. "3 BP: 8 steps + completed all stamped: got 8, want 9". Diagnosis:
- The application recorded all 9 steps correctly (`SWAP_COMPLETED`, seq 99, at the exact `end_ts`; status `SUCCESS`).
- The test waited for *any* toast reading "Swap completed". Vehicle B's toast from an earlier test was still on
  screen, so the wait returned before the click's request finished and the test read the swap while it was still
  `IN_PROGRESS`. One read later: `SUCCESS`, 9 steps.
- Fix: wait for the toast containing the tested VIN. Classified as a **test defect, not an application defect**.

Coverage by the two suites (all executed, all passing): imports, DB integrity/immutability triggers, API endpoints,
WebSocket realtime (second tab), frontend build, vehicle registration + VIN validation, swap workflow
(start → steps → complete / fail / void), Fleet/Retail, Online/Offline, 1/2/3 BP, one open swap per VIN,
**900 s cooldown** (UI lock + server HTTP 409 `COOLDOWN_ACTIVE`, survives browser refresh **and backend restart**),
CNC CSV/XLSX import + MATCHED / MISMATCH / CNC ONLY / MANUAL ONLY / REVIEW comparison, originals untouched after
import/compare, and every page rendering without JS errors.

## 10. Remaining issues
1. **"Independent Key OFF" is not in version (4), and its code is lost.**
   The `..\6DS-Control-Center (3)\sixds` folder is a *newer* line of work (edited 11–12 Dec, after the (4) archive):
   it documents a separate "Vehicle key switched off" step (`VEHICLE_KEY_OFF`) before "Key fob inserted", each
   recorded by its own call and independent of the other, plus `DEPLOYMENT.md`, `run_server.py`, `.env`, a systemd
   unit and a larger `main.py`/`models.py`. But its `services/`, `tests/`, all `frontend/src` and `dist` are empty, and
   **no zip contains that version** (all six archives were searched). It cannot be recovered from this disk, and per
   the brief it was not re-invented.
   *Required contract, from (3)'s README/e2e:* step key `VEHICLE_KEY_OFF` added as the first manual step;
   `KEY_FOB_INSERTED` becomes its own button (no longer stamped by Start); a 2 BP line has 9 buttons
   (key off, key fob, TOTP, 2× in, 2× from, completed, failed); a repeated click on a recorded step is rejected.

   **Update 18 Dec 2026 – rebuilt with the owner's approval**, to the contract above:
   - `backend/app/services/steps.py`: new `VEHICLE_KEY_OFF` step before `KEY_FOB_INSERTED` ("Key fob inserted").
   - `backend/app/services/swaps.py`: Start no longer stamps any step.
   - Each button is recorded by its own call. Neither can record the other, the order is enforced, and a
     repeat is rejected with `STEP_ALREADY_RECORDED`.
   - Legacy swaps (key fob stamped by Start, `seq 0`) keep their original step line, so history is unchanged.
   - No schema change and no data change.
   - Also updated: `timeline.py`, frontend `swapui.tsx`, the README, `tests/test_steps.py` (2 new tests) and `e2e/run.js`.
   - Results: pytest 65/65 and E2E 35/35.
2. **Cloud recovery not yet attempted on the right account.** Check OneDrive on the web (Recycle bin and version
   history) for `old/15-12-2026/6DS-Control-Center (3)/sixds/backend/app/services` and `.../frontend/src`. The Microsoft
   365 connector available here is signed in to a different OneDrive from the one syncing this folder.
3. Station management: stations are free-text fields on swaps, with analytics computed from them; there is no
   separate station-configuration table in this version.
4. README says all routes are under `/api`, but the WebSocket is at `/ws` (the frontend uses `/ws` correctly).
5. Python and Node are not on PATH. `start.bat` handles Python; Node (v26.15.1 portable) is at
   `%LOCALAPPDATA%\Programs\node-v26.15.1-win-x64` and is only needed for rebuilding or E2E.

## 11. Final application
- App: **http://localhost:8000** (backend + built UI), health: http://localhost:8000/api/health
- Start in future: double-click `start.bat` (localhost-only).
