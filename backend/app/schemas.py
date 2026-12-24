"""Pydantic request schemas (validation of everything the API accepts)."""
from datetime import datetime
from typing import Literal

from pydantic import BaseModel, Field, field_validator

from .services.settings_store import INTERVAL_OPTIONS

Perm = Literal["servers", "incidents", "settings", "ml", "data", "users", "audit"]
Role = Literal["admin", "viewer"]  # assignable roles; "owner" is a single account that cannot be assigned
ServiceKind = Literal["application", "backend", "database", "container", "storage", "infrastructure"]


class LoginIn(BaseModel):
    username: str = Field(min_length=1, max_length=64)
    password: str = Field(min_length=1, max_length=256)


class ForgotPasswordIn(BaseModel):
    login: str = Field(min_length=1, max_length=254)  # username or profile e-mail


class ResetPasswordIn(BaseModel):
    token: str = Field(min_length=20, max_length=200)
    new_password: str = Field(min_length=10, max_length=256)


class ChangePasswordIn(BaseModel):
    current_password: str = Field(min_length=1, max_length=256)
    new_password: str = Field(min_length=10, max_length=256)


class UserIn(BaseModel):
    username: str = Field(min_length=3, max_length=64, pattern=r"^[a-zA-Z0-9_.@-]+$")
    full_name: str = Field(default="", max_length=120)
    password: str = Field(min_length=10, max_length=256)
    role: Role = "admin"
    permissions: list[Perm] = Field(default_factory=list)  # only used for administrators


class UserPatch(BaseModel):
    full_name: str | None = Field(default=None, max_length=120)
    role: Role | None = None
    is_active: bool | None = None
    password: str | None = Field(default=None, min_length=10, max_length=256)
    permissions: list[Perm] | None = None


class ProfileIn(BaseModel):
    full_name: str | None = Field(default=None, max_length=120)
    email: str | None = Field(default=None, max_length=254, pattern=r"^$|^[^@\s]+@[^@\s]+\.[^@\s]+$")
    phone: str | None = Field(default=None, max_length=40, pattern=r"^$|^[0-9+()\-. ]{5,40}$")
    job_title: str | None = Field(default=None, max_length=120)
    organization: str | None = Field(default=None, max_length=120)
    location: str | None = Field(default=None, max_length=120)
    bio: str | None = Field(default=None, max_length=1000)


def _check_interval(v):
    if v is not None and v not in INTERVAL_OPTIONS:
        raise ValueError(f"interval must be one of {sorted(INTERVAL_OPTIONS)} seconds")
    return v


class ServerIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    hostname: str = Field(default="", max_length=255)
    kind: Literal["linux", "docker"] = "linux"
    environment: str = Field(default="production", max_length=40)
    description: str = Field(default="", max_length=2000)
    exporter_target: str = Field(default="", max_length=255, pattern=r"^$|^[A-Za-z0-9_.\-\[\]:]+:\d{1,5}$")
    monitoring_interval_s: int | None = None
    _iv = field_validator("monitoring_interval_s")(_check_interval)


class ServerPatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    hostname: str | None = Field(default=None, max_length=255)
    kind: Literal["linux", "docker"] | None = None
    environment: str | None = Field(default=None, max_length=40)
    description: str | None = Field(default=None, max_length=2000)
    exporter_target: str | None = Field(default=None, max_length=255, pattern=r"^$|^[A-Za-z0-9_.\-\[\]:]+:\d{1,5}$")
    monitoring_interval_s: int | None = None
    use_default_interval: bool = False
    _iv = field_validator("monitoring_interval_s")(_check_interval)


class ServiceIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    server_id: int | None = None
    kind: ServiceKind = "application"
    health_url: str = Field(default="", max_length=500, pattern=r"^$|^https?://\S+$")


class ServicePatch(BaseModel):
    name: str | None = Field(default=None, min_length=2, max_length=120)
    server_id: int | None = None
    kind: ServiceKind | None = None
    health_url: str | None = Field(default=None, max_length=500, pattern=r"^$|^https?://\S+$")


class DependencyIn(BaseModel):
    source_id: int
    target_id: int
    description: str = Field(default="", max_length=255)


class MonitoringIn(BaseModel):
    monitoring_interval_s: int
    _iv = field_validator("monitoring_interval_s")(_check_interval)


class ThresholdsIn(BaseModel):
    cpu_warning: float = Field(ge=1, le=100)
    cpu_critical: float = Field(ge=1, le=100)
    mem_warning: float = Field(ge=1, le=100)
    mem_critical: float = Field(ge=1, le=100)
    disk_warning: float = Field(ge=1, le=100)
    disk_critical: float = Field(ge=1, le=100)
    resp_ms_warning: float = Field(ge=10, le=60000)
    err_rate_warning: float = Field(ge=0.1, le=100)


class NotificationSettingsIn(BaseModel):
    notify_min_level: Literal["info", "warning", "critical"]
    notify_email_enabled: bool
    notify_email_min_level: Literal["info", "warning", "critical"]


class RetentionIn(BaseModel):
    retention_telemetry_days: int = Field(ge=1, le=730)
    retention_incident_days: int = Field(ge=7, le=3650)
    retention_logs_days: int = Field(ge=1, le=365)
    retention_api_logs_days: int = Field(ge=1, le=365)


class IncidentAction(BaseModel):
    note: str = Field(default="", max_length=4000)


class StatusPatch(BaseModel):
    status: str = Field(max_length=30)


class ApprovalPatch(BaseModel):
    approval: Literal["pending", "approved", "rejected", "done"]


class MlConfigIn(BaseModel):
    base_url: str = Field(max_length=500, pattern=r"^https?://[^\s/$.?#].[^\s]*$")
    api_key: str | None = Field(default=None, max_length=500)  # None = keep existing


class MlTestIn(BaseModel):
    endpoint: str
    payload: dict | None = None


class ExperimentIn(BaseModel):
    name: str = Field(min_length=2, max_length=120)
    kind: Literal["cpu_stress", "memory_pressure", "disk_exhaustion", "db_connection_saturation",
                  "app_degradation", "network_interruption", "other"]
    server_id: int
    started_at: datetime
    ended_at: datetime
    expected_cause: str = Field(default="", max_length=60)
    notes: str = Field(default="", max_length=4000)


class LogIn(BaseModel):
    server: str = Field(max_length=120, description="server name")
    service: str | None = Field(default=None, max_length=120)
    ts: datetime | None = None
    level: Literal["debug", "info", "warning", "error", "critical"] = "info"
    source: str = Field(default="", max_length=80)
    message: str = Field(min_length=1, max_length=8000)


class LogBatchIn(BaseModel):
    entries: list[LogIn] = Field(max_length=1000)


class EventIn(BaseModel):
    server: str = Field(max_length=120)
    kind: str = Field(max_length=40, pattern=r"^[a-z_]+$")
    message: str = Field(min_length=1, max_length=4000)
    ts: datetime | None = None
