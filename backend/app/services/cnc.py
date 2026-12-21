"""CNC Excel/CSV import: secure parsing, column auto-detection, validation, dedupe, storage."""
import csv
import hashlib
import io
import json
import re
import uuid
import zipfile
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any, Optional

from .. import clock, config
from ..db import audit, one, rows, tx
from ..errors import ApiError
from ..models import CncImportIn, VIN_RE

FIELDS = ["cnc_txn_id", "vin", "vehicle_type", "bp_count", "start_time", "end_time", "duration",
          "status", "reason", "error_code", "station"]
MANDATORY = ["vin", "start_time", "status"]
FIELD_LABELS = {
    "cnc_txn_id": "Transaction ID (CNC ID)", "vin": "VIN / Vehicle ID", "vehicle_type": "Vehicle Type (VType)",
    "bp_count": "BP Count", "start_time": "Start Time", "end_time": "End Time", "duration": "Duration",
    "status": "Swap Status", "reason": "Failure Reason", "error_code": "Error Code", "station": "Station"}

SYNONYMS = {
    "cnc_txn_id": ["transactionid", "txnid", "swapid", "cncid", "cnctxnid", "cnctransactionid", "transid",
                   "transactionnumber", "transactionno", "swaptxnid", "swaptransactionid", "id"],
    "vin": ["vin", "vinid", "vinnumber", "vehicleid", "vehiclevin", "vehicleno", "vehiclenumber", "chassisno"],
    "vehicle_type": ["vtype", "vehicletype", "type", "category", "segment", "customertype"],
    "bp_count": ["bpcount", "bp", "bpconfig", "bpconfiguration", "noofbp", "numberofbp", "bps", "batterycount",
                 "batterypacks", "nbp"],
    "start_time": ["starttime", "swapstart", "swapstarttime", "starttimestamp", "start", "startdatetime",
                   "startedat", "begintime", "swapstartdatetime"],
    "end_time": ["endtime", "swapend", "swapendtime", "endtimestamp", "end", "enddatetime", "endedat",
                 "completedat", "completiontime", "swapenddatetime"],
    "duration": ["duration", "swapduration", "durationsec", "durationseconds", "totalduration", "timetaken",
                 "swaptime", "durationmin", "durationinseconds"],
    "status": ["status", "swapstatus", "result", "swapresult", "outcome", "transactionstatus"],
    "reason": ["reason", "failurereason", "failreason", "cncreason", "errorreason", "errormessage",
               "errordescription", "failuremessage"],
    "error_code": ["errorcode", "errcode", "faultcode", "code", "failurecode"],
    "station": ["station", "stationid", "stationname", "swapstation", "location", "site", "stationcode"],
}

SUCCESS_WORDS = {"success", "successful", "succeeded", "ok", "pass", "passed", "completed", "complete", "done",
                 "true", "1", "yes", "s"}
FAIL_WORDS = {"fail", "failed", "failure", "error", "aborted", "unsuccessful", "false", "0", "no", "f", "timeout",
              "timedout"}


def _norm(h: str) -> str:
    return re.sub(r"[^a-z0-9]", "", str(h).lower())


# ------------------------------------------------------------------ file reading
def _validate_and_read(path: Path, filename: str) -> tuple[list[str], list[list[Any]]]:
    ext = Path(filename).suffix.lower()
    if ext not in (".csv", ".xlsx"):
        raise ApiError(422, "UNSUPPORTED_FILE", "Only .xlsx and .csv files are supported")
    with open(path, "rb") as fh:
        head = fh.read(8)
    if ext == ".xlsx":
        if not head.startswith(b"PK\x03\x04"):
            raise ApiError(422, "INVALID_FILE", "File content is not a valid .xlsx workbook")
        try:
            with zipfile.ZipFile(path) as z:
                if sum(i.file_size for i in z.infolist()) > config.MAX_XLSX_UNCOMPRESSED:
                    raise ApiError(422, "FILE_TOO_LARGE", "Workbook expands beyond the permitted size")
                if "xl/workbook.xml" not in z.namelist():
                    raise ApiError(422, "INVALID_FILE", "Workbook structure is missing (xl/workbook.xml)")
        except zipfile.BadZipFile:
            raise ApiError(422, "INVALID_FILE", "File is corrupt or not a valid .xlsx workbook")
        return _read_xlsx(path)
    if head.startswith(b"PK") or head.startswith(b"\xd0\xcf\x11\xe0"):
        raise ApiError(422, "INVALID_FILE", "File has a .csv extension but contains binary spreadsheet data")
    return _read_csv(path)


