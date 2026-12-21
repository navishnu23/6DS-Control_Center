"""Sign-in, roles, sessions, WebSocket protection, security headers and backups."""
import pytest
from fastapi.testclient import TestClient
from starlette.websockets import WebSocketDisconnect

from conftest import VIN1

ADMIN_PW = "First-Start-2026!"


@pytest.fixture()
def secure(env, monkeypatch):
    monkeypatch.setenv("SIXDS_AUTH", "1")
    monkeypatch.setenv("SIXDS_ADMIN_PASSWORD", ADMIN_PW)
    from app import auth
    auth.limiter.fails.clear()
    from app.main import app
    with TestClient(app, base_url="http://testserver") as c:
        yield c
    auth.limiter.fails.clear()


def login(c, user, pw, expect=200):
    r = c.post("/api/auth/login", json={"username": user, "password": pw})
    assert r.status_code == expect, r.text
    return r


def admin(c):
    """Sign in as the bootstrap admin and complete the forced password change."""
    login(c, "admin", ADMIN_PW)
    r = c.post("/api/auth/password", json={"current_password": ADMIN_PW, "new_password": "Chosen-Later-2026!"})
    assert r.status_code == 200, r.text
    return c


def make_user(c, name, role, pw="Strong-Pass-2026!"):
    r = c.post("/api/users", json={"username": name, "role": role, "password": pw})
    assert r.status_code == 201, r.text
    return r.json()


def first_login(name, pw="Strong-Pass-2026!", new="Changed-Pass-2026!"):
    from app.main import app
    c = TestClient(app, base_url="http://testserver")
    login(c, name, pw)
    r = c.post("/api/auth/password", json={"current_password": pw, "new_password": new})
    assert r.status_code == 200, r.text
    return c


def test_everything_needs_sign_in_except_health(secure):
    assert secure.get("/api/health").status_code == 200
    for path in ("/api/vehicles", "/api/swaps", "/api/monitor", "/api/dashboard/overview", "/api/station-map",
                 "/api/cnc/imports", "/api/compare", "/api/settings", "/api/users", "/api/audit"):
        r = secure.get(path)
        assert r.status_code == 401, path
        assert r.headers["cache-control"] == "no-store"
    assert secure.get("/api/auth/me").status_code == 401


def test_cookie_flags_and_password_hashing(secure):
    r = login(secure, "admin", ADMIN_PW)
    sc = r.headers["set-cookie"].lower()
    assert "httponly" in sc and "samesite=strict" in sc
    from app import db
    conn = db.connect()
    row = conn.execute("SELECT password_hash FROM users WHERE username='admin'").fetchone()
    tok = conn.execute("SELECT token_hash FROM auth_sessions").fetchone()
    conn.close()
    assert row[0].startswith("scrypt$") and ADMIN_PW not in row[0]
    assert secure.cookies.get("sixds_session") not in tok[0]  # only the hash is stored


def test_first_admin_must_change_password(secure):
    login(secure, "admin", ADMIN_PW)
    me = secure.get("/api/auth/me").json()["user"]
    assert me["role"] == "ADMIN" and me["must_change_password"] is True
    assert secure.get("/api/vehicles").json()["detail"]["code"] == "PASSWORD_CHANGE_REQUIRED"
    r = secure.post("/api/auth/password", json={"current_password": ADMIN_PW, "new_password": "short"})
    assert r.status_code == 422
    r = secure.post("/api/auth/password", json={"current_password": ADMIN_PW, "new_password": "Chosen-Later-2026!"})
    assert r.status_code == 200 and r.json()["user"]["must_change_password"] is False
    assert secure.get("/api/vehicles").status_code == 200


def test_wrong_password_and_rate_limit(secure):
    login(secure, "admin", "nope-nope-nope", expect=401)
    for _ in range(4):
        login(secure, "admin", "nope-nope-nope", expect=401)
    r = login(secure, "admin", ADMIN_PW, expect=429)  # locked even with the right password
    assert r.json()["detail"]["code"] == "TOO_MANY_ATTEMPTS"
    login(secure, "ghost", "whatever-whatever", expect=429)  # same client address is locked too


