"""SQLite persistence layer.

Design notes (PostgreSQL-migration friendly):
  * plain parameterised SQL, no ORM-specific features
  * timestamps stored as fixed-width ISO-8601 UTC text (sortable, portable)
  * schema is versioned via `schema_migrations`; add new tuples to MIGRATIONS only
  * integrity rules live both in the service layer and as DB constraints/triggers
    (triggers translate to plpgsql on PostgreSQL)
"""
import json
import sqlite3
from contextlib import contextmanager

from . import clock, config

OPEN_STATES = ("IN_PROGRESS", "AWAITING_RESULT")
FINAL_STATES = ("SUCCESS", "FAILED")

MIGRATION_1 = """
CREATE TABLE vehicles(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  vin TEXT NOT NULL UNIQUE,
  label TEXT,
  vehicle_type TEXT NOT NULL CHECK(vehicle_type IN ('FLEET','RETAIL')),
  swap_mode TEXT NOT NULL CHECK(swap_mode IN ('ONLINE','OFFLINE')),
  bp_config INTEGER NOT NULL CHECK(bp_config IN (1,2,3)),
  active INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE test_sessions(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  session_code TEXT NOT NULL UNIQUE,
  testing_date TEXT NOT NULL,
  engineer TEXT NOT NULL,
  scope TEXT NOT NULL,
  vehicle_list TEXT NOT NULL DEFAULT '[]',
  bp_configs TEXT NOT NULL DEFAULT '[]',
  swap_modes TEXT NOT NULL DEFAULT '[]',
  remarks TEXT,
  status TEXT NOT NULL DEFAULT 'OPEN' CHECK(status IN ('OPEN','CLOSED')),
  created_at TEXT NOT NULL,
  closed_at TEXT
);

CREATE TABLE swaps(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  txn_id TEXT NOT NULL UNIQUE,
  external_txn_id TEXT,
  vin TEXT NOT NULL,
  vehicle_type TEXT NOT NULL CHECK(vehicle_type IN ('FLEET','RETAIL')),
  swap_mode TEXT NOT NULL CHECK(swap_mode IN ('ONLINE','OFFLINE')),
  bp_config INTEGER NOT NULL CHECK(bp_config IN (1,2,3)),
  station TEXT,
  session_id INTEGER NOT NULL REFERENCES test_sessions(id),
  start_ts TEXT NOT NULL,
  end_ts TEXT,
  duration_sec REAL,
  status TEXT NOT NULL CHECK(status IN ('IN_PROGRESS','AWAITING_RESULT','SUCCESS','FAILED','VOIDED')),
  failure_category TEXT CHECK(failure_category IS NULL OR failure_category IN
     ('PURPOSEFUL','UNEXPECTED_TECHNICAL','HARDWARE','COMMUNICATION','OPERATIONAL','OTHER')),
  failure_reason TEXT,
  error_code TEXT,
  failure_description TEXT,
  remarks TEXT,
  void_reason TEXT,
  started_by TEXT,
  ended_by TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  CHECK(status <> 'FAILED' OR (failure_category IS NOT NULL
        AND failure_reason IS NOT NULL AND length(trim(failure_reason)) > 0)),
  CHECK(status NOT IN ('AWAITING_RESULT','SUCCESS','FAILED') OR (end_ts IS NOT NULL AND duration_sec IS NOT NULL)),
  CHECK(status <> 'VOIDED' OR (void_reason IS NOT NULL AND length(trim(void_reason)) > 0))
);
CREATE INDEX idx_swaps_vin ON swaps(vin, start_ts);
CREATE INDEX idx_swaps_start ON swaps(start_ts);
CREATE INDEX idx_swaps_session ON swaps(session_id);
CREATE INDEX idx_swaps_status ON swaps(status);
-- DB-level guarantee: at most ONE open (running / awaiting-result) swap per VIN.
CREATE UNIQUE INDEX uq_swaps_one_open_per_vin ON swaps(vin)
  WHERE status IN ('IN_PROGRESS','AWAITING_RESULT');

-- Original manual records are protected from deletion and from edits to core fields.
CREATE TRIGGER swaps_no_delete BEFORE DELETE ON swaps
BEGIN SELECT RAISE(ABORT,'swap records cannot be deleted'); END;
CREATE TRIGGER swaps_core_immutable BEFORE UPDATE ON swaps
WHEN NEW.txn_id IS NOT OLD.txn_id OR NEW.vin IS NOT OLD.vin OR NEW.start_ts IS NOT OLD.start_ts
  OR NEW.vehicle_type IS NOT OLD.vehicle_type OR NEW.swap_mode IS NOT OLD.swap_mode
  OR NEW.bp_config IS NOT OLD.bp_config OR NEW.session_id IS NOT OLD.session_id
  OR NEW.created_at IS NOT OLD.created_at
BEGIN SELECT RAISE(ABORT,'core swap fields are immutable'); END;
CREATE TRIGGER swaps_final_readonly BEFORE UPDATE ON swaps
WHEN OLD.status IN ('SUCCESS','FAILED','VOIDED')
BEGIN SELECT RAISE(ABORT,'finalized swap records are read-only'); END;
CREATE TRIGGER swaps_end_ts_once BEFORE UPDATE ON swaps
WHEN OLD.end_ts IS NOT NULL AND NEW.end_ts IS NOT OLD.end_ts
BEGIN SELECT RAISE(ABORT,'swap end timestamp is authoritative and immutable'); END;

CREATE TABLE cnc_imports(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  filename TEXT NOT NULL,
  file_sha256 TEXT NOT NULL,
  imported_at TEXT NOT NULL,
  imported_by TEXT,
  status TEXT NOT NULL CHECK(status IN ('COMPLETED','COMPLETED_WITH_ISSUES','FAILED')),
  total_rows INTEGER NOT NULL DEFAULT 0,
  imported_rows INTEGER NOT NULL DEFAULT 0,
  duplicate_rows INTEGER NOT NULL DEFAULT 0,
  rejected_rows INTEGER NOT NULL DEFAULT 0,
  warning_rows INTEGER NOT NULL DEFAULT 0,
  mapping TEXT NOT NULL DEFAULT '{}',
  tz_offset_min INTEGER NOT NULL DEFAULT 0,
  duration_unit TEXT NOT NULL DEFAULT 'seconds',
  message TEXT
);

CREATE TABLE cnc_records(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES cnc_imports(id),
  row_no INTEGER NOT NULL,
  cnc_txn_id TEXT,
  dedupe_key TEXT NOT NULL UNIQUE,
  vin TEXT NOT NULL,
  vehicle_type TEXT,
  bp_count INTEGER,
  start_ts TEXT NOT NULL,
  end_ts TEXT,
  duration_sec REAL,
  status TEXT NOT NULL CHECK(status IN ('SUCCESS','FAILED','UNKNOWN')),
  status_raw TEXT,
  reason TEXT,
  error_code TEXT,
  station TEXT,
  raw TEXT
);
CREATE INDEX idx_cnc_vin ON cnc_records(vin, start_ts);
CREATE INDEX idx_cnc_import ON cnc_records(import_id);
CREATE TRIGGER cnc_records_no_update BEFORE UPDATE ON cnc_records
BEGIN SELECT RAISE(ABORT,'CNC records are read-only'); END;
CREATE TRIGGER cnc_records_no_delete BEFORE DELETE ON cnc_records
BEGIN SELECT RAISE(ABORT,'CNC records cannot be deleted'); END;

CREATE TABLE cnc_issues(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  import_id INTEGER NOT NULL REFERENCES cnc_imports(id),
  row_no INTEGER,
  severity TEXT NOT NULL CHECK(severity IN ('ERROR','WARNING','DUPLICATE')),
  issue_type TEXT NOT NULL,
  message TEXT NOT NULL,
  raw TEXT
);
CREATE INDEX idx_cnc_issues_import ON cnc_issues(import_id);

CREATE TABLE cnc_uploads(
  id TEXT PRIMARY KEY,
  filename TEXT NOT NULL,
  path TEXT NOT NULL,
  sha256 TEXT NOT NULL,
  size INTEGER NOT NULL,
  created_at TEXT NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0
);

-- Reviewer decisions never alter manual/CNC originals; they only steer pairing.
CREATE TABLE comparison_reviews(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  manual_txn_id TEXT NOT NULL REFERENCES swaps(txn_id),
  cnc_record_id INTEGER NOT NULL REFERENCES cnc_records(id),
  decision TEXT NOT NULL CHECK(decision IN ('CONFIRMED_MATCH','REJECTED_MATCH')),
  note TEXT,
  reviewer TEXT,
  created_at TEXT NOT NULL,
  UNIQUE(manual_txn_id, cnc_record_id)
);

CREATE TABLE settings(
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE audit_log(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  actor TEXT,
  action TEXT NOT NULL,
  entity_type TEXT NOT NULL,
  entity_id TEXT,
  details TEXT
);
CREATE INDEX idx_audit_ts ON audit_log(ts);
CREATE TRIGGER audit_no_update BEFORE UPDATE ON audit_log
BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
CREATE TRIGGER audit_no_delete BEFORE DELETE ON audit_log
BEGIN SELECT RAISE(ABORT,'audit log is append-only'); END;
"""