def _read_xlsx(path):
    from openpyxl import load_workbook
    try:
        wb = load_workbook(path, read_only=True, data_only=True)
    except Exception as e:  # openpyxl raises many types
        raise ApiError(422, "INVALID_FILE", f"Could not read workbook: {e}")
    try:
        for ws in wb.worksheets:
            data = []
            for i, row in enumerate(ws.iter_rows(values_only=True)):
                if i > config.MAX_CNC_ROWS + 1:
                    raise ApiError(422, "TOO_MANY_ROWS", f"More than {config.MAX_CNC_ROWS} rows")
                data.append(list(row))
            data = [r for r in data if any(c not in (None, "") for c in r)]
            if data:
                return _split_header(data)
    finally:
        wb.close()
    raise ApiError(422, "EMPTY_FILE", "The workbook contains no data")


def _read_csv(path):
    raw = Path(path).read_bytes()
    if b"\x00" in raw[:4096]:
        raise ApiError(422, "INVALID_FILE", "File contains binary data and is not a text CSV")
    for enc in ("utf-8-sig", "cp1252"):
        try:
            text = raw.decode(enc)
            break
        except UnicodeDecodeError:
            continue
    else:
        raise ApiError(422, "INVALID_FILE", "Could not decode CSV text")
    sample = text[:8192]
    try:
        delim = csv.Sniffer().sniff(sample, delimiters=",;\t|").delimiter
    except csv.Error:
        delim = ","
    data = []
    for i, row in enumerate(csv.reader(io.StringIO(text), delimiter=delim)):
        if i > config.MAX_CNC_ROWS + 1:
            raise ApiError(422, "TOO_MANY_ROWS", f"More than {config.MAX_CNC_ROWS} rows")
        if any(c.strip() for c in row):
            data.append(row)
    if not data:
        raise ApiError(422, "EMPTY_FILE", "The file contains no data")
    return _split_header(data)


def _split_header(data):
    header = []
    seen = {}
    for i, h in enumerate(data[0]):
        name = str(h).strip() if h not in (None, "") else f"Column {i + 1}"
        if name in seen:
            seen[name] += 1
            name = f"{name} ({seen[name]})"
        else:
            seen[name] = 1
        header.append(name)
    body = [list(r) + [None] * (len(header) - len(r)) for r in data[1:]]
    return header, body


def auto_map(columns: list[str]) -> dict:
    mapping: dict[str, Optional[str]] = {f: None for f in FIELDS}
    used = set()
    normed = {c: _norm(c) for c in columns}
    for f in FIELDS:  # exact synonym, first synonym wins by priority
        for syn in SYNONYMS[f]:
            hit = next((c for c, n in normed.items() if n == syn and c not in used), None)
            if hit:
                mapping[f] = hit
                used.add(hit)
                break
    for f in FIELDS:  # contains fallback (long synonyms only, to avoid 'id'/'type' false positives)
        if mapping[f]:
            continue
        for syn in SYNONYMS[f]:
            if len(syn) < 6:
                continue
            hit = next((c for c, n in normed.items() if syn in n and c not in used), None)
            if hit:
                mapping[f] = hit
                used.add(hit)
                break
    return mapping


