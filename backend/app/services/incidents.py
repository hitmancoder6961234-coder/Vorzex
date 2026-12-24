"""Alert de-duplication, incident lifecycle and persistent incident reports."""
from __future__ import annotations

import json
import logging
import os
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..models import (Alert, Evidence, Incident, IncidentEvent, Investigation, Recommendation, Server,
                      utcnow)
from . import notifier

log = logging.getLogger("vorzex.incidents")

INCIDENT_STATUSES = ["pending", "collecting_evidence", "probable_cause", "confirmed", "unresolved", "resolved"]
STATUS_LABEL = {
    "pending": "Pending", "collecting_evidence": "Collecting Evidence",
    "probable_cause": "Probable Cause Identified", "confirmed": "Confirmed by Admin",
    "unresolved": "Unresolved", "resolved": "Resolved",
}
GROUP_WINDOW = timedelta(minutes=30)
# five alert severities -> three notification levels
SEVERITIES = ("critical", "high", "medium", "low", "info")
NOTIFY_LEVEL = {"critical": "critical", "high": "warning", "medium": "warning", "warning": "warning", "low": "info", "info": "info"}


def add_event(db: Session, incident: Incident, kind: str, message: str, actor: str = "system") -> None:
    db.add(IncidentEvent(incident_id=incident.id, kind=kind, message=message, actor=actor))


def raise_alert(db: Session, *, server: Server | None, rule: str, title: str, severity: str,
                description: str = "", metric: dict | None = None, anomaly_id: int | None = None,
                prediction_id: int | None = None, service_id: int | None = None,
                important: bool | None = None) -> tuple[Alert, Incident | None, bool]:
    """Create or de-duplicate an alert. Important alerts open (or join) an incident.

    Returns (alert, incident, is_new_incident).
    """
    fingerprint = f"{server.id if server else 0}:{service_id or 0}:{rule}"
    alert = db.scalar(select(Alert).where(Alert.fingerprint == fingerprint, Alert.status != "resolved",
                                          Alert.cleared_at.is_(None)))
    now = utcnow()
    if alert:
        alert.last_seen = now
        alert.occurrences += 1
        if _rank(severity) > _rank(alert.severity):
            alert.severity = severity
        if metric:
            alert.metric = metric
        db.flush()
        return alert, db.get(Incident, alert.incident_id) if alert.incident_id else None, False

    alert = Alert(server_id=server.id if server else None, service_id=service_id, fingerprint=fingerprint,
                  rule=rule, title=title, description=description, severity=severity, metric=metric or {},
                  anomaly_id=anomaly_id, prediction_id=prediction_id, first_seen=now, last_seen=now,
                  is_demo=bool(server and server.is_demo))
    db.add(alert)
    db.flush()

    if important is None:
        important = severity == "critical"
    incident, is_new = None, False
    if important:
        incident = db.scalar(select(Incident).where(
            Incident.server_id == (server.id if server else None), Incident.status != "resolved",
            Incident.opened_at >= now - GROUP_WINDOW).order_by(Incident.opened_at.desc()))
        if incident is None:
            incident = Incident(title=title, severity=severity, server_id=server.id if server else None,
                                is_demo=bool(server and server.is_demo))
            db.add(incident)
            db.flush()
            add_event(db, incident, "opened", f"Incident opened from alert {alert.code}: {title}")
            is_new = True
        else:
            add_event(db, incident, "alert_linked", f"Related alert {alert.code} linked: {title}")
            if _rank(severity) > _rank(incident.severity):
                incident.severity = severity
        alert.incident_id = incident.id
    notifier.notify(db, NOTIFY_LEVEL.get(severity, "info"),
                    title, description, link=f"/incidents/{incident.id}" if incident else "/alerts")
    db.flush()
    return alert, incident, is_new


def clear_alerts(db: Session, server_id: int, rules: set[str]) -> None:
    """Mark alerts whose condition is no longer true. Incidents stay open until an admin resolves them."""
    for a in db.scalars(select(Alert).where(Alert.server_id == server_id, Alert.rule.in_(rules),
                                            Alert.cleared_at.is_(None), Alert.status != "resolved")).all():
        a.cleared_at = utcnow()
        if a.incident_id:
            inc = db.get(Incident, a.incident_id)
            if inc:
                add_event(db, inc, "condition_cleared", f"Condition for {a.code} ({a.rule}) is no longer active")


def _rank(sev: str) -> int:
    return {"info": 0, "low": 1, "warning": 2, "medium": 2, "high": 3, "critical": 4}.get(sev, 0)


def _iso(v):
    return v.isoformat() if hasattr(v, "isoformat") else v


def _row(obj, fields: list[str]) -> dict:
    return {f: _iso(getattr(obj, f)) for f in fields}


def persist_report(db: Session, incident: Incident) -> bool:
    """Write alert-reports/YYYY/MM/INC-xxxxxx/{alert,investigation,evidence}.json.

    The database is the source of truth; files are the portable report. A failure is
    recorded on the incident (persist_status=failed) and can be retried from the UI.
    """
    base = get_settings().reports_dir
    folder = os.path.join(base, f"{incident.opened_at:%Y}", f"{incident.opened_at:%m}", incident.code)
    alerts = db.scalars(select(Alert).where(Alert.incident_id == incident.id)).all()
    inv = db.scalar(select(Investigation).where(Investigation.incident_id == incident.id)
                    .order_by(Investigation.id.desc()))
    evidence = db.scalars(select(Evidence).where(Evidence.investigation_id == inv.id)).all() if inv else []
    recs = db.scalars(select(Recommendation).where(Recommendation.incident_id == incident.id)).all()
    docs = {
        "alert.json": {
            "incident": _row(incident, ["id", "title", "severity", "status", "server_id", "opened_at",
                                        "acknowledged_at", "acknowledged_by", "resolved_at", "resolved_by",
                                        "resolution_note"]) | {"code": incident.code},
            "alerts": [_row(a, ["id", "rule", "title", "description", "severity", "metric", "first_seen",
                                "last_seen", "occurrences", "status", "anomaly_id", "prediction_id"])
                       | {"code": a.code} for a in alerts],
        },
        "investigation.json": (_row(inv, ["id", "status", "root_cause", "root_cause_label", "confidence",
                                          "summary", "candidates", "affected", "steps", "started_at",
                                          "finished_at", "ml_used", "ml_note"])
                               | {"recommendations": [_row(r, ["rule_key", "issue", "action", "benefit", "risk",
                                                               "approval"]) for r in recs]}) if inv else {},
        "evidence.json": [_row(e, ["id", "kind", "key", "summary", "data", "ts"]) for e in evidence],
    }
    try:
        os.makedirs(folder, exist_ok=True)
        for name, content in docs.items():
            tmp = os.path.join(folder, name + ".tmp")
            with open(tmp, "w", encoding="utf-8") as fh:
                json.dump(content, fh, indent=2, default=str)
            os.replace(tmp, os.path.join(folder, name))
        incident.persist_status, incident.persist_error, incident.report_path = "ok", "", folder
        db.commit()
        return True
    except OSError as exc:
        incident.persist_status, incident.persist_error = "failed", str(exc)[:500]
        add_event(db, incident, "persist_failed", f"Saving the incident report failed: {exc}")
        notifier.notify(db, "critical", f"Incident report {incident.code} could not be saved",
                        "Open the incident and use Retry. The incident remains in the database.",
                        link=f"/incidents/{incident.id}")
        db.commit()
        log.error("report persistence failed for %s: %s", incident.code, exc)
        return False
