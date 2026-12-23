"""Sign-in, sessions and roles.

* Passwords: scrypt (Python standard library), per-user random salt. Never stored or logged in clear text.
* Sessions: random 256-bit token in an HttpOnly, SameSite=Strict cookie (Secure over HTTPS); the database keeps
  only its SHA-256 hash, so a copied database file cannot be used to sign in.
* Roles: VIEWER (read only) < ENGINEER (swaps, vehicles, sessions, CNC import, reviews) < ADMIN (also users,
  settings and the audit log). Enforced on the server for every /api request and the WebSocket.
* Login attempts are rate-limited per client address and per user name.
* The first start with no users creates an "admin" account (password from SIXDS_ADMIN_PASSWORD, or a random one
  written once to <data dir>/initial-admin-password.txt) that must change its password at first sign-in.
"""
import base64
import hashlib
import hmac
import logging
import os
import re
import secrets
import threading
import time
from datetime import timedelta
from typing import Optional

from . import clock, config, db
from .errors import ApiError

log = logging.getLogger("sixds.auth")

COOKIE = "sixds_session"
ROLES = ("VIEWER", "ENGINEER", "ADMIN")
LEVEL = {r: i for i, r in enumerate(ROLES)}
ROLE_LABEL = {"VIEWER": "Viewer", "ENGINEER": "Engineer", "ADMIN": "Admin"}
USERNAME_RE = re.compile(r"^[A-Za-z0-9._@-]{3,40}$")
MIN_PASSWORD = 10


# ------------------------------------------------------------------ passwords
def hash_password(pw: str) -> str:
    salt = os.urandom(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2 ** 14, r=8, p=1, dklen=32)
    return "scrypt$16384$8$1$" + base64.b64encode(salt).decode() + "$" + base64.b64encode(h).decode()


def verify_password(pw: str, stored: str) -> bool:
    try:
        algo, n, r, p, salt, h = stored.split("$")
        if algo != "scrypt":
            return False
        got = hashlib.scrypt(pw.encode(), salt=base64.b64decode(salt), n=int(n), r=int(r), p=int(p),
                             dklen=len(base64.b64decode(h)))
        return hmac.compare_digest(got, base64.b64decode(h))
    except Exception:
        return False


_DUMMY = hash_password(secrets.token_hex(8))  # equal-time work for unknown user names


def check_password_policy(pw: str, username: str = "") -> None:
    if len(pw) < MIN_PASSWORD:
        raise ApiError(422, "WEAK_PASSWORD", f"Password must be at least {MIN_PASSWORD} characters")
    if username and username.lower() in pw.lower():
        raise ApiError(422, "WEAK_PASSWORD", "Password must not contain the user name")
    if len(set(pw)) < 5:
        raise ApiError(422, "WEAK_PASSWORD", "Password is too simple")


# ------------------------------------------------------------------ rate limiting
class LoginLimiter:
    """At most MAX failures per key in WINDOW seconds; then locked for WINDOW seconds."""
    MAX, WINDOW = 5, 15 * 60

    def __init__(self):
        self.fails: dict[str, list[float]] = {}
        self.lock = threading.Lock()

    def _recent(self, key: str, now: float) -> list[float]:
        xs = [t for t in self.fails.get(key, []) if now - t < self.WINDOW]
        self.fails[key] = xs
        return xs

    def check(self, *keys: str) -> None:
        now = time.monotonic()
        with self.lock:
            for k in keys:
                xs = self._recent(k, now)
                if len(xs) >= self.MAX:
                    wait = int(self.WINDOW - (now - xs[0])) + 1
                    raise ApiError(429, "TOO_MANY_ATTEMPTS",
                                   f"Too many failed sign-in attempts. Try again in {max(1, wait // 60)} min.",
                                   retry_after_sec=wait)

    def fail(self, *keys: str) -> None:
        now = time.monotonic()
        with self.lock:
            for k in keys:
                self._recent(k, now).append(now)

    def clear(self, *keys: str) -> None:
        with self.lock:
            for k in keys:
                self.fails.pop(k, None)


limiter = LoginLimiter()


# ------------------------------------------------------------------ sessions
def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def public_user(u: dict) -> dict:
    return {"id": u["id"], "username": u["username"], "display_name": u.get("display_name") or u["username"],
            "role": u["role"], "role_label": ROLE_LABEL[u["role"]], "active": bool(u["active"]),
            "must_change_password": bool(u["must_change_password"]), "last_login_at": u.get("last_login_at"),
            "created_at": u.get("created_at")}