# ------------------------------------------------------------------ staging
def stage_upload(conn, filename: str, content: bytes, actor) -> dict:
    if not filename:
        raise ApiError(422, "NO_FILE", "No file supplied")
    if len(content) == 0:
        raise ApiError(422, "EMPTY_FILE", "The uploaded file is empty")
    if len(content) > config.MAX_UPLOAD_BYTES:
        raise ApiError(413, "FILE_TOO_LARGE", f"File exceeds {config.MAX_UPLOAD_BYTES // 1048576} MB")
    ext = Path(filename).suffix.lower()
    if ext not in (".csv", ".xlsx"):
        raise ApiError(422, "UNSUPPORTED_FILE", "Only .xlsx and .csv files are supported")
    uid = uuid.uuid4().hex
    path = config.upload_dir() / f"{uid}{ext}"  # server-chosen name: user filename never touches the FS path
    path.write_bytes(content)
    try:
        header, body = _validate_and_read(path, filename)
    except Exception:
        path.unlink(missing_ok=True)
        raise
    sha = hashlib.sha256(content).hexdigest()
    with tx(conn):
        # discard stale staged files
        cutoff = clock.iso(clock.now() - timedelta(hours=24))
        for r in rows(conn, "SELECT id, path FROM cnc_uploads WHERE consumed=0 AND created_at < ?", (cutoff,)):
            Path(r["path"]).unlink(missing_ok=True)
            conn.execute("DELETE FROM cnc_uploads WHERE id=?", (r["id"],))
        conn.execute("INSERT INTO cnc_uploads(id,filename,path,sha256,size,created_at) VALUES (?,?,?,?,?,?)",
                     (uid, Path(filename).name[:200], str(path), sha, len(content), clock.now_iso()))
    mapping = auto_map(header)
    prev = one(conn, "SELECT id, imported_at FROM cnc_imports WHERE file_sha256=? AND status<>'FAILED' "
                     "ORDER BY id DESC LIMIT 1", (sha,))
    missing = [f for f in MANDATORY if not mapping[f]]
    return {"upload_id": uid, "filename": Path(filename).name, "size": len(content), "sha256": sha,
            "columns": header, "total_rows": len(body),
            "sample_rows": [[_jsonable(c) for c in r] for r in body[:8]],
            "auto_mapping": mapping, "missing_mandatory": missing, "mandatory": MANDATORY,
            "fields": [{"key": f, "label": FIELD_LABELS[f], "mandatory": f in MANDATORY} for f in FIELDS],
            "already_imported": prev, "default_tz_offset_min": None}


def _jsonable(v):
    if isinstance(v, (datetime,)):
        return v.isoformat(sep=" ")
    if v is None:
        return ""
    return v if isinstance(v, (int, float, str, bool)) else str(v)


# ------------------------------------------------------------------ value parsing
_FORMATS_DMY = ["%d-%m-%Y %H:%M:%S", "%d/%m/%Y %H:%M:%S", "%d-%m-%Y %H:%M", "%d/%m/%Y %H:%M",
                "%d-%m-%Y %I:%M:%S %p", "%d/%m/%Y %I:%M:%S %p", "%d-%m-%Y %I:%M %p", "%d/%m/%Y %I:%M %p",
                "%d.%m.%Y %H:%M:%S", "%d-%b-%Y %H:%M:%S", "%d-%m-%Y", "%d/%m/%Y"]
_FORMATS_MDY = [f.replace("%d", "@").replace("%m", "%d").replace("@", "%m") for f in _FORMATS_DMY]
_FORMATS_ISO_LIKE = ["%Y-%m-%d %H:%M:%S", "%Y/%m/%d %H:%M:%S", "%Y-%m-%d %H:%M", "%Y/%m/%d %H:%M", "%Y-%m-%d"]


def parse_ts(v, tz_off_min: int, dayfirst: bool) -> Optional[datetime]:
    """Returns aware UTC datetime or None. Naive values are treated as CNC-local time (tz_off_min)."""
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    local = timezone(timedelta(minutes=tz_off_min))
    if isinstance(v, datetime):
        return (v.replace(tzinfo=local) if v.tzinfo is None else v).astimezone(timezone.utc)
    if hasattr(v, "year") and hasattr(v, "month") and not isinstance(v, str):  # date
        return datetime(v.year, v.month, v.day, tzinfo=local).astimezone(timezone.utc)
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        if 20000 < v < 80000:  # Excel serial day number
            return (datetime(1899, 12, 30) + timedelta(days=float(v))).replace(tzinfo=local).astimezone(timezone.utc)
        if 1e9 < v < 4e9:
            return datetime.fromtimestamp(v, timezone.utc)
        if 1e12 < v < 4e12:
            return datetime.fromtimestamp(v / 1000, timezone.utc)
        return None
    s = str(v).strip()
    try:
        d = datetime.fromisoformat(s.replace("Z", "+00:00"))
        return (d.replace(tzinfo=local) if d.tzinfo is None else d).astimezone(timezone.utc)
    except ValueError:
        pass
    fmts = _FORMATS_ISO_LIKE + (_FORMATS_DMY + _FORMATS_MDY if dayfirst else _FORMATS_MDY + _FORMATS_DMY)
    s2 = re.sub(r"\s+", " ", s)
    for f in fmts:
        try:
            return datetime.strptime(s2, f).replace(tzinfo=local).astimezone(timezone.utc)
        except ValueError:
            continue
    return None