def test_roles(secure):
    admin(secure)
    make_user(secure, "eng1", "ENGINEER")
    make_user(secure, "view1", "VIEWER")
    eng, view = first_login("eng1"), first_login("view1")
    # viewer: read only
    assert view.get("/api/vehicles").status_code == 200
    assert view.get("/api/swaps").status_code == 200
    r = view.post("/api/vehicles", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2})
    assert r.status_code == 403 and "Viewer" in r.json()["detail"]["message"]
    assert view.get("/api/users").status_code == 403
    assert view.get("/api/audit").status_code == 403
    assert view.get("/api/settings").status_code == 200
    # engineer: operations, but not users/settings
    r = eng.post("/api/vehicles", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2})
    assert r.status_code == 201, r.text
    s = eng.post("/api/sessions", json={"testing_date": "2026-12-19", "engineer": "E", "scope": "auth test"}).json()
    sw = eng.post("/api/swaps/start", json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2,
                                            "session_id": s["id"], "station": "ST 01"})
    assert sw.status_code == 201, sw.text
    assert eng.put("/api/settings", json={"long_swap_sec": 700}).status_code == 403
    assert eng.get("/api/users").status_code == 403
    assert eng.post("/api/users", json={"username": "x1x", "role": "ADMIN", "password": "Strong-Pass-2026!"}).status_code == 403
    # audit records the signed-in user, not a client-supplied name
    from app import db
    conn = db.connect()
    a = conn.execute("SELECT actor FROM audit_log WHERE action='SWAP_STARTED'").fetchone()[0]
    conn.close()
    assert a == "eng1"
    assert secure.put("/api/settings", json={"long_swap_sec": 700}).status_code == 200


def test_disable_user_and_reset_password_end_sessions(secure):
    admin(secure)
    u = make_user(secure, "eng2", "ENGINEER")
    eng = first_login("eng2")
    assert eng.get("/api/vehicles").status_code == 200
    assert secure.patch(f"/api/users/{u['id']}", json={"active": False}).status_code == 200
    assert eng.get("/api/vehicles").status_code == 401  # signed out immediately
    login(eng, "eng2", "Changed-Pass-2026!", expect=401)
    secure.patch(f"/api/users/{u['id']}", json={"active": True, "password": "Reset-Pass-2026!"})
    login(eng, "eng2", "Reset-Pass-2026!")
    assert eng.get("/api/vehicles").json()["detail"]["code"] == "PASSWORD_CHANGE_REQUIRED"


def test_last_admin_cannot_be_removed(secure):
    admin(secure)
    me = secure.get("/api/auth/me").json()["user"]
    r = secure.patch(f"/api/users/{me['id']}", json={"role": "VIEWER"})
    assert r.status_code == 409 and r.json()["detail"]["code"] == "LAST_ADMIN"


def test_logout(secure):
    admin(secure)
    assert secure.post("/api/auth/logout").status_code == 200
    assert secure.get("/api/vehicles").status_code == 401


def test_cross_site_write_refused(secure):
    admin(secure)
    r = secure.post("/api/vehicles", headers={"Origin": "https://evil.example"},
                    json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2})
    assert r.status_code == 403 and r.json()["detail"]["code"] == "BAD_ORIGIN"
    r = secure.post("/api/vehicles", headers={"Origin": "http://testserver"},
                    json={"vin": VIN1, "vehicle_type": "FLEET", "swap_mode": "ONLINE", "bp_config": 2})
    assert r.status_code == 201


def test_websocket_requires_session(secure):
    with pytest.raises(WebSocketDisconnect):
        with secure.websocket_connect("/ws") as w:
            w.receive_json()
    admin(secure)
    with secure.websocket_connect("/ws") as w:
        assert w.receive_json()["type"] == "hello"
    with pytest.raises(WebSocketDisconnect):
        with secure.websocket_connect("/ws", headers={"Origin": "https://evil.example"}) as w:
            w.receive_json()


def test_security_headers(secure):
    h = secure.get("/api/health").headers
    assert h["x-content-type-options"] == "nosniff"
    assert h["x-frame-options"] == "DENY"
    assert "frame-ancestors 'none'" in h["content-security-policy"]


def test_backup_is_consistent_copy(client, ops, tmp_path):
    ops.swap(VIN1, station="ST 01")
    from app import backup
    import sqlite3
    out = backup.backup_now(tmp_path / "bk")
    c = sqlite3.connect(out)
    assert c.execute("PRAGMA integrity_check").fetchone()[0] == "ok"
    assert c.execute("SELECT COUNT(*) FROM swaps").fetchone()[0] == 1
    c.close()
