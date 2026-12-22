import asyncio
import logging
import logging.handlers
import mimetypes
import re
from contextlib import asynccontextmanager
from pathlib import Path
from typing import Optional
from urllib.parse import urlsplit

from fastapi import Depends, FastAPI, File, Header, Query, Request, UploadFile, WebSocket, WebSocketDisconnect
from fastapi.exceptions import RequestValidationError
from fastapi.responses import FileResponse, JSONResponse, Response
from fastapi.staticfiles import StaticFiles
from starlette.concurrency import run_in_threadpool

from . import auth, backup, clock, config, db
from .errors import ApiError
from .models import (CncImportIn, EndSwapIn, LoginIn, PasswordChangeIn, ReviewIn, ResultIn, SessionIn, SettingsIn,
                     StartSwapIn, StepIn, UserCreateIn, UserPatchIn, VehicleIn, VehiclePatch, VoidIn)
from .realtime import hub
from .services import analytics, anomalies, cnc, compare, dashboard, steps as st, swaps as sw, timeline
from .services import swap_xlsx
from .services import stations as stmap
from .services.queries import Filters

mimetypes.add_type("application/manifest+json", ".webmanifest")
log = logging.getLogger("sixds")


def _setup_logging() -> None:
    root = logging.getLogger("sixds")
    if root.handlers:
        return
    root.setLevel(logging.INFO)
    fmt = logging.Formatter("%(asctime)s %(levelname)s %(name)s: %(message)s")
    sh = logging.StreamHandler(); sh.setFormatter(fmt); root.addHandler(sh)
    lf = config.log_file()
    if lf:
        lf.parent.mkdir(parents=True, exist_ok=True)
        fh = logging.handlers.RotatingFileHandler(lf, maxBytes=10 * 1024 * 1024, backupCount=10, encoding="utf-8")
        fh.setFormatter(fmt); root.addHandler(fh)


@asynccontextmanager
async def lifespan(app: FastAPI):
    _setup_logging()
    if config.production() and not config.auth_enabled():
        raise RuntimeError("SIXDS_AUTH=0 is refused when SIXDS_ENV=production: sign-in cannot be turned off on a server")
    if config.production() and "*" in config.allowed_origins():
        raise RuntimeError("SIXDS_ALLOWED_ORIGINS=* is refused in production: list the exact https:// origins")
    db.init_db()
    if config.auth_enabled():
        auth.bootstrap_admin()
    else:
        log.warning("SIXDS_AUTH=0 — sign-in is DISABLED. Use only for local automated tests.")
    await hub.start()
    backups = asyncio.create_task(backup.scheduler())
    log.info("6DS Control Center started (%s)", "production" if config.production() else "development")
    yield
    backups.cancel()
    await hub.stop()


PROD = config.production()
app = FastAPI(title="6DS Engineering Control Center", version="1.0.0", lifespan=lifespan,
              # no public API documentation in production
              docs_url=None if PROD else "/docs", redoc_url=None if PROD else "/redoc",
              openapi_url=None if PROD else "/openapi.json")

if config.allowed_hosts():
    from starlette.middleware.trustedhost import TrustedHostMiddleware
    app.add_middleware(TrustedHostMiddleware, allowed_hosts=config.allowed_hosts() + ["localhost", "127.0.0.1"])
if config.allowed_origins():
    from fastapi.middleware.cors import CORSMiddleware
    app.add_middleware(CORSMiddleware, allow_origins=config.allowed_origins(), allow_credentials=True,
                       allow_methods=["GET", "POST", "PUT", "PATCH"], allow_headers=["Content-Type", "X-Actor"])


def _err(status: int, code: str, message: str) -> JSONResponse:
    return JSONResponse(status_code=status, content={"detail": {"code": code, "message": message}},
                        headers={"Cache-Control": "no-store"})