def parse_duration(v, unit: str) -> Optional[float]:
    if v is None or (isinstance(v, str) and not v.strip()):
        return None
    factor = {"seconds": 1.0, "minutes": 60.0, "milliseconds": 0.001}[unit]
    if isinstance(v, timedelta):
        return v.total_seconds()
    if hasattr(v, "hour") and hasattr(v, "minute") and not isinstance(v, (int, float, str)):  # Excel time-of-day
        return v.hour * 3600 + v.minute * 60 + v.second + getattr(v, "microsecond", 0) / 1e6
    if isinstance(v, bool):
        return None
    if isinstance(v, (int, float)):
        return float(v) * factor if v >= 0 else None
    s = str(v).strip().lower()
    m = re.fullmatch(r"(\d+):(\d{1,2})(?::(\d{1,2}(?:\.\d+)?))?", s)
    if m:  # mm:ss or hh:mm:ss
        a, b, c = m.groups()
        return int(a) * 3600 + int(b) * 60 + float(c) if c is not None else int(a) * 60 + int(b)
    m = re.fullmatch(r"(\d+(?:\.\d+)?)\s*(ms|milliseconds?|s|sec|secs|seconds?|m|min|mins|minutes?)?", s)
    if m:
        num, u = float(m.group(1)), m.group(2)
        if u is None:
            return num * factor
        if u.startswith("ms") or u.startswith("milli"):
            return num / 1000
        return num * (60 if u.startswith("m") else 1)
    return None


def norm_status(v) -> tuple[Optional[str], str]:
    raw = "" if v is None else str(v).strip()
    if not raw:
        return None, raw
    k = re.sub(r"[^a-z0-9]", "", raw.lower())
    if k in SUCCESS_WORDS:
        return "SUCCESS", raw
    if k in FAIL_WORDS:
        return "FAILED", raw
    return "UNKNOWN", raw


def norm_vtype(v) -> Optional[str]:
    s = str(v or "").lower()
    return "FLEET" if "fleet" in s else "RETAIL" if "retail" in s else None


def norm_bp(v) -> Optional[int]:
    if v is None or v == "":
        return None
    m = re.search(r"\d+", str(v))
    n = int(m.group()) if m else None
    return n if n in (1, 2, 3) else None


def _txt(v) -> Optional[str]:
    if v is None:
        return None
    s = str(v).strip()
    if isinstance(v, float) and v.is_integer():
        s = str(int(v))
    return s or None


