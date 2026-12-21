"""Database backups: a consistent online copy (SQLite backup API, safe while the app is running), checked with
PRAGMA integrity_check, then old copies beyond SIXDS_BACKUP_KEEP are removed. Never touches the live database."""
import asyncio
import logging
import sqlite3
from pathlib import Path

from . import clock, config

log = logging.getLogger("sixds.backup")


def backup_now(dest_dir: Path | None = None) -> Path:
    dest_dir = Path(dest_dir or config.backup_dir())
    dest_dir.mkdir(parents=True, exist_ok=True)
    stamp = clock.now().strftime("%Y%m%d-%H%M%S")
    target = dest_dir / f"sixds-{stamp}.db"
    tmp = target.with_suffix(".db.part")
    if not Path(config.db_path()).is_file():  # never "back up" by creating an empty database
        raise FileNotFoundError(f"No database at {config.db_path()}")
    src = sqlite3.connect(f"file:{Path(config.db_path()).as_posix()}?mode=ro", uri=True, timeout=30)
    try:
        dst = sqlite3.connect(tmp)
        try:
            src.backup(dst)
            ok = dst.execute("PRAGMA integrity_check").fetchone()[0]
        finally:
            dst.close()
    finally:
        src.close()
    if ok != "ok":
        tmp.unlink(missing_ok=True)
        raise RuntimeError(f"Backup integrity check failed: {ok}")
    tmp.replace(target)
    for old in sorted(dest_dir.glob("sixds-*.db"))[:-config.backup_keep()]:
        old.unlink(missing_ok=True)
    log.info("Database backup written: %s", target)
    return target


def verify(path: Path | str) -> dict:
    """Open a database file READ-ONLY and report integrity, schema version and row counts per table.
    Used to check a backup (or a restored copy) without changing it."""
    p = Path(path)
    if not p.is_file():
        raise FileNotFoundError(f"No database at {p}")
    conn = sqlite3.connect(f"file:{p.resolve().as_posix()}?mode=ro", uri=True, timeout=30)
    try:
        integrity = conn.execute("PRAGMA integrity_check").fetchone()[0]
        tables = [r[0] for r in conn.execute(
            "SELECT name FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name")]
        counts = {t: conn.execute(f'SELECT COUNT(*) FROM "{t}"').fetchone()[0] for t in tables}
        version = (conn.execute("SELECT MAX(version) FROM schema_migrations").fetchone()[0]
                   if "schema_migrations" in tables else None)
    finally:
        conn.close()
    return {"file": str(p), "integrity": integrity, "schema_version": version, "counts": counts}


async def scheduler() -> None:
    """Back up once shortly after start, then every SIXDS_BACKUP_HOURS."""
    hours = config.backup_interval_hours()
    if hours <= 0:
        return
    await asyncio.sleep(60)
    while True:
        try:
            await asyncio.to_thread(backup_now)
        except Exception:
            log.exception("Scheduled database backup failed")
        await asyncio.sleep(hours * 3600)