def _same_origin(origin: Optional[str], host: Optional[str]) -> bool:
    if not origin:
        return True  # non-browser clients send no Origin; cookies are SameSite=Strict anyway
    try:
        o = urlsplit(origin)
    except ValueError:
        return False
    if origin in config.allowed_origins():
        return True
    return bool(host) and o.netloc.lower() == host.lower()


CSP = ("default-src 'self'; script-src 'self'; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; "
       "font-src 'self' https://fonts.gstatic.com data:; img-src 'self' data: blob:; connect-src 'self' ws: wss:; "
       "worker-src 'self'; manifest-src 'self'; frame-ancestors 'none'; base-uri 'self'; form-action 'self'; "
       "object-src 'none'")


@app.middleware("http")
async def guard(request: Request, call_next):
    """Sign-in and role check for /api, same-origin check for writes, no caching of API data, security headers."""
    path = request.url.path
    if path.startswith("/api/"):
        if request.method not in ("GET", "HEAD", "OPTIONS") and not _same_origin(
                request.headers.get("origin"), request.headers.get("x-forwarded-host") or request.headers.get("host")):
            return _err(403, "BAD_ORIGIN", "Request from another site was refused")
        if config.auth_enabled() and path not in auth.PUBLIC_PATHS:
            token = request.cookies.get(auth.COOKIE)

            def _resolve():
                conn = db.connect()
                try:
                    return auth.resolve(conn, token)
                finally:
                    conn.close()
            user = await run_in_threadpool(_resolve)
            if not user:
                return _err(401, "AUTH_REQUIRED", "Please sign in")
            if user["must_change_password"] and path not in auth.PASSWORD_CHANGE_PATHS:
                return _err(403, "PASSWORD_CHANGE_REQUIRED", "Choose a new password first")
            need = auth.required_role(request.method, path)
            if not auth.allowed(user["role"], need):
                return _err(403, "FORBIDDEN",
                            f"Your role ({auth.ROLE_LABEL[user['role']]}) cannot do this — {auth.ROLE_LABEL[need]} needed")
            request.state.user = user
    resp = await call_next(request)
    h = resp.headers
    h.setdefault("X-Content-Type-Options", "nosniff")
    h.setdefault("Referrer-Policy", "same-origin")
    h.setdefault("X-Frame-Options", "DENY")
    h.setdefault("Permissions-Policy", "camera=(), microphone=(), geolocation=(), payment=()")
    h.setdefault("Content-Security-Policy", CSP)
    if config.cookie_secure():
        h.setdefault("Strict-Transport-Security", "max-age=31536000")
    if path.startswith("/api/"):
        h["Cache-Control"] = "no-store"  # vehicle and swap data are never stored by browsers or the service worker
    return resp


@app.exception_handler(ApiError)
async def api_error(_: Request, e: ApiError):
    return JSONResponse(status_code=e.status, content={"detail": e.body()})


@app.exception_handler(RequestValidationError)
async def validation_error(_: Request, e: RequestValidationError):
    errs = [{"field": ".".join(str(p) for p in x["loc"] if p not in ("body", "query")),
             "message": x["msg"].replace("Value error, ", "")} for x in e.errors()]
    return JSONResponse(status_code=422, content={"detail": {
        "code": "VALIDATION_ERROR", "message": "; ".join(f"{x['field']}: {x['message']}" for x in errs),
        "errors": errs}})


@app.exception_handler(Exception)
async def unhandled(_: Request, e: Exception):
    import logging
    logging.getLogger("sixds").exception("Unhandled error")
    msg = str(e)
    code = "INTEGRITY_ERROR" if "constraint" in msg.lower() or "abort" in msg.lower() else "INTERNAL_ERROR"
    return JSONResponse(status_code=409 if code == "INTEGRITY_ERROR" else 500,
                        content={"detail": {"code": code, "message": msg if code == "INTEGRITY_ERROR"
                                            else "Unexpected server error"}})


