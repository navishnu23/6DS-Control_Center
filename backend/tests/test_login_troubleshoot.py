"""Sign-in edge cases behind "my correct password is refused"."""
import pytest
from fastapi.testclient import TestClient

from test_auth import ADMIN_PW, login, secure  # noqa: F401  (fixture)


def test_user_name_is_not_case_sensitive(secure):  # noqa: F811
    for name in ("admin", "Admin", "ADMIN", "  admin  "):
        login(secure, name, ADMIN_PW)


def test_health_tells_how_the_admin_was_made(secure):  # noqa: F811
    h = secure.get("/api/health").json()
    assert h["first_admin"] == "from_setting" and h["admin_password_changed"] is False
    assert ADMIN_PW not in str(h)
    login(secure, "admin", ADMIN_PW)
    secure.post("/api/auth/password", json={"current_password": ADMIN_PW, "new_password": "Chosen-Later-2026!"})
    assert secure.get("/api/health").json()["admin_password_changed"] is True


def test_password_is_exact(secure):  # noqa: F811
    # passwords are case-sensitive and spaces count: a trailing space from copy-paste is a different password
    login(secure, "admin", ADMIN_PW.lower(), expect=401)
    r = login(secure, "admin", ADMIN_PW + " ", expect=401)
    assert r.json()["detail"]["message"] == "Wrong user name or password"


def test_changed_password_replaces_the_startup_one(secure):  # noqa: F811
    login(secure, "admin", ADMIN_PW)
    assert secure.post("/api/auth/password", json={"current_password": ADMIN_PW, "new_password": "Chosen-Later-2026!"}).status_code == 200
    secure.post("/api/auth/logout")
    login(secure, "admin", ADMIN_PW, expect=401)       # the SIXDS_ADMIN_PASSWORD value no longer works
    login(secure, "admin", "Chosen-Later-2026!")


@pytest.mark.parametrize("weak", ["short1!", "admin-password-2026"])
def test_weak_startup_password_gives_a_clear_error(env, monkeypatch, weak):
    monkeypatch.setenv("SIXDS_AUTH", "1")
    monkeypatch.setenv("SIXDS_ADMIN_PASSWORD", weak)
    from app.main import app
    with pytest.raises(RuntimeError, match="SIXDS_ADMIN_PASSWORD was not accepted"):
        with TestClient(app):
            pass