def login(conn, username: str, password: str, client: str, user_agent: str) -> tuple[str, dict]:
    uname = (username or "").strip()
    # Lock per device (address) and per device+user name. A lock never follows the user name to other devices,
    # so nobody on the internet can lock "admin" out by typing wrong passwords for it.
    ukey = f"user:{uname.lower()}@{client}"
    limiter.check(f"ip:{client}", ukey)
    u = db.one(conn, "SELECT * FROM users WHERE username=?", (uname,))
    ok = verify_password(password or "", u["password_hash"] if u else _DUMMY)
    if not u or not ok or not u["active"]:
        limiter.fail(f"ip:{client}", ukey)
        why = "no such user" if not u else "wrong password" if not ok else "user is disabled"
        log.warning("Failed sign-in for %r from %s: %s (%d characters typed)", uname[:40], client, why, len(password or ""))
        raise ApiError(401, "BAD_CREDENTIALS", "Wrong user name or password")
    limiter.clear(ukey)
    token = secrets.token_urlsafe(32)
    now = clock.now()
    with db.tx(conn):
        conn.execute("DELETE FROM auth_sessions WHERE expires_at < ?", (clock.iso(now),))
        conn.execute("INSERT INTO auth_sessions(token_hash,user_id,created_at,expires_at,last_seen_at,user_agent) "
                     "VALUES (?,?,?,?,?,?)",
                     (_token_hash(token), u["id"], clock.iso(now),
                      clock.iso(now + timedelta(hours=config.session_hours())), clock.iso(now), (user_agent or "")[:200]))
        conn.execute("UPDATE users SET last_login_at=? WHERE id=?", (clock.iso(now), u["id"]))
        db.audit(conn, u["username"], "SIGNED_IN", "user", u["id"], {"from": client})
    u["last_login_at"] = clock.iso(now)
    return token, public_user(u)


def logout(conn, token: Optional[str]) -> None:
    if token:
        conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (_token_hash(token),))


def resolve(conn, token: Optional[str]) -> Optional[dict]:
    """The signed-in user for a session token, or None (missing, unknown, expired or deactivated)."""
    if not token or len(token) > 100:
        return None
    row = db.one(conn, "SELECT s.expires_at, s.last_seen_at, u.* FROM auth_sessions s JOIN users u ON u.id=s.user_id "
                       "WHERE s.token_hash=?", (_token_hash(token),))
    if not row or not row["active"]:
        return None
    now = clock.now()
    if clock.parse(row["expires_at"]) <= now:
        conn.execute("DELETE FROM auth_sessions WHERE token_hash=?", (_token_hash(token),))
        return None
    if (now - clock.parse(row["last_seen_at"])).total_seconds() > 300:
        conn.execute("UPDATE auth_sessions SET last_seen_at=? WHERE token_hash=?", (clock.iso(now), _token_hash(token)))
    return row


def drop_sessions(conn, user_id: int, keep_token: Optional[str] = None) -> None:
    if keep_token:
        conn.execute("DELETE FROM auth_sessions WHERE user_id=? AND token_hash<>?", (user_id, _token_hash(keep_token)))
    else:
        conn.execute("DELETE FROM auth_sessions WHERE user_id=?", (user_id,))


# ------------------------------------------------------------------ role rules
ADMIN_PATHS = ("/api/users", "/api/audit", "/api/settings")
PUBLIC_PATHS = {"/api/health", "/api/time", "/api/auth/login", "/api/auth/logout", "/api/auth/me"}
# a signed-in user who must change the password may only use these until it is changed
PASSWORD_CHANGE_PATHS = {"/api/auth/me", "/api/auth/password", "/api/auth/logout", "/api/time", "/api/health"}


def required_role(method: str, path: str) -> str:
    if path.startswith("/api/auth/"):
        return "VIEWER"  # everyone signed in may manage their own sign-in (e.g. change their password)
    admin_path = any(path == p or path.startswith(p + "/") for p in ADMIN_PATHS)
    if method in ("GET", "HEAD", "OPTIONS"):
        # settings are readable by everyone signed in (the UI shows tolerances); users and audit are admin-only
        return "ADMIN" if admin_path and not path.startswith("/api/settings") else "VIEWER"
    return "ADMIN" if admin_path else "ENGINEER"


def allowed(user_role: str, needed: str) -> bool:
    return LEVEL.get(user_role, -1) >= LEVEL[needed]