def actor(request: Request, x_actor: Optional[str] = Header(default=None)) -> str:
    """Who is acting, for the audit log: the signed-in user. (Only with sign-in disabled for tests: X-Actor.)"""
    u = getattr(request.state, "user", None)
    if u:
        return u["username"]
    a = re.sub(r"[^\w .@-]", "", (x_actor or "engineer"))[:60].strip()
    return a or "engineer"


def _client(request: Request) -> str:
    return request.client.host if request.client else "unknown"


def _set_cookie(resp: Response, token: str) -> None:
    resp.set_cookie(auth.COOKIE, token, max_age=config.session_hours() * 3600, httponly=True, samesite="strict",
                    secure=config.cookie_secure(), path="/")


# ---------------------------------------------------------------- sign-in
@app.post("/api/auth/login")
def auth_login(body: LoginIn, request: Request, response: Response, conn=Depends(db.get_conn)):
    if not config.auth_enabled():
        raise ApiError(400, "AUTH_DISABLED", "Sign-in is disabled on this server")
    token, user = auth.login(conn, body.username, body.password, _client(request),
                             request.headers.get("user-agent", ""))
    _set_cookie(response, token)
    return {"user": user}


@app.post("/api/auth/logout")
def auth_logout(request: Request, response: Response, conn=Depends(db.get_conn)):
    auth.logout(conn, request.cookies.get(auth.COOKIE))
    response.delete_cookie(auth.COOKIE, path="/")
    return {"ok": True}


@app.get("/api/auth/me")
def auth_me(request: Request, conn=Depends(db.get_conn)):
    if not config.auth_enabled():
        return {"auth": False, "user": {"id": 0, "username": "engineer", "display_name": "Engineer", "role": "ADMIN",
                                        "role_label": "Admin", "active": True, "must_change_password": False}}
    u = auth.resolve(conn, request.cookies.get(auth.COOKIE))
    if not u:
        raise ApiError(401, "AUTH_REQUIRED", "Please sign in")
    return {"auth": True, "user": auth.public_user(u)}


@app.post("/api/auth/password")
def auth_password(body: PasswordChangeIn, request: Request, conn=Depends(db.get_conn)):
    u = request.state.user
    if not auth.verify_password(body.current_password, u["password_hash"]):
        raise ApiError(422, "BAD_CREDENTIALS", "Current password is wrong")
    if body.new_password == body.current_password:
        raise ApiError(422, "WEAK_PASSWORD", "Choose a different password")
    auth.check_password_policy(body.new_password, u["username"])
    with db.tx(conn):
        conn.execute("UPDATE users SET password_hash=?, must_change_password=0, updated_at=? WHERE id=?",
                     (auth.hash_password(body.new_password), clock.now_iso(), u["id"]))
        auth.drop_sessions(conn, u["id"], keep_token=request.cookies.get(auth.COOKIE))  # sign out other devices
        db.audit(conn, u["username"], "PASSWORD_CHANGED", "user", u["id"])
    auth.remove_initial_password_file(conn)
    return {"user": auth.public_user(db.one(conn, "SELECT * FROM users WHERE id=?", (u["id"],)))}


# ---------------------------------------------------------------- users (admin)
@app.get("/api/users")
def users(conn=Depends(db.get_conn)):
    return {"items": [auth.public_user(u) for u in db.rows(conn, "SELECT * FROM users ORDER BY username")],
            "roles": [{"role": r, "label": auth.ROLE_LABEL[r]} for r in auth.ROLES]}


@app.post("/api/users", status_code=201)
def add_user(body: UserCreateIn, conn=Depends(db.get_conn), who=Depends(actor)):
    return auth.create_user(conn, who, body.username, body.password, body.role.upper(), body.display_name,
                            must_change=True)


