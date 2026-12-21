"""Central configuration. Values are read lazily so tests can redirect storage."""
import os
from pathlib import Path
from typing import Optional

BASE_DIR = Path(__file__).resolve().parent.parent

# Strict, non-configurable business rule (spec section 5).
COOLDOWN_SECONDS = 900

MAX_UPLOAD_BYTES = 20 * 1024 * 1024
MAX_CNC_ROWS = 200_000
MAX_XLSX_UNCOMPRESSED = 200 * 1024 * 1024  # zip-bomb guard


def data_dir() -> Path:
    p = Path(os.environ.get("SIXDS_DATA_DIR") or BASE_DIR / "data")
    p.mkdir(parents=True, exist_ok=True)
    return p


def db_path() -> str:
    return os.environ.get("SIXDS_DB") or str(data_dir() / "sixds.db")


def upload_dir() -> Path:
    p = data_dir() / "uploads"
    p.mkdir(parents=True, exist_ok=True)
    return p


# ---- deployment settings (environment variables; see deploy/.env.example) -------------------------------
def _flag(name: str, default: bool) -> bool:
    v = os.environ.get(name)
    return default if v is None or v.strip() == "" else v.strip().lower() in ("1", "true", "yes", "on")


def _list(name: str) -> list[str]:
    return [x.strip() for x in (os.environ.get(name) or "").split(",") if x.strip()]


def production() -> bool:
    """SIXDS_ENV=production: API docs off, secure cookies, file logging, scheduled backups."""
    return (os.environ.get("SIXDS_ENV") or "").strip().lower() == "production"


def auth_enabled() -> bool:
    """Login required (default). SIXDS_AUTH=0 only for local automated tests."""
    return _flag("SIXDS_AUTH", True)


def cookie_secure() -> bool:
    """Session cookie only over HTTPS. On by default in production (HTTPS terminates at the reverse proxy)."""
    return _flag("SIXDS_COOKIE_SECURE", production())


def session_hours() -> int:
    return max(1, int(os.environ.get("SIXDS_SESSION_HOURS") or 12))


def allowed_origins() -> list[str]:
    """Extra browser origins allowed to call the API (CORS). Empty = same-origin only (the normal set-up)."""
    return _list("SIXDS_ALLOWED_ORIGINS")


def allowed_hosts() -> list[str]:
    """Host names the server answers to (e.g. 6ds.sunmobility.internal). Empty = any."""
    return _list("SIXDS_ALLOWED_HOSTS")


def backup_dir() -> Path:
    p = Path(os.environ.get("SIXDS_BACKUP_DIR") or data_dir() / "backups")
    p.mkdir(parents=True, exist_ok=True)
    return p


def backup_interval_hours() -> float:
    """Automatic database backup every N hours (0 = off). Default: 24 in production, off otherwise."""
    v = os.environ.get("SIXDS_BACKUP_HOURS")
    return float(v) if v not in (None, "") else (24.0 if production() else 0.0)


def backup_keep() -> int:
    return max(1, int(os.environ.get("SIXDS_BACKUP_KEEP") or 30))


def log_file() -> Optional[Path]:
    v = os.environ.get("SIXDS_LOG_FILE")
    if v:
        return Path(v)
    if production():
        p = data_dir() / "logs"
        p.mkdir(parents=True, exist_ok=True)
        return p / "sixds.log"
    return None


# Default engineering settings (editable via /api/settings, stored in DB).
DEFAULT_SETTINGS = {
    "compare_tolerance_sec": 120,        # timestamp tolerance for matching/diffs
    "review_window_sec": 600,            # same-VIN candidates beyond tolerance -> REVIEW (< cooldown)
    "long_swap_sec": 600,                # anomaly: unusually long swap
    "short_swap_sec": 30,                # anomaly: unusually short swap
    "stale_open_sec": 1800,              # anomaly: swap left open too long
    "repeat_failure_threshold": 3,       # repeated-failure detection
    "cnc_tz_offset_min": 0,              # CNC local time offset east of UTC (minutes)
}
