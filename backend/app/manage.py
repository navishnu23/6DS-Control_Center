"""Server-side admin commands (run on the server, from the backend folder):

  python -m app.manage create-user <username> <ADMIN|ENGINEER|VIEWER> [--name "Display Name"]
  python -m app.manage reset-password <username>      (asks for the new password; user must change it at sign-in)
  python -m app.manage list-users
  python -m app.manage backup [<folder>]              (consistent copy + integrity check; does not upgrade the DB)
  python -m app.manage verify-backup <file.db>        (read-only: integrity, schema version, record counts)
"""
import argparse
import getpass
import sys

from . import auth, backup, clock, db


KEY_TABLES = ("vehicles", "swaps", "swap_events", "test_sessions", "cnc_imports", "cnc_records", "comparison_reviews",
              "users", "audit_log")


def _report(r: dict) -> str:
    keys = [t for t in KEY_TABLES if t in r["counts"]] or list(r["counts"])
    rows = ", ".join(f"{t}={r['counts'][t]}" for t in keys)
    return f"integrity={r['integrity']}  schema_version={r['schema_version']}  {rows}"


def main(argv=None) -> int:
    p = argparse.ArgumentParser(prog="python -m app.manage")
    sub = p.add_subparsers(dest="cmd", required=True)
    c = sub.add_parser("create-user"); c.add_argument("username"); c.add_argument("role", type=str.upper, choices=auth.ROLES)
    c.add_argument("--name", default=None)
    r = sub.add_parser("reset-password"); r.add_argument("username")
    sub.add_parser("list-users")
    b = sub.add_parser("backup"); b.add_argument("folder", nargs="?")
    v = sub.add_parser("verify-backup"); v.add_argument("file")
    a = p.parse_args(argv)

    # backup / verify-backup work on the database exactly as it is: no upgrade first, so a copy taken
    # before installing a new version really is the pre-upgrade state.
    if a.cmd in ("backup", "verify-backup"):
        try:
            if a.cmd == "backup":
                out = backup.backup_now(a.folder)
                print(out); print(_report(backup.verify(out)))
            else:
                r = backup.verify(a.file)
                print(_report(r))
                return 0 if r["integrity"] == "ok" else 1
        except Exception as e:
            print(f"Error: {e}"); return 1
        return 0

    db.init_db()
    conn = db.connect()
    try:
        if a.cmd == "create-user":
            pw = getpass.getpass("Password: ")
            if pw != getpass.getpass("Repeat password: "):
                print("Passwords differ."); return 1
            u = auth.create_user(conn, "cli", a.username, pw, a.role, a.name)
            print(f"Created {u['username']} ({u['role_label']}).")
        elif a.cmd == "reset-password":
            u = db.one(conn, "SELECT * FROM users WHERE username=?", (a.username,))
            if not u:
                print("No such user."); return 1
            pw = getpass.getpass("New password: ")
            auth.check_password_policy(pw, u["username"])
            with db.tx(conn):
                conn.execute("UPDATE users SET password_hash=?, must_change_password=1, active=1, updated_at=? WHERE id=?",
                             (auth.hash_password(pw), clock.now_iso(), u["id"]))
                auth.drop_sessions(conn, u["id"])
                db.audit(conn, "cli", "USER_PASSWORD_RESET", "user", u["id"], {"username": u["username"]})
            auth.limiter.clear(f"user:{u['username'].lower()}")
            print("Password reset; the user must change it at the next sign-in.")
        elif a.cmd == "list-users":
            for u in db.rows(conn, "SELECT username, role, active, last_login_at FROM users ORDER BY username"):
                print(f"{u['username']:<24} {u['role']:<9} {'active' if u['active'] else 'disabled':<9} {u['last_login_at'] or '-'}")
    except Exception as e:  # ApiError and friends: print the message, not a traceback
        print(f"Error: {getattr(e, 'message', e)}"); return 1
    finally:
        conn.close()
    return 0


if __name__ == "__main__":
    sys.exit(main())