@app.patch("/api/users/{uid}")
def edit_user(uid: int, body: UserPatchIn, request: Request, conn=Depends(db.get_conn), who=Depends(actor)):
    with db.tx(conn):
        u = db.one(conn, "SELECT * FROM users WHERE id=?", (uid,))
        if not u:
            raise ApiError(404, "USER_NOT_FOUND", "User not found")
        role = body.role.upper() if body.role else u["role"]
        if role not in auth.ROLES:
            raise ApiError(422, "BAD_ROLE", f"Role must be one of {', '.join(auth.ROLES)}")
        active = u["active"] if body.active is None else int(body.active)
        if u["role"] == "ADMIN" and u["active"] and (role != "ADMIN" or not active):
            others = db.one(conn, "SELECT COUNT(*) n FROM users WHERE role='ADMIN' AND active=1 AND id<>?", (uid,))["n"]
            if not others:
                raise ApiError(409, "LAST_ADMIN", "At least one active Admin must remain")
        sets, p, changes = ["role=?", "active=?", "updated_at=?"], [role, active, clock.now_iso()], {}
        if role != u["role"]:
            changes["role"] = {"from": u["role"], "to": role}
        if active != u["active"]:
            changes["active"] = bool(active)
        if body.display_name is not None:
            sets.append("display_name=?"); p.append(body.display_name.strip() or None)
            changes["display_name"] = body.display_name
        if body.password:
            auth.check_password_policy(body.password, u["username"])
            sets += ["password_hash=?", "must_change_password=1"]; p.append(auth.hash_password(body.password))
            changes["password"] = "reset"
        conn.execute(f"UPDATE users SET {', '.join(sets)} WHERE id=?", (*p, uid))
        if body.password or not active or role != u["role"]:
            auth.drop_sessions(conn, uid)  # takes effect immediately on every device
        db.audit(conn, who, "USER_UPDATED", "user", uid, {"username": u["username"], **changes})
    if body.password:
        auth.limiter.clear(f"user:{u['username'].lower()}")
    return auth.public_user(db.one(conn, "SELECT * FROM users WHERE id=?", (uid,)))


def filters(date_from: Optional[str] = None, date_to: Optional[str] = None, mode: Optional[str] = None,
            vehicle_type: Optional[str] = None, bp: Optional[int] = None, vin: Optional[str] = None,
            station: Optional[str] = None, session_id: Optional[int] = None, status: Optional[str] = None,
            tz: int = Query(0, ge=-840, le=840)) -> Filters:
    for name, val, allowed in (("mode", mode, {"ONLINE", "OFFLINE"}), ("vehicle_type", vehicle_type, {"FLEET", "RETAIL"})):
        if val and val.upper() not in allowed:
            raise ApiError(422, "BAD_FILTER", f"{name} must be one of {sorted(allowed)}")
    if bp is not None and bp not in (1, 2, 3):
        raise ApiError(422, "BAD_FILTER", "bp must be 1, 2 or 3")
    return Filters(date_from, date_to, mode.upper() if mode else None, vehicle_type.upper() if vehicle_type else None,
                   bp, vin, station, session_id, status, tz)


# ---------------------------------------------------------------- meta
@app.get("/api/health")
def health(conn=Depends(db.get_conn)):
    conn.execute("SELECT 1")
    adm = db.one(conn, "SELECT must_change_password m FROM users WHERE username='admin'")
    return {"status": "ok", "server_now": clock.now_iso(), "cooldown_seconds": config.COOLDOWN_SECONDS,
            "schema_version": db.one(conn, "SELECT MAX(version) v FROM schema_migrations")["v"],
            # sign-in troubleshooting, no secrets: how the first admin was made at this start, and whether
            # the admin has already replaced that start-up password
            "first_admin": auth.FIRST_ADMIN,
            "admin_password_changed": None if adm is None else not adm["m"]}


@app.get("/api/time")
def server_time():
    return {"server_now": clock.now_iso()}


# ---------------------------------------------------------------- vehicles
@app.get("/api/vehicles")
def vehicles(conn=Depends(db.get_conn)):
    return {"items": sw.vehicle_states(conn), "server_now": clock.now_iso()}


