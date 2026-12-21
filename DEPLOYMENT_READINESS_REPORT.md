# 6DS Control Center: deployment readiness report

Date: 20 Dec 2026 · Prepared on the engineering laptop (Windows 11, Python 3.12, Chromium via Playwright).

## Status

**Ready to deploy. Not yet deployed.** No SUN Mobility server, DNS name or certificate has been made available, so
nothing has been checked at an internal HTTPS address. Real-world acceptance (DEPLOYMENT.md, "Final check", items 0–20)
is still to be done on the server. Everything below was tested on the laptop, using throw-away databases or a
temporary copy of the real database. No records were added to the real database by any test.

## Acceptance list run on this laptop (20 Dec)

`e2e/acceptance.js` ran the whole "Final check" list (DEPLOYMENT.md items 0–20) in a real browser. It used a
temporary copy of the real database, with the server in production mode and sign-in on.
- **Result: 27 checks passed, 0 failed, 2 not testable here.**
- Swaps ran on the real vehicles: `SAANJH00000000001` (1 BP, success, then cooldown) and `HF1NWL500P1502832`
  (3 BP, driven from the Live Swap Activity panel), plus one test vehicle `TESTACCEPT2BP0001` (2 BP, failed swap).
- The cooldown held after a browser refresh and after a server restart.
- The CNC file was generated from the copy's swaps, because no real CNC export was available.
- Record check after the run: the 30 original swaps were unchanged; only the 3 test swaps, 1 test vehicle, 3 CNC
  rows and the temporary accounts were added. Then the copy was deleted.
- The real database was confirmed untouched.

| # | Item | Result here |
|---|---|---|
| 0 | Address | Health, no API docs, database not downloadable: pass. **HTTPS padlock / redirect / company network: needs the real server** |
| 1–4 | Admin, Engineer, Viewer, user management | Pass (forced password change, Secure cookie, roles, disable signs out at once) |
| 5–7 | Registration, stations, parallel VINs | Pass |
| 8 | 1 / 2 / 3 BP | Pass (7 / 9 / 11 step buttons; 3 BP all 10 stamps in order; Excel downloads) |
| 9–10 | Success / failure | Pass (duration = end − start; failure needs category + reason; visible in Failure Intelligence) |
| 11 | Cooldown persistence | Pass (refresh and server restart) |
| 12–13 | Key OFF / Key Fob | Pass (separate buttons, separate timestamps) |
| 14 | CNC | Pass (generated file) |
| 15–16 | Live Swap Activity, 3D | Pass |
| 17 | Phone and tablet | Pass in Chromium emulation (iPhone 13, iPad). **Home-screen install on a real phone and real Safari: not testable here** |
| 18 | Offline | Pass |
| 19 | Backup and restore drill | Pass |
| 20 | Refresh and sign-out | Pass |

**Behaviour to be aware of (by design, not changed):** a vehicle's next swap uses the BP count of its last swap,
and only uses the registered default if it has no swaps. `HF1NWL500P1502832` is registered as 1 BP, but its last
9 swaps were 3 BP, so it now starts as 3 BP. If 1 BP is wrong for this vehicle, correct its registration in
Vehicle Management.

## Data protection

| Check | Result |
|---|---|
| Verified backup of the live database | `backend/db_backups/sixds-20261219-184701.db`: integrity ok, schema 3. Counts equal to live: vehicles 3, swaps 30, swap events 239, test sessions 1, audit 308 |
| Live database after all work and restarts | integrity ok, vehicles 3, swaps 30, swap events 239 (unchanged) |
| Restore into a separate copy | Unit test (backup → copy → app started on the copy → same VINs and swap total), plus `e2e/realcopy.js`: the real database copied, app run in production mode on the copy, API counts = database counts, copy deleted afterwards |
| Upgrade compatibility | Schema 2 → 3 adds only `users` and `auth_sessions`. Tested with records (unit test) and on the live database (counts unchanged). The 18 Dec recovery backup is schema 2 but contains no records, so it upgraded cleanly with nothing to compare |
| Upgrade safety | The app now writes a verified copy to `backups/pre-upgrade/` before any future upgrade and will not upgrade if the copy fails (tested) |
| Automatic backups | Every 24 h in production, integrity-checked, newest 30 kept (tested) |

