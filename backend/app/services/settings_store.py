"""Typed runtime settings persisted in the `settings` table."""
from sqlalchemy.orm import Session

from ..models import Setting

INTERVAL_OPTIONS = {
    60: "1 minute — Live troubleshooting",
    120: "2 minutes — Very active",
    300: "5 minutes — Heavy workload",
    600: "10 minutes — Higher activity",
    900: "15 minutes — Moderate activity",
    1800: "30 minutes — Light activity",
    3600: "1 hour — Stable workload",
    7200: "2 hours — Very low activity",
}

DEFAULTS: dict = {
    "monitoring_interval_s": 300,
    "retention_telemetry_days": 30,
    "retention_incident_days": 365,
    "retention_logs_days": 14,
    "retention_api_logs_days": 30,
    "notify_min_level": "warning",          # info|warning|critical
    "notify_email_min_level": "critical",
    "notify_email_enabled": False,
    "thresholds": {
        "cpu_critical": 95, "mem_critical": 95, "disk_critical": 95,
        "cpu_warning": 85, "mem_warning": 85, "disk_warning": 85,
        "resp_ms_warning": 1500, "err_rate_warning": 5,
    },
    "anomaly": {"z_threshold": 3.0, "min_samples": 12, "window": 288},
    # agent servers are marked offline after this long without any contact (heartbeats come every minute)
    "agent_offline_after_s": 300,
}


def get(db: Session, key: str):
    row = db.get(Setting, key)
    if row is None:
        return DEFAULTS.get(key)
    if isinstance(DEFAULTS.get(key), dict) and isinstance(row.value, dict):
        merged = dict(DEFAULTS[key])
        merged.update(row.value)
        return merged
    return row.value


def set_(db: Session, key: str, value) -> None:
    row = db.get(Setting, key)
    if row is None:
        db.add(Setting(key=key, value=value))
    else:
        row.value = value
    db.commit()


def all_settings(db: Session) -> dict:
    return {k: get(db, k) for k in DEFAULTS}