@app.post("/api/vehicles", status_code=201)
def add_vehicle(body: VehicleIn, conn=Depends(db.get_conn), who=Depends(actor)):
    v = sw.register_vehicle(conn, body, who)
    hub.notify("vehicle_changed", vin=v["vin"])
    return sw.vehicle_detail(conn, v["vin"])


@app.get("/api/vehicles/{vin}")
def vehicle(vin: str, conn=Depends(db.get_conn)):
    return sw.vehicle_detail(conn, vin.upper())


@app.patch("/api/vehicles/{vin}")
def edit_vehicle(vin: str, body: VehiclePatch, conn=Depends(db.get_conn), who=Depends(actor)):
    sw.patch_vehicle(conn, vin.upper(), body, who)
    hub.notify("vehicle_changed", vin=vin.upper())
    return sw.vehicle_detail(conn, vin.upper())


# ---------------------------------------------------------------- sessions
@app.get("/api/sessions")
def sessions(conn=Depends(db.get_conn)):
    return {"items": sw.list_sessions(conn)}


@app.post("/api/sessions", status_code=201)
def new_session(body: SessionIn, conn=Depends(db.get_conn), who=Depends(actor)):
    s = sw.create_session(conn, body, who)
    hub.notify("session_changed", session_id=s["id"])
    return s


@app.get("/api/sessions/{sid}")
def session_detail(sid: int, conn=Depends(db.get_conn)):
    s = sw.get_session(conn, sid)
    s["swaps"] = sw.list_swaps(conn, Filters(session_id=sid), limit=1000)["items"]
    return s


@app.post("/api/sessions/{sid}/close")
def end_session(sid: int, conn=Depends(db.get_conn), who=Depends(actor)):
    s = sw.close_session(conn, sid, who)
    hub.notify("session_changed", session_id=sid)
    return s


# ---------------------------------------------------------------- swaps
@app.post("/api/swaps/start", status_code=201)
def start(body: StartSwapIn, conn=Depends(db.get_conn), who=Depends(actor)):
    r = sw.start_swap(conn, body, who)
    hub.notify("swap_started", vin=r["vin"], txn_id=r["txn_id"])
    return r


@app.post("/api/swaps/{txn_id}/end")
def end(txn_id: str, body: EndSwapIn, conn=Depends(db.get_conn), who=Depends(actor)):
    r = sw.end_swap(conn, txn_id, body, who)
    hub.notify("swap_ended", vin=r["vin"], txn_id=txn_id, status=r["status"])
    return r


@app.post("/api/swaps/{txn_id}/step")
def step(txn_id: str, body: StepIn, conn=Depends(db.get_conn), who=Depends(actor)):
    r = st.record_step(conn, txn_id, body.key, who)
    hub.notify("swap_step", vin=r["vin"], txn_id=txn_id, step=body.key)
    return r


@app.post("/api/swaps/{txn_id}/result")
def result(txn_id: str, body: ResultIn, conn=Depends(db.get_conn), who=Depends(actor)):
    r = sw.record_result(conn, txn_id, body, who)
    hub.notify("swap_result", vin=r["vin"], txn_id=txn_id, status=r["status"])
    return r


@app.post("/api/swaps/{txn_id}/void")
def void(txn_id: str, body: VoidIn, conn=Depends(db.get_conn), who=Depends(actor)):
    r = sw.void_swap(conn, txn_id, body, who)
    hub.notify("swap_voided", vin=r["vin"], txn_id=txn_id)
    return r


@app.get("/api/swaps")
def swap_list(f: Filters = Depends(filters), limit: int = Query(200, ge=1, le=2000), offset: int = Query(0, ge=0),
              order: str = Query("desc", pattern="^(asc|desc)$"), conn=Depends(db.get_conn)):
    return sw.list_swaps(conn, f, limit, offset, order)