**Problem found and fixed:** `manage backup` used to upgrade the database before copying it. As a result, the backup
taken on 19 Dec "before sign-in" (`sixds-20261219-181947.db`) is already at schema 3, with an empty users table.
No data was lost; its record counts equal the live database. The backup command now copies the database exactly as
it is, and refuses to run if the database file is missing instead of creating an empty one.

## Test results (final code, 20 Dec)

| Suite | What it covers | Result |
|---|---|---|
| Backend (pytest) | Swaps, steps, Key OFF / Key Fob independence, 900 s cooldown, CNC import and compare, analytics, stations, sign-in, roles, sessions, headers, backups, restore, upgrade, production guards | **88 passed** |
| `e2e/run.js` (browser) | Sessions, vehicles, two VINs in parallel, cooldown in UI and server, refresh and **backend restart** recovery, real-time second tab, history and Excel, CNC import and comparison, stations, timeline, mobile overflow | **35/35** |
| `e2e/prod.js` (browser, sign-in on) | Admin / Engineer / Viewer, forced password change, cross-site write refused, sign-out, 14 pages × 6 screen sizes, drawer menu, tap sizes, 3D pinch/drag, PWA manifest and service worker, no API caching, offline mode, headers | **24/24** |
| `e2e/realcopy.js` (copy of the real database, production mode) | Docs off, database not downloadable, 401 without a session, Secure cookie, API counts = database counts, history and monitor show the real VINs, ST 01–05, refresh keeps the session, Engineer blocked from admin, Viewer (iPhone size) read-only, records unchanged | **17/17** |
| 3D swap simulation | 1 / 2 / 3 BP operator sequences driven by real events | **21/21** |
| Live Swap Activity panel | Timeline from backend events, step buttons | **22/22** |
| 3D camera | Presets, zoom, pan, fit | **15/15** |
| Windows server start script | Production mode on a database copy: health ok, bound to 127.0.0.1 only, 401 without a session, foreign host header refused (400), log file written | Passed (Caddy and NSSM not installed, so HTTPS was not tested) |

**Not tested:**
- The Docker images (Docker is not installed on the laptop).
- Caddy and HTTPS.
- Real phones, real iPhone Safari, Firefox.
- The real network.

## Security checklist

| Requirement | Status |
|---|---|
| No default passwords | First admin gets a random one-time password (or one set once in `.env`) and must change it |
| No credentials in the project or ZIP | Scan found only throw-away test passwords in the test files. The ZIP excludes `backend/data`, `.env`, certificates and databases |
| Initial password file not left behind | Now deleted automatically once the admin changes the password, and at start-up. The laptop's file was removed on 20 Dec |
| Secure session cookies | HttpOnly + SameSite=Strict, + Secure in production (verified in production mode) |
| HTTPS enforcement | Caddy redirects http→https and sends HSTS (configuration written, not run) |
| Role-based access | Viewer: no writes (UI + server 403). Engineer: no users / audit / settings changes (403). Admin: users and settings (200) |
| Unauthorised API requests rejected | 401 on all data APIs without a session; the live WebSocket is closed without a session |
| Database files not reachable over the web | Verified in production mode; Caddy also blocks `*.db` and `/data/*` |
| Secrets storage | Only in `deploy/.env` on the server (not in the ZIP) |
| CORS / allowed origins | Same-origin only by default. The app refuses to start in production with `SIXDS_ALLOWED_ORIGINS=*` or with sign-in switched off |
| Not exposed publicly | App bound to the internal network only; firewall rule to be applied by IT |

## Other fixes in this round

- **Docker:** files that IT copies into the container, and the backup folder, arrive owned by root, and the app
  (which runs as an unprivileged user) could not have written to them. A start-up script now fixes ownership and
  then drops privileges. Not testable here.
- **`start.bat` and the Windows service script:** they picked the Microsoft Store `python` placeholder and failed.
  They now look for a Python that actually runs.

## Pending IT dependencies

1. Server/VM (Linux + Docker recommended, or Windows Server) and an administrator.
2. Internal DNS name.
3. TLS certificate, or approval to use Caddy's internal CA and push its root certificate to devices.
4. Firewall rule for 443/80, office network/VPN only.
5. Off-server backup of the backup folder.
6. Phone and tablet access to the internal network.

Once these are available: follow DEPLOYMENT.md, then complete the "Final check" table (items 0–20) at the real address.
Only after that can deployment be called complete.
