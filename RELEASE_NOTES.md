# 6DS Control Center (4) — release notes, 2026-12-19

## Setup (Windows)

1. Install Python 3.12 (per-user install is fine).
2. Double-click `start.bat`. It installs the Python packages from `backend/requirements.txt` and starts the server on
   **http://127.0.0.1:8000** (localhost only).
3. Open http://127.0.0.1:8000 in Chrome or Edge.

4. **Sign in.** Sign-in is now required. The first account is `admin`; its one-time password is in
   `backend/data/initial-admin-password.txt` (or the value of `SIXDS_ADMIN_PASSWORD` if set). You must choose a new
   password at first sign-in. Then delete that file and add people in Settings → Users.

**Server deployment** (company server/VM, HTTPS, backups): see `DEPLOYMENT.md` and the `deploy/` folder.

### Vehicle BP configuration is the single source (21 Dec)
- The BP set in Vehicle Management (at registration, or later with Edit → Save) is now what every module uses:
  vehicle cards, Live Swap Activity, the 3D deck, the Swap Hub station panel and the next swap's steps.
  Before, a vehicle showed the BP of its last swap and a swap used whatever BP the screen sent.
- Changes appear in other open tabs straight away, with no reload.
- Old swaps keep the BP they actually ran with; history, Excel and analytics are not rewritten.
- Changing BP while that vehicle has a swap running is refused (finish or void the swap first).
- Tests: `backend/tests/test_vehicle_bp_config.py`, browser check `e2e/bp_sync.js`.

### 15-minute cooldown shown in Live Swap Activity (21 Dec)
- The rule was already enforced by the server: 900 s from the end of every attempt, success or failure.
  Now the Live Swap Activity panel shows a "15-min cooldown" row with the time left, a bar and the time the next swap
  is allowed, for every role (viewers included). It turns to "Cooldown over · swap allowed" when the 900 s pass.
- Tests: `backend/tests/test_cooldown_all_results.py` (18 cases: success / failed / failure recorded later ×
  1, 2, 3 BP × Fleet, Retail), plus a browser check in `e2e/bp_sync.js`.

### Deployment hardening (20 Dec)
- `manage backup` no longer upgrades the database before copying it (bug), and refuses to run if the database
  file is missing. New `manage verify-backup <file>`: read-only integrity, schema and record counts.
- Before any future schema upgrade, the app saves a verified copy in `backups/pre-upgrade/`; no copy, no upgrade.
- `initial-admin-password.txt` is deleted automatically once the admin has set their own password.
- The app refuses to start in production with sign-in off or `SIXDS_ALLOWED_ORIGINS=*`.
- Docker: a start-up script fixes data/backup folder ownership, then runs as an unprivileged user.
- `start.bat` and the Windows service script no longer pick the Microsoft Store `python` placeholder.
- New `e2e/realcopy.js`: production-mode check against a temporary copy of a real database (never writes to the original).
- DEPLOYMENT.md: verified data transfer, restore drill, troubleshooting, security checklist, IT dependencies,
  20-point acceptance list. See DEPLOYMENT_READINESS_REPORT.md for results.
- Tests: backend 88 passed; run.js 35/35; prod.js 24/24; realcopy.js 17/17; sim 21/21; activity 22/22; camera 15/15.
- New `e2e/acceptance.js`: the full 0–20 acceptance list on a copy of the real database in production mode,
  27 passed, 0 failed, 2 not testable without the server/real phone.

### Production readiness, mobile, PWA (19 Dec)
- Sign-in with roles Admin / Engineer / Viewer: scrypt password hashes, HttpOnly + SameSite=Strict session cookie,
  rate-limited sign-in, forced password change, user management (Settings → Users), CLI `python -m app.manage`.
  The server enforces roles; Viewers see no write buttons. The WebSocket needs a session. Writes from other sites are refused.
- Security headers (CSP, HSTS behind HTTPS, nosniff, frame blocking); API responses not cached; API docs off in production.
- Automatic SQLite backups (online backup + integrity check, retention) in production; manual `manage backup`.
- Database schema version 3: adds the `users` and `auth_sessions` tables only. Existing records are unchanged.
  A backup was taken before the upgrade: `backend/db_backups/sixds-20261219-181947.db`.
- Responsive from 320 px phones to desktops: slide-in menu (☰), stacked layouts, 44 px touch targets.
  3D deck: pinch-zoom, one-finger rotate, camera-view menu, foldable panels.
- 3D quality setting (Auto/High/Low); Auto uses Low on phones and low-memory devices.
- Installable app (PWA): manifest, icons, update prompt, Install button (iPhone: Share → Add to Home Screen).
  The service worker caches only static files, never API data. Offline: banner shown, all swap/change buttons disabled.