MIGRATION_2 = """
-- Per-swap step timeline (key fob -> TOTP BLE -> BP in/out of station -> completed / failed).
-- Append-only: each step is stamped once with the server clock.
CREATE TABLE swap_events(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  txn_id TEXT NOT NULL REFERENCES swaps(txn_id),
  step_key TEXT NOT NULL,
  seq INTEGER NOT NULL,
  ts TEXT NOT NULL,
  recorded_by TEXT,
  UNIQUE(txn_id, step_key)
);
CREATE INDEX idx_swap_events_txn ON swap_events(txn_id, seq);
CREATE TRIGGER swap_events_no_update BEFORE UPDATE ON swap_events
BEGIN SELECT RAISE(ABORT,'swap step records are append-only'); END;
CREATE TRIGGER swap_events_no_delete BEFORE DELETE ON swap_events
BEGIN SELECT RAISE(ABORT,'swap step records are append-only'); END;
-- Swaps that pre-date this feature: their start is the key-fob step, their end the final step.
INSERT INTO swap_events(txn_id,step_key,seq,ts,recorded_by)
  SELECT txn_id,'KEY_FOB_INSERTED',0,start_ts,started_by FROM swaps WHERE status <> 'VOIDED';
INSERT INTO swap_events(txn_id,step_key,seq,ts,recorded_by)
  SELECT txn_id,'SWAP_COMPLETED',99,end_ts,ended_by FROM swaps WHERE status='SUCCESS' AND end_ts IS NOT NULL;
INSERT INTO swap_events(txn_id,step_key,seq,ts,recorded_by)
  SELECT txn_id,'SWAP_FAILED',99,end_ts,ended_by FROM swaps WHERE status='FAILED' AND end_ts IS NOT NULL;
"""

