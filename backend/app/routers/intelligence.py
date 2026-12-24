from fastapi import APIRouter, Depends, HTTPException, Query, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
from ..models import Anomaly, Evidence, Incident, Investigation, Prediction, Recommendation, Server, User, utcnow
from ..schemas import ApprovalPatch, StatusPatch
from ..services import audit, incidents as incsvc
from .util import paginate, time_window, to_dict

router = APIRouter(prefix="/api", tags=["intelligence"])


def _names(db: Session) -> dict[int, str]:
    return {s.id: s.name for s in db.scalars(select(Server)).all()}


@router.get("/anomalies")
def list_anomalies(window=Depends(time_window), server_id: int | None = None, severity: str | None = None,
                   status: str | None = None, method: str | None = Query(None, pattern="^(baseline|ml)$"),
                   q: str | None = None, page: int = 1, size: int = 25,
                   db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    stmt = select(Anomaly).where(Anomaly.detected_at.between(start, end))
    if server_id:
        stmt = stmt.where(Anomaly.server_id == server_id)
    if severity:
        stmt = stmt.where(Anomaly.severity == severity)
    if status:
        stmt = stmt.where(Anomaly.status == status)
    if method == "ml":
        stmt = stmt.where(Anomaly.method.like("ML%"))
    elif method == "baseline":
        stmt = stmt.where(~Anomaly.method.like("ML%"))
    if q:
        stmt = stmt.where(Anomaly.metric.ilike(f"%{q}%"))
    names = _names(db)
    return paginate(db, stmt.order_by(Anomaly.detected_at.desc()), page, size,
                    lambda a: to_dict(a, {"server_name": names.get(a.server_id)}))


@router.patch("/anomalies/{anomaly_id}")
def update_anomaly(anomaly_id: int, body: StatusPatch, request: Request, db: Session = Depends(get_db),
                   admin: User = Depends(require_perm("incidents"))):
    a = db.get(Anomaly, anomaly_id)
    if not a:
        raise HTTPException(404, "Anomaly not found")
    if body.status not in ("open", "acknowledged", "dismissed"):
        raise HTTPException(422, "status must be open, acknowledged or dismissed")
    a.status = body.status
    audit.record(db, "anomaly_status", a.code, {"status": body.status}, user=admin, ip=client_ip(request))
    return to_dict(a)


@router.get("/predictions")
def list_predictions(window=Depends(time_window), server_id: int | None = None, risk: str | None = None,
                     method: str | None = None, status: str | None = "active", page: int = 1, size: int = 25,
                     db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    stmt = select(Prediction).where(Prediction.created_at.between(start, end))
    if server_id:
        stmt = stmt.where(Prediction.server_id == server_id)
    if risk:
        stmt = stmt.where(Prediction.risk_level == risk)
    if method:
        stmt = stmt.where(Prediction.method == method)
    if status and status != "all":
        stmt = stmt.where(Prediction.status == status)
    names = _names(db)
    return paginate(db, stmt.order_by(Prediction.created_at.desc()), page, size,
                    lambda p: to_dict(p, {"server_name": names.get(p.server_id),
                                          # never show a probability unless the model is calibrated
                                          "probability": p.probability if p.calibrated else None}))


@router.patch("/predictions/{pred_id}")
def update_prediction(pred_id: int, body: StatusPatch, request: Request, db: Session = Depends(get_db),
                      admin: User = Depends(require_perm("incidents"))):
    p = db.get(Prediction, pred_id)
    if not p:
        raise HTTPException(404, "Prediction not found")
    if body.status not in ("active", "dismissed", "expired"):
        raise HTTPException(422, "invalid status")
    p.status = body.status
    audit.record(db, "prediction_status", str(p.id), {"status": body.status}, user=admin, ip=client_ip(request))
    return to_dict(p)


@router.get("/investigations")
def list_investigations(window=Depends(time_window), confidence: str | None = None, page: int = 1, size: int = 25,
                        db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    stmt = select(Investigation).where(Investigation.started_at.between(start, end))
    if confidence:
        stmt = stmt.where(Investigation.confidence == confidence)
    names = _names(db)

    def ser(i: Investigation):
        inc = db.get(Incident, i.incident_id)
        return to_dict(i, {"incident_code": inc.code if inc else None, "incident_title": inc.title if inc else None,
                           "server_name": names.get(inc.server_id) if inc else None,
                           "is_demo": inc.is_demo if inc else False, "incident_status": inc.status if inc else None})
    return paginate(db, stmt.order_by(Investigation.started_at.desc()), page, size, ser)


@router.get("/investigations/{inv_id}")
def get_investigation(inv_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    inv = db.get(Investigation, inv_id)
    if not inv:
        raise HTTPException(404, "Investigation not found")
    inc = db.get(Incident, inv.incident_id)
    ev = db.scalars(select(Evidence).where(Evidence.investigation_id == inv.id).order_by(Evidence.ts)).all()
    recs = db.scalars(select(Recommendation).where(Recommendation.investigation_id == inv.id)).all()
    return to_dict(inv, {"incident": to_dict(inc) if inc else None, "evidence": [to_dict(e) for e in ev],
                         "recommendations": [to_dict(r) for r in recs]})


@router.get("/recommendations")
def list_recommendations(approval: str | None = None, page: int = 1, size: int = 25,
                         db: Session = Depends(get_db), _: User = Depends(current_user)):
    stmt = select(Recommendation)
    if approval:
        stmt = stmt.where(Recommendation.approval == approval)

    def ser(r: Recommendation):
        inc = db.get(Incident, r.incident_id) if r.incident_id else None
        return to_dict(r, {"incident_code": inc.code if inc else None, "incident_title": inc.title if inc else None})
    return paginate(db, stmt.order_by(Recommendation.created_at.desc()), page, size, ser)


@router.patch("/recommendations/{rec_id}")
def decide_recommendation(rec_id: int, body: ApprovalPatch, request: Request, db: Session = Depends(get_db),
                          admin: User = Depends(require_perm("incidents"))):
    r = db.get(Recommendation, rec_id)
    if not r:
        raise HTTPException(404, "Recommendation not found")
    r.approval, r.decided_by, r.decided_at = body.approval, admin.username, utcnow()
    if r.incident_id:
        inc = db.get(Incident, r.incident_id)
        if inc:
            incsvc.add_event(db, inc, "recommendation", f"Recommendation '{r.issue}' marked {body.approval}", admin.username)
    audit.record(db, "recommendation_decision", str(r.id), {"approval": body.approval}, user=admin, ip=client_ip(request))
    return to_dict(r)
