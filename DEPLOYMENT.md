# Deploying 6DS Control Center on a company server

This guide is for the person setting up the server (SUN Mobility IT). The result is the app at an internal
HTTPS address such as `https://6ds.sunmobility.internal`. Staff open it on desktop, tablet or phone over the
office network or VPN, and can install it as an app.

## What runs where

```
 phone / laptop ──HTTPS 443──► Caddy (certificate, HTTP→HTTPS redirect)
                                  │  only Caddy is reachable from the network
                                  ▼
                               6DS app (FastAPI + built React UI) on port 8000, internal only
                                  │
                               SQLite database on a persistent volume  ──► daily backups
```

* One app process (`--workers 1`): SQLite and the live-update hub expect a single process.
* The database is **never** inside the container image. It sits on the `sixds-data` volume (Docker) or a folder
  you choose (Windows), so rebuilding or updating the app does not touch it.
* API documentation (`/docs`, `/openapi.json`) is switched off in production and also blocked at Caddy.

## Requirements

| Item | Notes |
|---|---|
| Server/VM | Linux with Docker Engine + Compose v2 (recommended), or Windows Server (option B). 2 vCPU, 2 GB RAM, 10 GB disk is plenty. |
| DNS name | e.g. `6ds.sunmobility.internal` pointing at the server. |
| Firewall | Allow TCP 443 (and 80 for the redirect) from the office network/VPN only. Do **not** publish it to the internet. |
| Certificate | Either an IT-issued certificate for the name, or Caddy's internal CA (then install its root on company devices). |

## Option A: Docker (recommended)

```bash
# 1. copy the project folder to the server, then:
cd 6DS-Control-Center
cp deploy/.env.example deploy/.env
nano deploy/.env            # set SIXDS_HOSTNAME, SIXDS_ALLOWED_HOSTS, SIXDS_TLS, SIXDS_ADMIN_PASSWORD

# 2. build and start
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build

# 3. check
docker compose -f deploy/docker-compose.yml ps          # app should be "healthy"
curl -k https://6ds.sunmobility.internal/api/health      # {"status":"ok",...}
```

**Certificate.** Pick one:

* `SIXDS_TLS=internal`: Caddy creates its own CA. Export its root certificate with
  `docker compose -f deploy/docker-compose.yml exec caddy cat /data/caddy/pki/authorities/local/root.crt > 6ds-root.crt`
  and push it to company devices (Intune/GPO). Phones need it installed and trusted before the app can be installed as a PWA.
* IT certificate: put `6ds.crt` and `6ds.key` in `deploy/certs/` and set `SIXDS_TLS=/certs/6ds.crt /certs/6ds.key`.

### Bringing over the existing data

The current records are in `backend/data/sixds.db` on the engineering laptop. To carry them over:

1. On the laptop, in the `backend` folder, make a consistent copy. This copies the database exactly as it is,
   without upgrading it, then checks it and prints the record counts:
   ```
   python -m app.manage backup C:\temp\6ds-export
   integrity=ok  schema_version=3  vehicles=…, swaps=…, swap_events=…, …
   ```
   **Write down those counts.**
2. Copy the new `.db` file to the server. Before using it, check the copy arrived intact:
   `docker compose -f deploy/docker-compose.yml run --rm --no-deps app python -m app.manage verify-backup /backups/<file>.db`
   (put the file in the backup folder first). The counts must match step 1.
3. Load it into the volume **before the first start**:
   ```bash
   docker compose -f deploy/docker-compose.yml create app
   docker compose -f deploy/docker-compose.yml cp sixds-YYYYMMDD-HHMMSS.db app:/data/sixds.db
   docker compose -f deploy/docker-compose.yml up -d
   docker compose -f deploy/docker-compose.yml exec app python -m app.manage verify-backup /data/sixds.db
   ```
   The counts must still match step 1.

If a future version needs a database upgrade, the app first writes a verified copy of the old state to
`/backups/pre-upgrade/` and only then upgrades. If that copy cannot be made, it does not start. Upgrades only ever add.
Keep the exported copy until you have checked the records in the app.

## Option B: Windows server without Docker

Tested on Windows 11 with Python 3.12 (app part only; Caddy and NSSM were not installed on the test machine).

