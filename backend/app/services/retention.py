"""Data retention / cleanup."""
import os
from datetime import timedelta

from sqlalchemy import delete, text
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..core.db import is_sqlite
from ..models import (Alert, ApiRequestLog, AuditLog, Incident, LogEntry, MetricSample, MlJob, Notification,
                      ServiceCheck, utcnow)
from . import settings_store


def run_cleanup(db: Session) -> dict:
    now = utcnow()
    tel = int(settings_store.get(db, "retention_telemetry_days"))
    inc = int(settings_store.get(db, "retention_incident_days"))
    logs = int(settings_store.get(db, "retention_logs_days"))
    api = int(settings_store.get(db, "retention_api_logs_days"))
    out = {}
    out["metric_samples"] = db.execute(delete(MetricSample).where(MetricSample.ts < now - timedelta(days=tel))).rowcount
    out["service_checks"] = db.execute(delete(ServiceCheck).where(ServiceCheck.ts < now - timedelta(days=min(tel, 7)))).rowcount
    out["log_entries"] = db.execute(delete(LogEntry).where(LogEntry.ts < now - timedelta(days=logs))).rowcount
    out["api_request_logs"] = db.execute(delete(ApiRequestLog).where(ApiRequestLog.ts < now - timedelta(days=api))).rowcount
    out["ml_jobs"] = db.execute(delete(MlJob).where(MlJob.created_at < now - timedelta(days=7), MlJob.status != "pending")).rowcount
    out["notifications"] = db.execute(delete(Notification).where(Notification.ts < now - timedelta(days=90), Notification.read.is_(True))).rowcount
    # resolved incidents only - open incidents are never removed
    out["incidents"] = db.execute(delete(Incident).where(Incident.status == "resolved",
                                                         Incident.resolved_at < now - timedelta(days=inc))).rowcount
    out["alerts"] = db.execute(delete(Alert).where(Alert.status == "resolved", Alert.last_seen < now - timedelta(days=inc))).rowcount
    out["audit_logs"] = db.execute(delete(AuditLog).where(AuditLog.ts < now - timedelta(days=max(inc, 365)))).rowcount
    db.commit()
    return out


def database_size(db: Session) -> int | None:
    try:
        if is_sqlite():
            path = get_settings().database_url.replace("sqlite:///", "")
            return os.path.getsize(path) if os.path.exists(path) else None
        return int(db.execute(text("SELECT pg_database_size(current_database())")).scalar())
    except Exception:  # noqa: BLE001
        return None


def dir_size(path: str) -> int:
    total = 0
    for root, _, files in os.walk(path):
        for f in files:
            try:
                total += os.path.getsize(os.path.join(root, f))
            except OSError:
                pass
    return total


def table_counts(db: Session) -> dict:
    out = {}
    for model in (MetricSample, ServiceCheck, LogEntry, Alert, Incident, ApiRequestLog, AuditLog, Notification):
        out[model.__tablename__] = db.query(model).count()
    return out
