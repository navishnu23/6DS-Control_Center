import re
from enum import Enum
from typing import Optional

from pydantic import BaseModel, Field, field_validator

VIN_RE = re.compile(r"^[A-Z0-9]{17}$")
VIN_STRICT_RE = re.compile(r"^[A-HJ-NPR-Z0-9]{17}$")  # ISO 3779 (no I, O, Q)


class VehicleType(str, Enum):
    FLEET = "FLEET"
    RETAIL = "RETAIL"


class SwapMode(str, Enum):
    ONLINE = "ONLINE"
    OFFLINE = "OFFLINE"


class FailureCategory(str, Enum):
    PURPOSEFUL = "PURPOSEFUL"
    UNEXPECTED_TECHNICAL = "UNEXPECTED_TECHNICAL"
    HARDWARE = "HARDWARE"
    COMMUNICATION = "COMMUNICATION"
    OPERATIONAL = "OPERATIONAL"
    OTHER = "OTHER"


class SwapResult(str, Enum):
    SUCCESS = "SUCCESS"
    FAILED = "FAILED"


# The only stations a swap may be run at (the Station dropdown). Swaps recorded earlier at other station IDs stay
# in the database and in history/analytics; new swaps must use one of these.
ALLOWED_STATIONS = ("ST 01", "ST 02", "ST 03", "ST 04", "ST 05")
_ST_RE = re.compile(r"^ST[\s_-]*0?([1-5])$")


def norm_station(v: Optional[str]) -> Optional[str]:
    s = (v or "").strip().upper()
    if not s:
        return None
    m = _ST_RE.match(s)
    if not m:
        raise ValueError("Station must be one of " + ", ".join(ALLOWED_STATIONS))
    return f"ST 0{m.group(1)}"


def norm_vin(v: str) -> str:
    v = (v or "").strip().upper()
    if not VIN_RE.match(v):
        raise ValueError("VIN must be exactly 17 letters/digits")
    return v


class VehicleIn(BaseModel):
    vin: str
    vehicle_type: VehicleType
    swap_mode: SwapMode
    bp_config: int = Field(ge=1, le=3)
    label: Optional[str] = Field(default=None, max_length=80)

    _v = field_validator("vin")(lambda cls, v: norm_vin(v))


class VehiclePatch(BaseModel):
    vehicle_type: Optional[VehicleType] = None
    swap_mode: Optional[SwapMode] = None
    bp_config: Optional[int] = Field(default=None, ge=1, le=3)
    label: Optional[str] = Field(default=None, max_length=80)
    active: Optional[bool] = None


class SessionIn(BaseModel):
    testing_date: str = Field(pattern=r"^\d{4}-\d{2}-\d{2}$")
    engineer: str = Field(min_length=1, max_length=80)
    scope: str = Field(min_length=1, max_length=300)
    vehicle_list: list[str] = []
    bp_configs: list[int] = []
    swap_modes: list[SwapMode] = []
    remarks: Optional[str] = Field(default=None, max_length=1000)

    @field_validator("vehicle_list")
    @classmethod
    def _vins(cls, v):
        return [norm_vin(x) for x in v]

    @field_validator("bp_configs")
    @classmethod
    def _bps(cls, v):
        if any(x not in (1, 2, 3) for x in v):
            raise ValueError("bp_configs must be 1, 2 or 3")
        return sorted(set(v))


class StartSwapIn(BaseModel):
    vin: str
    vehicle_type: VehicleType
    swap_mode: SwapMode
    bp_config: int = Field(ge=1, le=3)
    session_id: int
    station: Optional[str] = Field(default=None, max_length=60)
    external_txn_id: Optional[str] = Field(default=None, max_length=80)

    _v = field_validator("vin")(lambda cls, v: norm_vin(v))
    _st = field_validator("station")(lambda cls, v: norm_station(v))


class LoginIn(BaseModel):
    username: str = Field(max_length=60)
    password: str = Field(max_length=200)


class PasswordChangeIn(BaseModel):
    current_password: str = Field(max_length=200)
    new_password: str = Field(max_length=200)


class UserCreateIn(BaseModel):
    username: str = Field(max_length=40)
    display_name: Optional[str] = Field(default=None, max_length=80)
    role: str
    password: str = Field(max_length=200)


class UserPatchIn(BaseModel):
    display_name: Optional[str] = Field(default=None, max_length=80)
    role: Optional[str] = None
    active: Optional[bool] = None
    password: Optional[str] = Field(default=None, max_length=200)  # admin reset: user must change it at sign-in


class FailureIn(BaseModel):
    category: Optional[FailureCategory] = None
    reason: Optional[str] = Field(default=None, max_length=300)
    error_code: Optional[str] = Field(default=None, max_length=60)
    description: Optional[str] = Field(default=None, max_length=2000)


class ResultIn(BaseModel):
    result: SwapResult
    failure: Optional[FailureIn] = None
    remarks: Optional[str] = Field(default=None, max_length=1000)
    external_txn_id: Optional[str] = Field(default=None, max_length=80)


class EndSwapIn(BaseModel):
    """result is optional: omit it to stop the timer now and supply the result afterwards."""
    result: Optional[SwapResult] = None
    failure: Optional[FailureIn] = None
    remarks: Optional[str] = Field(default=None, max_length=1000)
    external_txn_id: Optional[str] = Field(default=None, max_length=80)
    require_steps: bool = False  # "Swap completed" button: every step before it must be stamped


class StepIn(BaseModel):
    key: str = Field(min_length=1, max_length=40)


class VoidIn(BaseModel):
    reason: str = Field(min_length=3, max_length=300)


class CncImportIn(BaseModel):
    upload_id: str
    mapping: dict[str, Optional[str]]
    tz_offset_min: int = Field(default=0, ge=-840, le=840)
    duration_unit: str = Field(default="seconds", pattern="^(seconds|minutes|milliseconds)$")
    dayfirst: bool = True  # ambiguous dd/mm vs mm/dd text dates


class ReviewIn(BaseModel):
    manual_txn_id: str
    cnc_record_id: int
    decision: str = Field(pattern="^(CONFIRMED_MATCH|REJECTED_MATCH)$")
    note: Optional[str] = Field(default=None, max_length=500)


class SettingsIn(BaseModel):
    compare_tolerance_sec: Optional[int] = Field(default=None, ge=0, le=3600)
    review_window_sec: Optional[int] = Field(default=None, ge=0, le=86400)
    long_swap_sec: Optional[int] = Field(default=None, ge=30, le=86400)
    short_swap_sec: Optional[int] = Field(default=None, ge=0, le=3600)
    stale_open_sec: Optional[int] = Field(default=None, ge=60, le=86400)
    repeat_failure_threshold: Optional[int] = Field(default=None, ge=2, le=50)
    cnc_tz_offset_min: Optional[int] = Field(default=None, ge=-840, le=840)