1. Install Python 3.12 from python.org **for all users**, plus [Caddy](https://caddyserver.com/download) and [NSSM](https://nssm.cc/).
   The release ZIP already contains the built UI (`frontend\dist`), so Node.js is only needed if you change the frontend.
2. Unzip to e.g. `C:\6DS`. Edit the defaults at the top of `deploy\windows\start-production.ps1`: data folder,
   backup folder, host name, port. Put the data folder on a disk that is backed up, and to move existing records,
   copy the exported `.db` there as `sixds.db` before the first start (see "Bringing over the existing data").
3. Leave `SIXDS_ADMIN_PASSWORD` unset. The first start writes a one-time password to `initial-admin-password.txt`
   in the data folder, readable by administrators only, and deletes it once the admin has chosen their own password.
4. Install both as services:
   ```powershell
   nssm install 6DS-App powershell.exe -ExecutionPolicy Bypass -File "C:\6DS\deploy\windows\start-production.ps1"
   nssm install 6DS-Caddy C:\6DS\caddy.exe run --config C:\6DS\deploy\windows\Caddyfile
   nssm start 6DS-App; nssm start 6DS-Caddy
   ```
5. Windows Firewall: allow inbound 443/80 for the office network only. Port 8000 stays bound to `127.0.0.1`.
6. Admin commands on Windows: open PowerShell in `C:\6DS\backend`, set `$env:SIXDS_DATA_DIR = 'D:\6DS\data'`, then
   use `python -m app.manage …` exactly as in the Docker examples below (paths without `/data`).

## First sign-in and users

* The first account is **`admin`**. Its password is `SIXDS_ADMIN_PASSWORD`, or, if that was empty, a random one
  written to `initial-admin-password.txt` in the data folder (`docker compose … exec app cat /data/initial-admin-password.txt`).
  The app deletes that file itself as soon as the admin has chosen a new password (and again at every start, if
  one is left over). If you used `SIXDS_ADMIN_PASSWORD`, remove it from `deploy/.env` after the first sign-in; the log warns while it is still set.
* The admin must choose a new password at first sign-in (at least 10 characters, not containing the user name).
* Add people in **Settings → Users**. New users also choose their own password at first sign-in.

| Role | Can do |
|---|---|
| Viewer | Read-only: dashboards, monitor, history, analytics, CNC comparison. No write buttons are shown, and the server refuses writes. |
| Engineer | Everything operational: swaps (Key OFF, Key Fob, TOTP, BP steps, results), vehicles, sessions, CNC import and review. |
| Admin | Engineer + users, thresholds, audit trail. The last active admin cannot be disabled or demoted. |

From the server command line (e.g. a locked-out admin):

```bash
docker compose -f deploy/docker-compose.yml exec app python -m app.manage list-users
docker compose -f deploy/docker-compose.yml exec app python -m app.manage reset-password admin
docker compose -f deploy/docker-compose.yml exec app python -m app.manage create-user priya ENGINEER --name "Priya S"
```

## Security in place

* Passwords hashed with scrypt; sessions are random tokens in an `HttpOnly`, `Secure`, `SameSite=Strict` cookie
  (only a hash is stored). Sessions expire after `SIXDS_SESSION_HOURS` (12 h); disabling a user or changing their
  role or password signs them out everywhere.
* Sign-in is rate limited: 5 failed attempts per 15 minutes per address and per user name.
* Every `/api` call and the live WebSocket require a valid session and the right role; writes from other web
  sites are refused (origin check).
* Headers: Content-Security-Policy, HSTS, `X-Content-Type-Options`, `Referrer-Policy`, frame blocking. API responses
  are `Cache-Control: no-store`.
* No database path, secrets or internal addresses are shown in the UI in production. Every change is in the audit trail with the user name.

## Backups and restore

* Automatic: every `SIXDS_BACKUP_HOURS` (24) the app writes a consistent copy (SQLite online backup + integrity
  check) to `/backups`, mapped to `SIXDS_BACKUP_PATH` on the host. The newest `SIXDS_BACKUP_KEEP` (30) are kept.
  **Copy that folder off the server** with your normal backup tool.
* On demand: `docker compose -f deploy/docker-compose.yml exec app python -m app.manage backup` (prints integrity and record counts).
* Check any backup file without changing it: `… exec app python -m app.manage verify-backup /backups/<file>.db`.
* **Restore drill (do this once after go-live, then every few months).** Prove a backup can actually be restored,
  without touching the live data, by starting a second, temporary copy of the app on it:
  ```bash
  mkdir -p /tmp/6ds-drill && cp backups/sixds-YYYYMMDD-HHMMSS.db /tmp/6ds-drill/sixds.db
  docker run --rm -d --name 6ds-drill -v /tmp/6ds-drill:/data -p 127.0.0.1:8099:8000 sixds-control-center:latest
  curl -s http://127.0.0.1:8099/api/health                                   # status ok
  docker exec 6ds-drill python -m app.manage verify-backup /data/sixds.db    # same counts as the backup
  docker rm -f 6ds-drill && rm -rf /tmp/6ds-drill
  ```
* Restore for real (only when the live database is lost or damaged):
  ```bash
  docker compose -f deploy/docker-compose.yml stop app
  docker compose -f deploy/docker-compose.yml cp backups/sixds-YYYYMMDD-HHMMSS.db app:/data/sixds.db
  docker compose -f deploy/docker-compose.yml start app
  ```

## Updating to a new version

```bash
docker compose -f deploy/docker-compose.yml exec app python -m app.manage backup     # safety copy first
docker compose -f deploy/docker-compose.yml --env-file deploy/.env up -d --build
```

Open pages show "A new version is ready → Update now". Installed phone apps pick it up the same way.

## Monitoring

* Health: `GET https://<host>/api/health` returns 200 with `{"status":"ok"}`. Docker marks the container unhealthy if it fails.
* Logs: `docker compose -f deploy/docker-compose.yml logs -f app`; app log file `/data/logs/sixds.log` (rotated); Caddy access log `/data/access.log` in the caddy volume.

## Phones, tablets and installing the app

* Works from 320 px phones up to large desktops. On phones and tablets the menu is behind the ☰ button. The 3D deck
  supports one finger to rotate, two to pinch-zoom and move, and has a camera-view menu.
* Install: Android/Chrome shows **Install app** in the side menu. On iPhone/iPad use **Share → Add to Home Screen** in Safari.
* Offline: the app shell opens, but a banner says it is offline and every swap/change button is disabled. Nothing
  about vehicles or swaps is stored on the device; API data is never cached.
* 3D quality: **Settings → Display → 3D graphics quality** (Auto picks *Low* on phones and low-memory devices).

## Troubleshooting

| Symptom | Likely cause and fix |
|---|---|
| Browser shows a certificate warning | `SIXDS_TLS=internal` and the Caddy root certificate is not installed on that device; install it (see Certificate above) or use an IT-issued certificate. |
| "400 Invalid host header" | The address used is not in `SIXDS_ALLOWED_HOSTS`. Add it (comma-separated) and restart `app`. |
| Sign-in works but you are immediately signed out | The page was opened over plain `http://`: production cookies are HTTPS-only. Use the `https://` address. |
| Live badge stays "Offline" / no live updates | The proxy is not passing WebSockets: use the supplied Caddyfile unchanged; check `docker compose … logs caddy`. |
| App container keeps restarting | `docker compose … logs app`. "SIXDS_AUTH=0 is refused" or "SIXDS_ALLOWED_ORIGINS=* is refused": remove that line from `.env`. "cannot change owner" or a backup error means the data/backup folder is on storage that does not allow `chown` (e.g. some network shares); use a local disk or a Docker volume. |
| Admin locked out | `… exec app python -m app.manage reset-password admin`. Five wrong passwords block that user for 15 minutes. |
| "Python was not found" on Windows | The Microsoft Store placeholder is first on PATH. Install Python 3.12 from python.org for all users, or set `SIXDS_PYTHON` to its `python.exe`. |
| Records look missing after a move | Do not start anything else on that database. Run `manage verify-backup` on the live file and on the export, and compare the counts. If they differ, restore the export (see Backups). |

## Security checklist (tick before go-live)

- [ ] `deploy/.env` exists only on the server, readable by administrators only; it is not in the ZIP or any share.
- [ ] `SIXDS_ADMIN_PASSWORD` removed from `.env` after the first sign-in; `initial-admin-password.txt` is gone from the data folder.
- [ ] Each person has their own account with the lowest role they need; no shared logins.
- [ ] The address opens only over HTTPS with a trusted certificate; `http://` redirects to `https://`.
- [ ] Ports 443/80 are reachable only from the office network/VPN; port 8000 is not reachable from any other machine.
- [ ] `https://<host>/docs` and `https://<host>/openapi.json` return 404.
- [ ] `SIXDS_ALLOWED_HOSTS` is set to the real name; `SIXDS_ALLOWED_ORIGINS` is empty (same-site only).
- [ ] The backup folder is copied off the server by the normal backup system, and a restore drill has passed.

Already enforced by the app (no action needed): hashed passwords, Secure/HttpOnly/SameSite=Strict session cookie,
server-side role checks on every API call and the WebSocket, refusal of writes from other sites, sign-in rate limit,
security headers, no caching of API data, API docs off. The app refuses to start in production if sign-in is
switched off or all origins are allowed.

## What IT needs to provide (pending)

| # | Item | Why |
|---|---|---|
| 1 | A server/VM (Linux + Docker recommended, or Windows Server) and an admin who can run the steps above | Nowhere to run the app yet |
| 2 | Internal DNS name (e.g. `6ds.sunmobility.internal`) | The address staff will use; goes in `SIXDS_HOSTNAME` / `SIXDS_ALLOWED_HOSTS` |
| 3 | TLS certificate for that name, or approval to use Caddy's internal CA plus pushing its root certificate to devices | HTTPS; phones need a trusted certificate to install the app |
| 4 | Firewall rule: 443/80 from office network/VPN only | Internal access only |
| 5 | Backup target for the server's backup folder | Off-server copies |
| 6 | Mobile device access (Wi-Fi/VPN) to the internal network | Phone/tablet use |

## Final check after deployment

Deployment is complete only when this list has been done **on the real server, at the real address**, from a
laptop and a phone on the company network. Use a real vehicle and a real station for the swap checks. Mark any
records made only for testing with "TEST" in the session scope, and do not fabricate results.

**Before:** run `manage verify-backup` on the live database and write down the counts (C1).

A rehearsal of this list can be run automatically against a copy of any database (it never writes to the
original): `node e2e/acceptance.js <path-to-sixds.db>`. It needs Node.js and Playwright; results for this release
are in DEPLOYMENT_READINESS_REPORT.md. It does **not** replace doing the list on the real server.

| # | Check | Pass when |
|---|---|---|
| 0 | `https://<host>` from laptop and phone | Valid padlock, no warning; `http://` redirects; `/docs` → 404; `/api/health` → 200 |
| 1 | Admin login | Admin signs in (forced password change on a new install) |
| 2 | Engineer login | Engineer sees swap controls and no Users card |
| 3 | Viewer login | "Read-only" banner, no write buttons; CNC Import and Manual Swaps are not in the menu |
| 4 | User management | Admin creates, edits role, disables and re-enables a user; a disabled user is signed out at once |
| 5 | Vehicle registration and selection | Register (or select) the VIN; invalid VINs are refused |
| 6 | Station selection | The station dropdown offers only ST 01 – ST 05; the chosen station is saved on the swap |
| 7 | VIN-wise swaps | Two VINs run at the same time with independent timers |
| 8 | 1 BP / 2 BP / 3 BP | One swap per configuration shows the right number of packs, step buttons and Excel columns |
| 9 | Successful swap | Result "Success" recorded, duration = end − start, row in History |
| 10 | Failed swap | Failure needs category + reason; timer stops; row in History and Failure Intelligence |
| 11 | 900 s cooldown persistence | After a swap the VIN is locked for 15 min; it stays locked after a browser refresh **and** after `docker compose restart app` |
| 12 | Key OFF | Stamped on its own button, with its own time |
| 13 | Key Fob | Stamped independently of Key OFF; neither stamps the other |
| 14 | CNC import and comparison | Import a real CNC export; Matched / Mismatch / CNC only / Manual only classifications appear; manual records unchanged |
| 15 | Live Swap Activity | The right-hand timeline updates live, with the actual timestamps from the step buttons |
| 16 | 3D visualisation | Stations, the selected VIN's vehicle and the operator animation follow the real swap |
| 17 | Phone and tablet | Menu opens from ☰, all pages fit, 3D pinch/rotate works, app installs to the home screen |
| 18 | Offline | Airplane mode: offline banner, all write buttons disabled; returns to normal when back online |
| 19 | Backup and restore | A scheduled or manual backup exists, `verify-backup` is ok, and the restore drill passes |
| 20 | Refresh and session | Refresh keeps you signed in and a running swap keeps its timer; Sign out ends the session |

**After:** run `manage verify-backup` again. The counts must equal C1 plus only the records you deliberately made in steps 5–14.