MIGRATION_3 = """
-- Sign-in: user accounts with a role, and server-side sessions (only a hash of each session token is stored).
CREATE TABLE users(
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  username TEXT NOT NULL UNIQUE COLLATE NOCASE,
  display_name TEXT,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK(role IN ('ADMIN','ENGINEER','VIEWER')),
  active INTEGER NOT NULL DEFAULT 1,
  must_change_password INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_login_at TEXT
);
CREATE TABLE auth_sessions(
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id),
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL,
  user_agent TEXT
);
CREATE INDEX idx_auth_sessions_user ON auth_sessions(user_id);
"""

# Append new (version, sql) tuples here; never edit an applied migration.
MIGRATIONS = [(1, MIGRATION_1), (2, MIGRATION_2), (3, MIGRATION_3)]


def connect() -> sqlite3.Connection:
    conn = sqlite3.connect(config.db_path(), timeout=30, isolation_level=None, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    conn.execute("PRAGMA foreign_keys=ON")
    conn.execute("PRAGMA busy_timeout=30000")
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    return conn


def init_db() -> None:
    conn = connect()
    try:
        conn.execute(
            "CREATE TABLE IF NOT EXISTS schema_migrations(version INTEGER PRIMARY KEY, applied_at TEXT NOT NULL)"
        )
        applied = {r[0] for r in conn.execute("SELECT version FROM schema_migrations")}
        pending = [v for v, _ in MIGRATIONS if v not in applied]
        if applied and pending:
            # Existing data is about to be upgraded: take a verified copy first. If it fails, do not upgrade.
            from . import backup
            dest = backup.backup_now(config.backup_dir() / "pre-upgrade")
            import logging
            logging.getLogger("sixds.db").warning(
                "Upgrading database schema %s -> %s; copy of the previous state: %s", max(applied), max(pending), dest)
        for version, sql in MIGRATIONS:
            if version in applied:
                continue
            conn.execute("BEGIN IMMEDIATE")
            try:
                for stmt in _split_sql(sql):
                    conn.execute(stmt)
                conn.execute(
                    "INSERT INTO schema_migrations(version, applied_at) VALUES (?,?)",
                    (version, clock.now_iso()),
                )
                conn.execute("COMMIT")
            except Exception:
                conn.execute("ROLLBACK")
                raise
    finally:
        conn.close()


def _split_sql(script: str):
    """Split on ';' at top level while keeping CREATE TRIGGER ... BEGIN ... END; blocks whole."""
    stmts, buf, in_trigger = [], [], False
    for line in script.splitlines():
        s = line.strip()
        if not s or s.startswith("--"):
            continue
        buf.append(line)
        if s.upper().startswith("CREATE TRIGGER"):
            in_trigger = True
        if in_trigger:
            if s.upper().endswith("END;"):
                stmts.append("\n".join(buf))
                buf, in_trigger = [], False
        elif s.endswith(";"):
            stmts.append("\n".join(buf))
            buf = []
    if buf:
        stmts.append("\n".join(buf))
    return stmts


@contextmanager
def tx(conn: sqlite3.Connection):
    """Write transaction. BEGIN IMMEDIATE serialises writers so check-then-insert is race-free."""
    conn.execute("BEGIN IMMEDIATE")
    try:
        yield conn
        conn.execute("COMMIT")
    except BaseException:
        conn.execute("ROLLBACK")
        raise


def audit(conn, actor, action, entity_type, entity_id=None, details=None):
    conn.execute(
        "INSERT INTO audit_log(ts, actor, action, entity_type, entity_id, details) VALUES (?,?,?,?,?,?)",
        (clock.now_iso(), actor or "unknown", action, entity_type, str(entity_id) if entity_id is not None else None,
         json.dumps(details, default=str) if details is not None else None),
    )


# ---- settings -------------------------------------------------------------
def get_settings(conn) -> dict:
    out = dict(config.DEFAULT_SETTINGS)
    for r in conn.execute("SELECT key, value FROM settings"):
        if r["key"] in out:
            out[r["key"]] = json.loads(r["value"])
    return out


def rows(conn, sql, params=()):
    return [dict(r) for r in conn.execute(sql, params).fetchall()]


def one(conn, sql, params=()):
    r = conn.execute(sql, params).fetchone()
    return dict(r) if r else None


def get_conn():
    """FastAPI dependency: one connection per request."""
    conn = connect()
    try:
        yield conn
    finally:
        conn.close()
