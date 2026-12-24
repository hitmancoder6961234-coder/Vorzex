"""Global search used by the search palette: servers, services, incidents, alerts and investigations.

Accepts free text (matched case-insensitively against names, titles and root causes) and record
codes such as "INC-000012", "inc12", "ALT-3" or "INV 7".
"""
import re

from fastapi import APIRouter, Depends, Query
from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import current_user
from ..models import Alert, Incident, Investigation, Server, Service, User

router = APIRouter(prefix="/api", tags=["search"])
CODE = re.compile(r"^\s*(inc|alt|inv)[\s\-_#]*0*(\d{1,9})\s*$", re.I)


def _like(q: str) -> str:
    return "%" + q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_") + "%"


@router.get("/search")
def search(q: str = Query(min_length=1, max_length=100), limit: int = Query(5, ge=1, le=10),
           db: Session = Depends(get_db), _: User = Depends(current_user)):
    q = q.strip()
    out: dict[str, list] = {"servers": [], "services": [], "incidents": [], "alerts": [], "investigations": []}
    if not q:
        return out

    m = CODE.match(q)
    if m:  # exact record code
        kind, rid = m.group(1).lower(), int(m.group(2))
        model = {"inc": Incident, "alt": Alert, "inv": Investigation}[kind]
        row = db.get(model, rid)
        if row is not None:
            out[{"inc": "incidents", "alt": "alerts", "inv": "investigations"}[kind]].append(_item(row, db))
        return out

    like = _like(q)
    queries = {
        "servers": select(Server).where(or_(Server.name.ilike(like, escape="\\"), Server.hostname.ilike(like, escape="\\"),
                                            Server.exporter_target.ilike(like, escape="\\"))).order_by(Server.name),
        "services": select(Service).where(Service.name.ilike(like, escape="\\")).order_by(Service.name),
        "incidents": select(Incident).where(Incident.title.ilike(like, escape="\\")).order_by(Incident.opened_at.desc()),
        "alerts": select(Alert).where(or_(Alert.title.ilike(like, escape="\\"), Alert.rule.ilike(like, escape="\\")))
        .order_by(Alert.last_seen.desc()),
        "investigations": select(Investigation).where(or_(Investigation.root_cause_label.ilike(like, escape="\\"),
                                                          Investigation.summary.ilike(like, escape="\\")))
        .order_by(Investigation.started_at.desc()),
    }
    for key, stmt in queries.items():
        out[key] = [_item(r, db) for r in db.scalars(stmt.limit(limit)).all()]
    return out


def _item(r, db: Session) -> dict:
    if isinstance(r, Server):
        return {"id": r.id, "title": r.name, "subtitle": r.exporter_target or r.hostname, "status": r.status,
                "url": f"/servers/{r.id}", "is_demo": r.is_demo}
    if isinstance(r, Service):
        return {"id": r.id, "title": r.name, "subtitle": r.kind.capitalize() + (f" · {r.server.name}" if r.server else ""),
                "status": r.status, "url": f"/servers/{r.server_id}" if r.server_id else "/dependencies", "is_demo": r.is_demo}
    if isinstance(r, Incident):
        return {"id": r.id, "code": r.code, "title": r.title, "subtitle": r.severity.capitalize(), "status": r.status,
                "url": f"/incidents/{r.id}", "is_demo": r.is_demo}
    if isinstance(r, Alert):
        return {"id": r.id, "code": r.code, "title": r.title, "subtitle": r.severity.capitalize(),
                "status": "resolved" if r.cleared_at and r.status != "open" else r.status,
                "url": f"/incidents/{r.incident_id}" if r.incident_id else "/incidents?tab=alerts", "is_demo": r.is_demo}
    inc = db.get(Incident, r.incident_id)
    return {"id": r.id, "code": r.code, "title": r.root_cause_label or "Investigation in progress",
            "subtitle": f"{r.confidence.capitalize()} · {inc.code}" if inc else r.confidence.capitalize(), "status": r.status,
            "url": f"/rca/{r.id}", "is_demo": bool(inc and inc.is_demo)}
