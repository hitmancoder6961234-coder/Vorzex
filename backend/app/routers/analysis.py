"""AI Diagnosis API (/api/analysis, also /api/v1/analysis): structured diagnoses built from investigations."""
from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
from ..models import Anomaly, Evidence, Incident, Investigation, Recommendation, Server, User
from ..schemas import AnalyzeIn, DiagnosisStatusIn
from ..services import audit, diagnosis, incidents, monitor
from .util import paginate, to_dict

router = APIRouter(prefix="/api/analysis", tags=["analysis"])


def _brief(db: Session, inv: Investigation) -> dict:
    inc = db.get(Incident, inv.incident_id)
    srv = db.get(Server, inc.server_id) if inc and inc.server_id else None
    d = inv.diagnosis or {}
    return {"id": inv.id, "code": inv.code, "status": inv.status, "diagnosis_status": inv.diagnosis_status,
            "confidence": inv.confidence, "root_cause_label": inv.root_cause_label, "summary": inv.summary,
            "started_at": inv.started_at.isoformat() if inv.started_at else None,
            "finished_at": inv.finished_at.isoformat() if inv.finished_at else None,
            "incident": {"id": inc.id, "code": inc.code, "title": inc.title, "severity": inc.severity,
                         "status": inc.status, "is_demo": inc.is_demo} if inc else None,
            "server": {"id": srv.id, "name": srv.name} if srv else None,
            "narrative": d.get("narrative", ""), "unknowns": len(d.get("unknowns", []))}


def _latest_per_incident(db: Session):
    """One row per incident: its most recent investigation."""
    latest = select(func.max(Investigation.id)).group_by(Investigation.incident_id)
    return select(Investigation).where(Investigation.id.in_(latest))


@router.get("")
def list_diagnoses(status: str | None = None, server_id: int | None = None, page: int = 1, size: int = 20,
                   db: Session = Depends(get_db), _: User = Depends(current_user)):
    base = _latest_per_incident(db)
    rows = db.scalars(base).all()
    summary = {s: sum(1 for r in rows if r.diagnosis_status == s) for s in diagnosis.STATUSES}
    sev: dict[str, int] = {}
    for r in rows:
        inc = db.get(Incident, r.incident_id)
        if inc:
            sev[inc.severity] = sev.get(inc.severity, 0) + 1
    summary.update(total=len(rows), by_severity=sev,
                   open_anomalies=db.scalar(select(func.count()).select_from(Anomaly).where(Anomaly.status == "open")) or 0)
    stmt = base
    if status:
        stmt = stmt.where(Investigation.diagnosis_status == status)
    if server_id:
        stmt = stmt.join(Incident, Incident.id == Investigation.incident_id).where(Incident.server_id == server_id)
    out = paginate(db, stmt.order_by(Investigation.started_at.desc()), page, size, lambda i: _brief(db, i))
    out["summary"] = summary
    out["explainer"] = diagnosis.explainer_status(db)
    return out


@router.get("/servers/{server_id}")
def server_diagnoses(server_id: int, db: Session = Depends(get_db), user: User = Depends(current_user)):
    if not db.get(Server, server_id):
        raise HTTPException(404, "Server not found")
    return list_diagnoses(server_id=server_id, db=db, _=user)


def _inv(db: Session, inv_id: int) -> Investigation:
    inv = db.get(Investigation, inv_id)
    if not inv:
        raise HTTPException(404, "Diagnosis not found")
    return inv


@router.get("/{inv_id}")
def get_diagnosis(inv_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    inv = _inv(db, inv_id)
    d = diagnosis.ensure(db, inv)
    return {**_brief(db, inv), "diagnosis": d, "steps": inv.steps, "ml_note": inv.ml_note}


@router.get("/{inv_id}/evidence")
def get_evidence(inv_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    inv = _inv(db, inv_id)
    return [to_dict(e) for e in db.scalars(select(Evidence).where(Evidence.investigation_id == inv.id)
                                            .order_by(Evidence.ts)).all()]


@router.get("/{inv_id}/recommendations")
def get_recommendations(inv_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    inv = _inv(db, inv_id)
    return [to_dict(r) for r in db.scalars(select(Recommendation).where(Recommendation.investigation_id == inv.id)).all()]


@router.patch("/{inv_id}/status")
def set_status(inv_id: int, body: DiagnosisStatusIn, request: Request, db: Session = Depends(get_db),
               user: User = Depends(require_perm("incidents"))):
    inv = _inv(db, inv_id)
    old = inv.diagnosis_status
    inv.diagnosis_status = body.status
    inc = db.get(Incident, inv.incident_id)
    if inc:
        incidents.add_event(db, inc, "diagnosis_status", f"Diagnosis {inv.code}: {old} -> {body.status}"
                            + (f" ({body.note})" if body.note else ""), actor=user.username)
    audit.record(db, "diagnosis_status_changed", inv.code, {"from": old, "to": body.status, "note": body.note},
                 user=user, ip=client_ip(request))
    return _brief(db, inv)


@router.post("/analyze", status_code=202)
def analyze(body: AnalyzeIn, request: Request, db: Session = Depends(get_db),
            user: User = Depends(require_perm("incidents"))):
    """Run a fresh investigation for an incident (in the background)."""
    inc = db.get(Incident, body.incident_id)
    if not inc:
        raise HTTPException(404, "Incident not found")
    audit.record(db, "analysis_requested", inc.code, user=user, ip=client_ip(request))
    monitor.investigate_async(inc.id)
    return {"ok": True, "incident_id": inc.id}
