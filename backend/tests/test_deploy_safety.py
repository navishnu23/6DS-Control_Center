"""Deployment safety: backups, restore into a separate copy, upgrade of an existing database, first-admin secret
handling and production start-up guards. Everything runs on throw-away databases."""
import shutil
import sqlite3

import pytest
from fastapi.testclient import TestClient

from conftest import VIN1, VIN2, Ops


def _schema(path):
    c = sqlite3.connect(path)
    try:
        return c.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0]
    finally:
        c.close()


def _seed(client):
    o = Ops(client)
    o.swap(VIN1, bp=1)
    o.swap(VIN2, bp=3, result="FAILED", failure={"category": "HARDWARE", "reason": "Latch jam"})
    return o


def test_backup_verify_and_restore_into_separate_copy(client, env, monkeypatch):
    from app import backup
    _seed(client)
    before = {v["vin"] for v in client.get("/api/vehicles").json()["items"]}
    swaps_before = client.get("/api/swaps").json()["total"]

    out = backup.backup_now(env / "bk")
    rep = backup.verify(out)
    assert rep["integrity"] == "ok" and rep["counts"]["vehicles"] == 2 and rep["counts"]["swaps"] == swaps_before

    # restore = copy the backup file to a NEW location and start the app on it; the original is not touched
    restored = env / "restored" / "sixds.db"
    restored.parent.mkdir()
    shutil.copy(out, restored)
    monkeypatch.setenv("SIXDS_DB", str(restored))
    from app.main import app
    with TestClient(app) as c2:
        assert {v["vin"] for v in c2.get("/api/vehicles").json()["items"]} == before
        assert c2.get("/api/swaps").json()["total"] == swaps_before


def test_backup_never_creates_an_empty_database(env, monkeypatch):
    from app import backup
    missing = env / "nope" / "sixds.db"
    monkeypatch.setenv("SIXDS_DB", str(missing))
    with pytest.raises(FileNotFoundError):
        backup.backup_now(env / "bk")
    assert not missing.exists()


def _v2_database(env, monkeypatch):
    """A database at schema version 2 (before sign-in existed), with real records in it."""
    from app import db
    monkeypatch.setattr(db, "MIGRATIONS", db.MIGRATIONS[:2])
    from app.main import app
    with TestClient(app) as c:
        _seed(c)
        swaps = c.get("/api/swaps").json()["total"]
    monkeypatch.undo()                       # restores MIGRATIONS (and env); set env again
    monkeypatch.setenv("SIXDS_DB", str(env / "t.db"))
    monkeypatch.setenv("SIXDS_DATA_DIR", str(env))
    monkeypatch.setenv("SIXDS_AUTH", "0")
    assert _schema(env / "t.db") == 2
    return swaps


def test_upgrade_of_existing_database_takes_a_copy_first_and_keeps_records(env, monkeypatch):
    swaps = _v2_database(env, monkeypatch)
    from app import backup, db
    db.init_db()
    assert _schema(env / "t.db") == db.MIGRATIONS[-1][0]
    copies = list((env / "backups" / "pre-upgrade").glob("sixds-*.db"))
    assert len(copies) == 1
    rep = backup.verify(copies[0])
    assert rep["schema_version"] == 2 and rep["counts"]["swaps"] == swaps and "users" not in rep["counts"]
    now = backup.verify(env / "t.db")
    assert now["counts"]["swaps"] == swaps and now["counts"]["vehicles"] == 2


def test_manage_backup_does_not_upgrade_the_database(env, monkeypatch, capsys):
    _v2_database(env, monkeypatch)
    from app import manage
    assert manage.main(["backup", str(env / "bk")]) == 0
    assert _schema(env / "t.db") == 2, "backup must copy the database as it is"
    out = capsys.readouterr().out
    assert "integrity=ok" in out and "schema_version=2" in out
    f = next((env / "bk").glob("sixds-*.db"))
    assert manage.main(["verify-backup", str(f)]) == 0


def test_generated_admin_password_file_is_removed_after_first_change(env, monkeypatch):
    monkeypatch.setenv("SIXDS_AUTH", "1")
    monkeypatch.delenv("SIXDS_ADMIN_PASSWORD", raising=False)
    from app import auth
    auth.limiter.fails.clear()
    from app.main import app
    f = env / "initial-admin-password.txt"
    with TestClient(app, base_url="http://testserver") as c:
        assert f.exists()
        pw = [ln for ln in f.read_text(encoding="utf-8").splitlines() if ln.startswith("Password:")][0].split(":", 1)[1].strip()
        assert c.post("/api/auth/login", json={"username": "admin", "password": pw}).status_code == 200
        assert f.exists(), "kept until the admin has chosen a password"
        r = c.post("/api/auth/password", json={"current_password": pw, "new_password": "Own-Choice-2026!x"})
        assert r.status_code == 200, r.text
        assert not f.exists()
    # a stale file left from an earlier run is removed at start-up too
    f.write_text("old", encoding="utf-8")
    with TestClient(app, base_url="http://testserver"):
        assert not f.exists()
    auth.limiter.fails.clear()


@pytest.mark.parametrize("extra", [{"SIXDS_AUTH": "0"}, {"SIXDS_AUTH": "1", "SIXDS_ALLOWED_ORIGINS": "*"}])
def test_production_refuses_unsafe_settings(env, monkeypatch, extra):
    monkeypatch.setenv("SIXDS_ENV", "production")
    for k, v in extra.items():
        monkeypatch.setenv(k, v)
    from app.main import app
    with pytest.raises(RuntimeError):
        with TestClient(app):
            pass