# ------------------------------------------------------------------ import
def run_import(conn, req: CncImportIn, actor) -> dict:
    up = one(conn, "SELECT * FROM cnc_uploads WHERE id=?", (req.upload_id,))
    if not up:
        raise ApiError(404, "UPLOAD_NOT_FOUND", "Upload not found or expired; upload the file again")
    if up["consumed"]:
        raise ApiError(409, "UPLOAD_CONSUMED", "This upload was already imported")
    mapping = {k: v for k, v in req.mapping.items() if k in FIELDS and v}
    missing = [f for f in MANDATORY if f not in mapping]
    if missing:
        raise ApiError(422, "MAPPING_INCOMPLETE", "Mandatory fields are not mapped: " + ", ".join(
            FIELD_LABELS[m] for m in missing), missing=missing)
    path = Path(up["path"])
    if not path.exists():
        raise ApiError(410, "UPLOAD_EXPIRED", "Staged file is gone; upload again")
    header, body = _validate_and_read(path, up["filename"])
    unknown = [c for c in mapping.values() if c not in header]
    if unknown:
        raise ApiError(422, "MAPPING_INVALID", f"Mapped columns not found in file: {unknown}")
    if len(set(mapping.values())) != len(mapping):
        raise ApiError(422, "MAPPING_DUPLICATE", "A column is mapped to more than one field")
    idx = {f: header.index(c) for f, c in mapping.items()}

    def cell(row, f):
        return row[idx[f]] if f in idx and idx[f] < len(row) else None

    recs, issues, seen_keys = [], [], set()
    stats = {"dup": 0, "rej": 0, "warn": 0}

    def issue(sev, typ, msg, rowno, row):
        if sev == "ERROR":
            stats["rej"] += 1
        elif sev == "DUPLICATE":
            stats["dup"] += 1
        else:
            stats["warn"] += 1
        if len(issues) < 5000:
            issues.append((rowno, sev, typ, msg, json.dumps([_jsonable(c) for c in row])[:1000]))

    existing_keys = {r["dedupe_key"] for r in conn.execute("SELECT dedupe_key FROM cnc_records")}

    for n, row in enumerate(body, start=2):  # file row number (header = row 1)
        if not any(c not in (None, "") and str(c).strip() != "" for c in row):
            continue
        vin_raw = _txt(cell(row, "vin"))
        vin = vin_raw.upper().replace(" ", "") if vin_raw else None
        if not vin:
            issue("ERROR", "MISSING_VIN", "VIN is missing", n, row)
            continue
        if not VIN_RE.match(vin):
            issue("ERROR", "INVALID_VIN", f"Invalid VIN '{vin_raw}' (must be 17 letters/digits)", n, row)
            continue
        start = parse_ts(cell(row, "start_time"), req.tz_offset_min, req.dayfirst)
        if start is None:
            raw = cell(row, "start_time")
            issue("ERROR", "MISSING_START" if raw in (None, "") else "INVALID_START",
                  "Start time is missing" if raw in (None, "") else f"Start time '{raw}' could not be parsed", n, row)
            continue
        status, status_raw = norm_status(cell(row, "status"))
        if status is None:
            issue("ERROR", "MISSING_STATUS", "Swap status is missing", n, row)
            continue
        if status == "UNKNOWN":
            issue("WARNING", "UNRECOGNISED_STATUS", f"Status '{status_raw}' not recognised – flagged for review", n, row)
        end = parse_ts(cell(row, "end_time"), req.tz_offset_min, req.dayfirst) if "end_time" in idx else None
        if "end_time" in idx and end is None and cell(row, "end_time") not in (None, ""):
            issue("WARNING", "INVALID_END", f"End time '{cell(row, 'end_time')}' could not be parsed", n, row)
        dur = parse_duration(cell(row, "duration"), req.duration_unit) if "duration" in idx else None
        if "duration" in idx and dur is None and cell(row, "duration") not in (None, ""):
            issue("WARNING", "INVALID_DURATION", f"Duration '{cell(row, 'duration')}' could not be parsed", n, row)
        if end is not None and end < start:
            issue("ERROR", "END_BEFORE_START", "End time is earlier than start time", n, row)
            continue
        if end is None and dur is None:
            issue("WARNING", "MISSING_END_AND_DURATION", "Both end time and duration are missing", n, row)
        elif end is None:
            end = start + timedelta(seconds=dur)
        elif dur is None:
            dur = (end - start).total_seconds()
        vt_raw = cell(row, "vehicle_type")
        vtype = norm_vtype(vt_raw)
        if _txt(vt_raw) and vtype is None:
            issue("WARNING", "UNRECOGNISED_VTYPE", f"Vehicle type '{vt_raw}' not recognised", n, row)
        bp_raw = cell(row, "bp_count")
        bp = norm_bp(bp_raw)
        if _txt(bp_raw) and bp is None:
            issue("WARNING", "UNRECOGNISED_BP", f"BP count '{bp_raw}' not in 1–3", n, row)
        tid = _txt(cell(row, "cnc_txn_id"))
        sts, ets = clock.iso(start), clock.iso(end) if end else None
        key = "ID:" + tid.upper() if tid else "H:" + hashlib.sha1(
            f"{vin}|{sts}|{ets or ''}|{status}".encode()).hexdigest()
        if key in seen_keys:
            issue("DUPLICATE", "DUPLICATE_IN_FILE", f"Duplicate transaction within file ({tid or vin})", n, row)
            continue
        if key in existing_keys:
            issue("DUPLICATE", "DUPLICATE_EXISTING", f"Transaction already imported earlier ({tid or vin})", n, row)
            continue
        seen_keys.add(key)
        recs.append((n, tid, key, vin, vtype, bp, sts, ets, dur, status, status_raw,
                     _txt(cell(row, "reason")), _txt(cell(row, "error_code")), _txt(cell(row, "station")),
                     json.dumps({h: _jsonable(c) for h, c in zip(header, row)}, default=str)[:4000]))

    total = sum(1 for r in body if any(c not in (None, "") and str(c).strip() != "" for c in r))
    status = ("FAILED" if total and not recs else
              "COMPLETED_WITH_ISSUES" if (stats["dup"] or stats["rej"] or stats["warn"]) else "COMPLETED")
    msg = None
    if status == "FAILED":
        msg = "No valid records could be imported"
    with tx(conn):
        cur = conn.execute(
            "INSERT INTO cnc_imports(filename,file_sha256,imported_at,imported_by,status,total_rows,imported_rows,"
            "duplicate_rows,rejected_rows,warning_rows,mapping,tz_offset_min,duration_unit,message) "
            "VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            (up["filename"], up["sha256"], clock.now_iso(), actor, status, total, len(recs), stats["dup"],
             stats["rej"], stats["warn"], json.dumps(mapping), req.tz_offset_min, req.duration_unit, msg))
        iid = cur.lastrowid
        conn.executemany(
            "INSERT INTO cnc_records(import_id,row_no,cnc_txn_id,dedupe_key,vin,vehicle_type,bp_count,start_ts,end_ts,"
            "duration_sec,status,status_raw,reason,error_code,station,raw) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)",
            [(iid, *r) for r in recs])
        conn.executemany(
            "INSERT INTO cnc_issues(import_id,row_no,severity,issue_type,message,raw) VALUES (?,?,?,?,?,?)",
            [(iid, *i) for i in issues])
        conn.execute("UPDATE cnc_uploads SET consumed=1 WHERE id=?", (req.upload_id,))
        audit(conn, actor, "CNC_IMPORTED", "cnc_import", iid,
              {"filename": up["filename"], "status": status, "imported": len(recs), **stats})
    path.unlink(missing_ok=True)  # original bytes are preserved in cnc_records.raw
    return get_import(conn, iid)