# ------------------------------------------------------------------ users
def create_user(conn, actor: str, username: str, password: str, role: str, display_name: Optional[str] = None,
                must_change: bool = False) -> dict:
    username = (username or "").strip()
    if not USERNAME_RE.match(username):
        raise ApiError(422, "BAD_USERNAME", "User name: 3–40 letters, digits, . _ @ -")
    if role not in ROLES:
        raise ApiError(422, "BAD_ROLE", f"Role must be one of {', '.join(ROLES)}")
    check_password_policy(password, username)
    now = clock.now_iso()
    with db.tx(conn):
        if db.one(conn, "SELECT 1 x FROM users WHERE username=?", (username,)):
            raise ApiError(409, "USER_EXISTS", f"User {username} already exists")
        cur = conn.execute("INSERT INTO users(username,display_name,password_hash,role,active,must_change_password,"
                           "created_at,updated_at) VALUES (?,?,?,?,1,?,?,?)",
                           (username, (display_name or "").strip() or None, hash_password(password), role,
                            1 if must_change else 0, now, now))
        db.audit(conn, actor, "USER_CREATED", "user", cur.lastrowid, {"username": username, "role": role})
    return public_user(db.one(conn, "SELECT * FROM users WHERE id=?", (cur.lastrowid,)))


INITIAL_PW_FILE = "initial-admin-password.txt"


def remove_initial_password_file(conn) -> None:
    """The one-time admin password file is only needed until 'admin' has chosen their own password."""
    f = config.data_dir() / INITIAL_PW_FILE
    if not f.exists():
        return
    u = db.one(conn, "SELECT must_change_password FROM users WHERE username='admin'")
    if u is None or not u["must_change_password"]:
        try:
            f.unlink()
            log.warning("Removed %s: the admin has set their own password", f)
        except OSError:
            log.exception("Could not remove %s; delete it by hand", f)


FIRST_ADMIN = "unknown"   # shown by /api/health: existing | from_setting | random (no secrets)


def bootstrap_admin() -> None:
    global FIRST_ADMIN
    conn = db.connect()
    try:
        if db.one(conn, "SELECT COUNT(*) n FROM users")["n"]:
            FIRST_ADMIN = "existing"
            remove_initial_password_file(conn)
            if os.environ.get("SIXDS_ADMIN_PASSWORD"):
                log.warning("Users already exist, so SIXDS_ADMIN_PASSWORD is NOT used: sign in with the password chosen "
                            "earlier (or reset it with: python -m app.manage reset-password admin)")
            return
        raw = os.environ.get("SIXDS_ADMIN_PASSWORD") or ""
        pw = raw.strip()
        if pw != raw:
            log.warning("SIXDS_ADMIN_PASSWORD had spaces or line breaks at the start/end; they were removed")
        if len(pw) >= 2 and pw[0] == pw[-1] and pw[0] in "\"'":
            log.warning("SIXDS_ADMIN_PASSWORD starts and ends with quote marks: the quotes ARE part of the password")
        if not pw:
            log.warning("SIXDS_ADMIN_PASSWORD is NOT set for this server (an Environment Group must be linked to the "
                        "service), so a random one-time admin password is generated")
            near = sorted(k for k in os.environ if re.search(r"PASS|ADMIN|SIXDS", k, re.I))
            log.warning("Related setting NAMES this server received (values not shown): %s", ", ".join(map(repr, near)) or "none")
        generated = not pw
        FIRST_ADMIN = "random" if generated else "from_setting"
        if generated:
            pw = secrets.token_urlsafe(12)
        try:
            create_user(conn, "system", "admin", pw, "ADMIN", "Administrator", must_change=True)
        except ApiError as e:
            raise RuntimeError(f"SIXDS_ADMIN_PASSWORD was not accepted: {e.message}. Use at least {MIN_PASSWORD} "
                               "characters, not containing the word 'admin', then restart.") from None
        if generated:
            f = config.data_dir() / "initial-admin-password.txt"
            f.write_text("6DS Control Center — first sign-in\n\nUser name: admin\nPassword:  " + pw +
                         "\n\nYou will be asked to choose a new password. Delete this file afterwards.\n", encoding="utf-8")
            try:
                os.chmod(f, 0o600)
            except OSError:
                pass
            log.warning("Created the first user 'admin'. Its one-time password is in %s", f)
        else:
            log.warning("Created the first user 'admin' from SIXDS_ADMIN_PASSWORD (%d characters; must be changed at "
                        "first sign-in)", len(pw))
    finally:
        conn.close()