@app.get("/api/swaps/export.csv")
def swap_export(f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    import csv, io
    items = sw.list_swaps(conn, f, limit=100000)["items"]
    cols = ["txn_id", "external_txn_id", "session_code", "vin", "vehicle_type", "swap_mode", "bp_config", "station",
            "start_ts", "end_ts", "duration_sec", "status", "failure_category", "failure_reason", "error_code",
            "failure_description", "remarks", "void_reason"]
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(cols)
    for r in items:
        w.writerow([("'" + str(r[c]) if isinstance(r[c], str) and r[c][:1] in "=+-@" else r[c]) if r[c] is not None else ""
                    for c in cols])  # neutralise spreadsheet formula injection
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="swap_history.csv"'})


@app.get("/api/swaps/export.xlsx")
def swap_export_xlsx(f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    data = swap_xlsx.build(conn, f)
    return Response(data, media_type="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
                    headers={"Content-Disposition": 'attachment; filename="swap_step_timing.xlsx"'})


@app.get("/api/analytics/steps")
def analytics_steps(f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    items = sw.list_swaps(conn, f, limit=100000)["items"]
    return st.step_stats(conn, [x for x in items if x["status"] in ("SUCCESS", "FAILED")])


@app.get("/api/swaps/{txn_id}")
def swap_one(txn_id: str, conn=Depends(db.get_conn)):
    return sw.get_swap(conn, txn_id)


# ---------------------------------------------------------------- monitor / dashboards
@app.get("/api/monitor")
def monitor(conn=Depends(db.get_conn)):
    return {"vehicles": sw.vehicle_states(conn), "server_now": clock.now_iso(),
            "recent": sw.list_swaps(conn, Filters(), limit=25)["items"],
            "open_sessions": [s for s in sw.list_sessions(conn) if s["status"] == "OPEN"]}


@app.get("/api/dashboard/overview")
def overview(f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    return dashboard.overview(conn, f)


@app.get("/api/analytics/engineering")
def engineering(f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    return dashboard.engineering(conn, f)


@app.get("/api/analytics/vehicles")
def vehicle_perf(f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    return analytics.vehicle_performance(conn, f)


@app.get("/api/analytics/vehicles/{vin}")
def vehicle_hist(vin: str, f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    return analytics.vehicle_history(conn, vin.upper(), f)


@app.get("/api/analytics/failures")
def failures(f: Filters = Depends(filters), conn=Depends(db.get_conn)):
    return analytics.failure_intelligence(conn, f)


@app.get("/api/analytics/stations")
def stations(f: Filters = Depends(filters), compare: Optional[str] = None, conn=Depends(db.get_conn)):
    return analytics.station_analytics(conn, f, [c for c in (compare or "").split("|") if c] or None)


@app.get("/api/station-map")
def station_map(conn=Depends(db.get_conn)):
    """Read-only: every recorded station ID with the VINs that have swaps there."""
    return stmap.station_map(conn)


@app.get("/api/anomalies")
def anomaly_list(conn=Depends(db.get_conn)):
    return anomalies.detect(conn)


@app.get("/api/timeline")
def timeline_events(vin: Optional[str] = None, session_id: Optional[int] = None, date_from: Optional[str] = None,
                    date_to: Optional[str] = None, limit: int = Query(1000, ge=1, le=5000),
                    conn=Depends(db.get_conn)):
    return timeline.build(conn, vin.upper() if vin else None, session_id, date_from, date_to, limit)


# ---------------------------------------------------------------- CNC
@app.post("/api/cnc/preview")
async def cnc_preview(file: UploadFile = File(...), conn=Depends(db.get_conn), who=Depends(actor)):
    chunks, size = [], 0
    while True:
        chunk = await file.read(1024 * 1024)
        if not chunk:
            break
        size += len(chunk)
        if size > config.MAX_UPLOAD_BYTES:
            raise ApiError(413, "FILE_TOO_LARGE", f"File exceeds {config.MAX_UPLOAD_BYTES // 1048576} MB")
        chunks.append(chunk)
    from starlette.concurrency import run_in_threadpool
    out = await run_in_threadpool(cnc.stage_upload, conn, file.filename or "", b"".join(chunks), who)
    out["default_tz_offset_min"] = db.get_settings(conn)["cnc_tz_offset_min"]
    return out


@app.post("/api/cnc/import", status_code=201)
def cnc_import(body: CncImportIn, conn=Depends(db.get_conn), who=Depends(actor)):
    r = cnc.run_import(conn, body, who)
    hub.notify("cnc_imported", import_id=r["id"])
    return r


@app.get("/api/cnc/imports")
def cnc_imports(conn=Depends(db.get_conn)):
    return {"items": cnc.list_imports(conn)}


@app.get("/api/cnc/imports/{iid}")
def cnc_import_detail(iid: int, conn=Depends(db.get_conn)):
    return cnc.get_import(conn, iid, issue_limit=2000)


@app.get("/api/cnc/records")
def cnc_records(import_id: Optional[int] = None, vin: Optional[str] = None, status: Optional[str] = None,
                limit: int = Query(500, ge=1, le=5000), offset: int = Query(0, ge=0), conn=Depends(db.get_conn)):
    return cnc.list_records(conn, import_id, vin, status, limit, offset)


# ---------------------------------------------------------------- comparison
@app.get("/api/compare")
def comparison(tolerance: Optional[float] = Query(None, ge=0, le=3600), import_id: Optional[int] = None,
               date_from: Optional[str] = None, date_to: Optional[str] = None, vin: Optional[str] = None,
               tz: int = Query(0, ge=-840, le=840), conn=Depends(db.get_conn)):
    return compare.run_comparison(conn, tolerance, import_id, date_from, date_to, tz, vin=vin)


@app.post("/api/compare/review", status_code=201)
def review(body: ReviewIn, conn=Depends(db.get_conn), who=Depends(actor)):
    with db.tx(conn):
        if not db.one(conn, "SELECT 1 x FROM swaps WHERE txn_id=?", (body.manual_txn_id,)):
            raise ApiError(404, "SWAP_NOT_FOUND", "Manual transaction not found")
        if not db.one(conn, "SELECT 1 x FROM cnc_records WHERE id=?", (body.cnc_record_id,)):
            raise ApiError(404, "CNC_NOT_FOUND", "CNC record not found")
        conn.execute("INSERT INTO comparison_reviews(manual_txn_id,cnc_record_id,decision,note,reviewer,created_at) "
                     "VALUES (?,?,?,?,?,?) ON CONFLICT(manual_txn_id,cnc_record_id) DO UPDATE SET "
                     "decision=excluded.decision, note=excluded.note, reviewer=excluded.reviewer, "
                     "created_at=excluded.created_at",
                     (body.manual_txn_id, body.cnc_record_id, body.decision, body.note, who, clock.now_iso()))
        db.audit(conn, who, "COMPARISON_REVIEW", "comparison", f"{body.manual_txn_id}:{body.cnc_record_id}",
                 body.model_dump())
    hub.notify("comparison_changed")
    return {"ok": True}


@app.get("/api/compare/export.csv")
def compare_export(tolerance: Optional[float] = None, import_id: Optional[int] = None,
                   conn=Depends(db.get_conn)):
    import csv, io
    res = compare.run_comparison(conn, tolerance, import_id)
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["classification", "match_method", "vin", "manual_txn_id", "cnc_txn_id", "manual_status", "cnc_status",
                "manual_start", "cnc_start", "manual_duration_sec", "cnc_duration_sec", "differences", "note"])
    for r in res["rows"]:
        m, c = r["manual"] or {}, r["cnc"] or {}
        w.writerow([r["classification"], r["match_method"] or "", r["vin"], m.get("txn_id", ""), c.get("txn_id", ""),
                    m.get("status", ""), c.get("status", ""), m.get("start", ""), c.get("start", ""),
                    m.get("duration", ""), c.get("duration", ""),
                    " | ".join(d["message"] for d in r["differences"]), r["review_reason"] or ""])
    return Response(buf.getvalue(), media_type="text/csv",
                    headers={"Content-Disposition": 'attachment; filename="manual_vs_cnc.csv"'})


# ---------------------------------------------------------------- settings / audit
@app.get("/api/settings")
def get_settings(conn=Depends(db.get_conn)):
    out = {"settings": db.get_settings(conn), "cooldown_seconds": config.COOLDOWN_SECONDS,
           "max_upload_mb": config.MAX_UPLOAD_BYTES // 1048576}
    if not config.production():
        out["db_path"] = config.db_path()  # internal server path: shown on local installs only
    return out


@app.put("/api/settings")
def put_settings(body: SettingsIn, conn=Depends(db.get_conn), who=Depends(actor)):
    import json
    changes = body.model_dump(exclude_none=True)
    with db.tx(conn):
        before = db.get_settings(conn)
        for k, v in changes.items():
            conn.execute("INSERT INTO settings(key,value,updated_at) VALUES (?,?,?) ON CONFLICT(key) DO UPDATE SET "
                         "value=excluded.value, updated_at=excluded.updated_at", (k, json.dumps(v), clock.now_iso()))
        db.audit(conn, who, "SETTINGS_UPDATED", "settings", None,
                 {k: {"from": before.get(k), "to": v} for k, v in changes.items()})
    return get_settings(conn)


@app.get("/api/audit")
def audit_log(limit: int = Query(100, ge=1, le=1000), entity_type: Optional[str] = None,
              conn=Depends(db.get_conn)):
    where, p = ("WHERE entity_type=?", [entity_type]) if entity_type else ("", [])
    return {"items": db.rows(conn, f"SELECT * FROM audit_log {where} ORDER BY id DESC LIMIT ?", (*p, limit))}


# ---------------------------------------------------------------- websocket
@app.websocket("/ws")
async def ws(socket: WebSocket):
    # same-site only (blocks cross-site WebSocket hijacking) and, with sign-in on, a valid session
    if not _same_origin(socket.headers.get("origin"),
                        socket.headers.get("x-forwarded-host") or socket.headers.get("host")):
        await socket.close(code=4403)
        return
    if config.auth_enabled():
        token = socket.cookies.get(auth.COOKIE)

        def _resolve():
            conn = db.connect()
            try:
                u = auth.resolve(conn, token)
                return u if u and not u["must_change_password"] else None
            finally:
                conn.close()
        if not await run_in_threadpool(_resolve):
            await socket.close(code=4401)
            return
    await socket.accept()
    hub.clients.add(socket)
    try:
        await socket.send_json({"type": "hello", "server_now": clock.now_iso()})
        while True:
            await socket.receive_text()  # keep-alive pings from the client
    except WebSocketDisconnect:
        pass
    finally:
        hub.clients.discard(socket)


# ---------------------------------------------------------------- static frontend (production build)
DIST = config.BASE_DIR.parent / "frontend" / "dist"
if DIST.exists():
    app.mount("/assets", StaticFiles(directory=DIST / "assets"), name="assets")

    @app.get("/{path:path}")
    def spa(path: str):
        if path.startswith("api/"):
            raise ApiError(404, "NOT_FOUND", "Unknown API route")
        f = (DIST / path).resolve()
        if path and f.is_file() and DIST.resolve() in f.parents:
            # the service worker and manifest must always be re-checked so updates reach installed apps
            nc = f.name in ("sw.js", "manifest.webmanifest", "index.html")
            return FileResponse(f, headers={"Cache-Control": "no-cache"} if nc else None)
        return FileResponse(DIST / "index.html", headers={"Cache-Control": "no-cache"})