def get_import(conn, iid: int, issue_limit=500) -> dict:
    r = one(conn, "SELECT * FROM cnc_imports WHERE id=?", (iid,))
    if not r:
        raise ApiError(404, "IMPORT_NOT_FOUND", f"Import {iid} not found")
    r["mapping"] = json.loads(r["mapping"])
    r["issues"] = rows(conn, "SELECT * FROM cnc_issues WHERE import_id=? ORDER BY id LIMIT ?", (iid, issue_limit))
    r["issue_counts"] = rows(conn, "SELECT issue_type, severity, COUNT(*) n FROM cnc_issues WHERE import_id=? "
                                   "GROUP BY issue_type, severity ORDER BY n DESC", (iid,))
    return r


def list_imports(conn):
    return rows(conn, "SELECT * FROM cnc_imports ORDER BY id DESC")


def list_records(conn, import_id=None, vin=None, status=None, limit=500, offset=0):
    c, p = ["1=1"], []
    if import_id:
        c.append("import_id=?"); p.append(import_id)
    if vin:
        c.append("vin=?"); p.append(vin.strip().upper())
    if status:
        c.append("status=?"); p.append(status.upper())
    w = " AND ".join(c)
    return {"total": one(conn, f"SELECT COUNT(*) n FROM cnc_records WHERE {w}", p)["n"],
            "items": rows(conn, f"SELECT id,import_id,row_no,cnc_txn_id,vin,vehicle_type,bp_count,start_ts,end_ts,"
                                f"duration_sec,status,status_raw,reason,error_code,station FROM cnc_records WHERE {w} "
                                f"ORDER BY start_ts DESC LIMIT ? OFFSET ?", (*p, limit, offset))}