- Docker + Caddy (HTTPS) deployment files, Windows-service alternative, `DEPLOYMENT.md`.
- New browser test `e2e/prod.js` (sign-in, roles, 6 screen sizes × 14 pages, touch 3D, PWA, offline, headers).
- Tests: backend 81 passed; e2e/run.js 35/35; e2e/prod.js 24/24; 3D sim 21/21, activity 22/22, camera 15/15.
- Not yet done: deployment on the real server and checks at the real HTTPS address (needs IT access);
  Docker build not run (Docker is not installed on this PC); not tested on real iPhone Safari or Firefox (Chromium only).

The frontend is already built (`frontend/dist`), so Node.js is **not** needed to run the app.
To change the frontend: install Node.js 20+, then in `frontend/` run `npm install` and `npm run build`.

**Database:** the ZIP does not contain a database. On first start the app creates an empty `backend/data/sixds.db`.
To keep existing records, copy your current `backend/data/sixds.db` into the same place before starting.

**Optional assets** (picked up automatically, no code change; rebuild or copy into `frontend/dist/` as well):
- Official SUN Mobility logo for the operator's uniform: `frontend/public/brand/sun-mobility-logo.svg` (or `.png`).
- Licensed rigged operator model: `frontend/public/models/operator.glb` (Mixamo / Ready Player Me / Character Creator
  bone names, Idle + Walk clips).

## Dependency changes

None. Same Python packages and same npm packages as before (three.js, framer-motion, recharts, React).

## What changed in this release (Live Swap Monitor, 3D fleet deck)

- **Camera:** Auto / Front / Rear / Left / Right / Top / Isometric views, each auto-fitted to what is selected
  (the swap bay, the selected vehicle, the station or the whole deck). Zoom −/+, Fit and Reset buttons. Drag to orbit,
  right-drag or Shift+drag to pan, and the mouse wheel zooms after you click into the scene (page scrolling is not hijacked).
  The wheel zooms toward the point under the mouse; the buttons zoom toward the selected subject. The camera stops
  1.8 m from its target so it cannot pass into a vehicle, and zoom/pan reset when you select another station or VIN.
- **Industrial look:** sealed-concrete floor with saw-cut joints, yellow bay markings at the selected station,
  shadows always on, stations stand still (no spin or bob), no particle streams, restrained glow, smaller labels.
- **Live Swap Activity panel** (right side, for the selected VIN): VIN, station, battery packs, status, running/total
  time and every recorded backend event with its timestamp. While a swap runs, the step buttons are in the panel
  (same server rules as the vehicle card: fixed order, Key OFF and Key Fob independent).
- **Operator:** rebuilt code-built operator in the uniform from the reference sheet; optional GLB operator support.

- **Official SUN Mobility logo** (`frontend/public/brand/sun-mobility-logo.png`): sidebar, browser tab icon (emblem
  crop), operator polo chest and back, station nameplate and side panel, battery packs.
- **Stations limited to ST 01 – ST 05:** the backend now rejects starting a swap at any other station ID (HTTP 422;
  "st-02", "ST02" etc. are normalised to "ST 02"). The 3D deck always shows exactly these five stations; an unused
  one reads "No swaps yet". Older swaps recorded at other station IDs (e.g. "1") are kept unchanged in the database,
  history, Excel export and analytics — only hidden from the deck.

Unchanged: database schema, swap rules, the 900-second cooldown, CNC import/comparison, all other pages.

## Test results (run on 2026-12-19)

| Suite | Result |
|---|---|
| Backend tests (pytest) | 69 passed (incl. new station-rule tests) |
| Browser tests (`e2e/run.js`) | 35/35 passed |
| Swap animation test (1/2/3 BP, failure, refresh, link loss) | 21/21 passed |
| Live swap activity panel test | 22/22 passed |
| Camera views / zoom / pan test | 15/15 passed, no JS heap growth over 20 s |
| Zoom probe (overview, vehicle, swap bay, buttons, VIN switch) | checked frame by frame |
| Live database integrity check | ok |

## Known limitations

- The backend records these swap events: start, key off, key fob, TOTP received, each pack placed in / received from
  the station, end, completed or failed. It has no "vehicle detected", "battery identification" or
  "battery communication check" events, so those stages are not shown rather than faked.
- The operator and vehicles are built from code (stylised, not photoreal). Photoreal needs a licensed GLB.
- No official SUN Mobility logo file is included; the uniform shows plain "SUN MOBILITY" text until one is added.
