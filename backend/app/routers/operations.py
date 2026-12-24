from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
from ..models import (Alert, Incident, IncidentEvent, InfraEvent, Investigation, Notification, Recommendation,
                      Server, User, utcnow)
from ..schemas import IncidentAction
from ..services import audit, incidents as incsvc, monitor
from .util import paginate, time_window, to_dict

router = APIRouter(prefix="/api", tags=["operations"])


def _names(db):
    return {s.id: s.name for s in db.scalars(select(Server)).all()}


@router.get("/alerts")
def list_alerts(window=Depends(time_window), severity: str | None = None, status: str | None = None,
                server_id: int | None = None, q: str | None = None, page: int = 1, size: int = 25,
                db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    stmt = select(Alert).where(Alert.last_seen >= start, Alert.first_seen <= end)
    if severity:
        stmt = stmt.where(Alert.severity == severity)
    if status == "active":
        stmt = stmt.where(Alert.status != "resolved", Alert.cleared_at.is_(None))
    elif status:
        stmt = stmt.where(Alert.status == status)
    if server_id:
        stmt = stmt.where(Alert.server_id == server_id)
    if q:
        stmt = stmt.where(Alert.title.ilike(f"%{q}%"))
    names = _names(db)
    return paginate(db, stmt.order_by(Alert.last_seen.desc()), page, size,
                    lambda a: to_dict(a, {"server_name": names.get(a.server_id),
                                          "incident_code": f"INC-{a.incident_id:06d}" if a.incident_id else None}))


@router.post("/alerts/{alert_id}/{action}")
def alert_action(alert_id: int, action: str, request: Request, db: Session = Depends(get_db),
                 admin: User = Depends(require_perm("incidents"))):
    a = db.get(Alert, alert_id)
    if not a:
        raise HTTPException(404, "Alert not found")
    if action not in ("acknowledge", "resolve"):
        raise HTTPException(404, "Unknown action")
    a.status = "acknowledged" if action == "acknowledge" else "resolved"
    audit.record(db, f"alert_{action}", a.code, user=admin, ip=client_ip(request))
    return to_dict(a)


@router.get("/incidents")
def list_incidents(window=Depends(time_window), status: str | None = None, severity: str | None = None,
                   q: str | None = None, page: int = 1, size: int = 25,
                   db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    stmt = select(Incident)
    if status == "open":
        stmt = stmt.where(Incident.status != "resolved")
    else:
        stmt = stmt.where(Incident.opened_at.between(start, end))
        if status:
            stmt = stmt.where(Incident.status == status)
    if severity:
        stmt = stmt.where(Incident.severity == severity)
    if q:
        stmt = stmt.where(Incident.title.ilike(f"%{q}%"))
    names = _names(db)

    def ser(i):
        inv = db.scalar(select(Investigation).where(Investigation.incident_id == i.id).order_by(Investigation.id.desc()))
        return to_dict(i, {"server_name": names.get(i.server_id), "status_label": incsvc.STATUS_LABEL.get(i.status),
                           "root_cause": inv.root_cause_label if inv else None,
                           "confidence": inv.confidence if inv else None,
                           "alert_count": db.query(Alert).filter(Alert.incident_id == i.id).count()})
    return paginate(db, stmt.order_by(Incident.opened_at.desc()), page, size, ser)


@router.get("/incidents/{incident_id}")
def get_incident(incident_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    i = db.get(Incident, incident_id)
    if not i:
        raise HTTPException(404, "Incident not found")
    names = _names(db)
    alerts = db.scalars(select(Alert).where(Alert.incident_id == i.id).order_by(Alert.first_seen)).all()
    events = db.scalars(select(IncidentEvent).where(IncidentEvent.incident_id == i.id).order_by(IncidentEvent.ts)).all()
    invs = db.scalars(select(Investigation).where(Investigation.incident_id == i.id).order_by(Investigation.id.desc())).all()
    recs = db.scalars(select(Recommendation).where(Recommendation.incident_id == i.id)).all()
    return to_dict(i, {"server_name": names.get(i.server_id), "status_label": incsvc.STATUS_LABEL.get(i.status),
                       "alerts": [to_dict(a) for a in alerts], "events": [to_dict(e) for e in events],
                       "investigations": [to_dict(v) for v in invs], "recommendations": [to_dict(r) for r in recs]})


@router.post("/incidents/{incident_id}/{action}")
def incident_action(incident_id: int, action: str, request: Request, body: IncidentAction | None = None,
                    db: Session = Depends(get_db), admin: User = Depends(require_perm("incidents"))):
    i = db.get(Incident, incident_id)
    if not i:
        raise HTTPException(404, "Incident not found")
    note = body.note if body else ""
    now = utcnow()
    if action == "acknowledge":
        i.acknowledged_at, i.acknowledged_by = now, admin.username
        for a in db.scalars(select(Alert).where(Alert.incident_id == i.id, Alert.status == "open")).all():
            a.status = "acknowledged"
        msg = "Incident acknowledged"
    elif action == "confirm":
        inv = db.scalar(select(Investigation).where(Investigation.incident_id == i.id).order_by(Investigation.id.desc()))
        if not inv or not inv.root_cause:
            raise HTTPException(400, "There is no identified cause to confirm. Run an investigation first.")
        inv.confidence = "confirmed"
        inv.diagnosis_status = "identified"
        i.status = "confirmed"
        msg = f"Root cause '{inv.root_cause_label}' confirmed by administrator"
    elif action == "resolve":
        i.status, i.resolved_at, i.resolved_by, i.resolution_note = "resolved", now, admin.username, note
        for a in db.scalars(select(Alert).where(Alert.incident_id == i.id, Alert.status != "resolved")).all():
            a.status = "resolved"
        for inv in db.scalars(select(Investigation).where(Investigation.incident_id == i.id)).all():
            inv.diagnosis_status = "resolved"
        msg = "Incident resolved" + (f": {note}" if note else "")
    elif action == "reopen":
        i.status, i.resolved_at = "unresolved", None
        for inv in db.scalars(select(Investigation).where(Investigation.incident_id == i.id,
                                                          Investigation.diagnosis_status == "resolved")).all():
            inv.diagnosis_status = "identified" if inv.confidence in ("probable", "confirmed") else "unconfirmed"
        msg = "Incident reopened"
    elif action == "investigate":
        audit.record(db, "investigation_requested", i.code, user=admin, ip=client_ip(request))
        monitor.investigate_async(i.id)
        return {"ok": True, "message": "Investigation started"}
    elif action == "retry-persist":
        ok = incsvc.persist_report(db, i)
        audit.record(db, "incident_persist_retry", i.code, {"ok": ok}, user=admin, ip=client_ip(request))
        if not ok:
            raise HTTPException(500, f"Saving the report failed again: {i.persist_error}")
        return {"ok": True, "report_path": i.report_path}
    else:
        raise HTTPException(404, "Unknown action")
    incsvc.add_event(db, i, action, msg, admin.username)
    audit.record(db, f"incident_{action}", i.code, {"note": note} if note else {}, user=admin, ip=client_ip(request))
    incsvc.persist_report(db, i)
    return to_dict(i, {"status_label": incsvc.STATUS_LABEL.get(i.status)})


@router.get("/timeline")
def timeline(window=Depends(time_window), incident_id: int | None = None, limit: int = 200,
             db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    names = _names(db)
    stmt = select(IncidentEvent).where(IncidentEvent.ts.between(start, end))
    if incident_id:
        stmt = stmt.where(IncidentEvent.incident_id == incident_id)
    items = []
    for e in db.scalars(stmt.order_by(IncidentEvent.ts.desc()).limit(limit)).all():
        inc = db.get(Incident, e.incident_id)
        items.append({"ts": e.ts.isoformat(), "type": "incident", "kind": e.kind, "message": e.message, "actor": e.actor,
                      "incident_id": e.incident_id, "incident_code": inc.code if inc else None,
                      "severity": inc.severity if inc else None, "server_name": names.get(inc.server_id) if inc else None,
                      "is_demo": inc.is_demo if inc else False})
    if not incident_id:
        for e in db.scalars(select(InfraEvent).where(InfraEvent.ts.between(start, end))
                            .order_by(InfraEvent.ts.desc()).limit(limit)).all():
            items.append({"ts": e.ts.isoformat(), "type": "infrastructure", "kind": e.kind, "message": e.message,
                          "actor": "system", "server_name": names.get(e.server_id), "incident_id": None})
    items.sort(key=lambda x: x["ts"], reverse=True)
    return items[:limit]


@router.get("/notifications")
def list_notifications(unread: bool = False, page: int = 1, size: int = 25, level: str | None = None,
                       db: Session = Depends(get_db), _: User = Depends(current_user)):
    stmt = select(Notification)
    if unread:
        stmt = stmt.where(Notification.read.is_(False))
    if level:
        stmt = stmt.where(Notification.level == level)
    res = paginate(db, stmt.order_by(Notification.ts.desc()), page, size, to_dict)
    res["unread"] = db.query(Notification).filter(Notification.read.is_(False)).count()
    return res


@router.post("/notifications/read-all")
def read_all(db: Session = Depends(get_db), _: User = Depends(current_user)):
    db.query(Notification).filter(Notification.read.is_(False)).update({"read": True})
    db.commit()
    return {"ok": True}


@router.post("/notifications/{nid}/read")
def read_one(nid: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    n = db.get(Notification, nid)
    if not n:
        raise HTTPException(404, "Notification not found")
    n.read = True
    db.commit()
    return {"ok": True}
