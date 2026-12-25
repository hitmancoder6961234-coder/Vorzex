from datetime import timedelta

from fastapi import APIRouter, Depends
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import current_user
from ..models import (Alert, Anomaly, Incident, Investigation, MetricSample, Prediction, Recommendation, Server, User)
from ..services import ml_client
from .servers import bucketize
from .util import time_window, to_dict

router = APIRouter(prefix="/api/dashboard", tags=["dashboard"])
FIELDS = ["cpu_pct", "mem_pct", "disk_pct", "net_in_bps", "net_out_bps", "resp_ms", "err_rate", "availability"]


@router.get("")
def dashboard(window=Depends(time_window), db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    servers = db.scalars(select(Server).order_by(Server.name)).all()
    names = {s.id: s.name for s in servers}
    by_status = {k: sum(1 for s in servers if s.status == k) for k in ("healthy", "warning", "critical", "offline", "unknown")}
    active_alerts = db.scalars(select(Alert).where(Alert.status != "resolved", Alert.cleared_at.is_(None))).all()
    open_incidents = db.scalar(select(func.count()).select_from(Incident).where(Incident.status != "resolved"))
    risks = db.scalars(select(Prediction).where(Prediction.status == "active")).all()
    cfg = ml_client.get_config(db)

    # fleet series: per-server lines for the primary charts (max 8 servers), averaged buckets
    series = {}
    for s in servers[:8]:
        rows = db.scalars(select(MetricSample).where(MetricSample.server_id == s.id, MetricSample.ts.between(start, end))
                          .order_by(MetricSample.ts)).all()
        series[s.id] = bucketize(rows, FIELDS, start, end, points=120)

    def recent(model, ts_col, n=6, **filters):
        stmt = select(model).where(ts_col.between(start - timedelta(days=30), end))
        for k, v in filters.items():
            stmt = stmt.where(getattr(model, k) == v)
        return db.scalars(stmt.order_by(ts_col.desc()).limit(n)).all()

    # the "needs attention" list at the top of the dashboard: open incidents, serious alerts not yet part of an
    # incident, and servers that are not healthy - most severe first
    rank = {"critical": 0, "high": 1, "warning": 2, "medium": 2, "low": 3, "info": 4, "offline": 0}
    attention = []
    covered_servers = set()
    for i in db.scalars(select(Incident).where(Incident.status != "resolved").order_by(Incident.opened_at.desc()).limit(20)).all():
        attention.append({"kind": "incident", "id": i.id, "code": f"INC-{i.id:06d}", "title": i.title, "severity": i.severity,
                          "server_id": i.server_id, "server_name": names.get(i.server_id), "since": i.opened_at.isoformat(),
                          "status": i.status, "is_demo": i.is_demo, "url": f"/incidents/{i.id}"})
        covered_servers.add(i.server_id)
    for a in active_alerts:
        if a.incident_id is None and a.severity in ("critical", "high"):
            attention.append({"kind": "alert", "id": a.id, "title": a.title, "severity": a.severity, "server_id": a.server_id,
                              "server_name": names.get(a.server_id), "since": a.first_seen.isoformat(), "status": a.status,
                              "is_demo": a.is_demo, "url": "/incidents?tab=alerts"})
            covered_servers.add(a.server_id)
    for sv in servers:
        if sv.status in ("offline", "critical", "warning") and sv.id not in covered_servers:
            attention.append({"kind": "server", "id": sv.id, "title": f"{sv.name} is {sv.status}",
                              "detail": sv.status_reason, "severity": "critical" if sv.status in ("offline", "critical") else "medium",
                              "server_id": sv.id, "server_name": sv.name,
                              "since": (sv.last_seen or sv.created_at).isoformat(), "status": sv.status,
                              "is_demo": sv.is_demo, "url": f"/servers/{sv.id}"})
    attention.sort(key=lambda x: (rank.get(x["severity"], 5), x["since"]))
    alerts_by_server: dict[int, int] = {}
    for a in active_alerts:
        if a.server_id:
            alerts_by_server[a.server_id] = alerts_by_server.get(a.server_id, 0) + 1

    latest_by_server = {}
    for s in servers:
        latest = db.scalar(select(MetricSample).where(MetricSample.server_id == s.id).order_by(MetricSample.ts.desc()).limit(1))
        latest_by_server[s.id] = latest
    return {
        "window": {"start": start.isoformat(), "end": end.isoformat()},
        "cards": {
            "total_servers": len(servers), "healthy": by_status["healthy"], "warning": by_status["warning"],
            "critical": by_status["critical"], "offline": by_status["offline"], "unknown": by_status["unknown"],
            "attention": by_status["warning"] + by_status["critical"] + by_status["offline"],
            "active_alerts": len(active_alerts),
            "critical_alerts": sum(1 for a in active_alerts if a.severity == "critical"),
            "open_incidents": open_incidents,
            "risk_high": sum(1 for p in risks if p.risk_level == "high"),
            "risk_medium": sum(1 for p in risks if p.risk_level == "medium"),
            "ml_status": cfg.status, "ml_connected": cfg.connected,
            "ml_last_ok": cfg.last_ok_at.isoformat() if cfg.last_ok_at else None,
            "ml_latency_ms": cfg.last_latency_ms,
            "demo_present": any(s.is_demo for s in servers),
        },
        "servers": [to_dict(s, {"latest": to_dict(latest_by_server[s.id]) if latest_by_server[s.id] else None,
                                "active_alerts": alerts_by_server.get(s.id, 0)})
                    for s in servers],
        "events": [{"ts": a.first_seen.isoformat(), "severity": a.severity, "title": a.title, "server_name": names.get(a.server_id)}
                   for a in db.scalars(select(Alert).where(Alert.first_seen.between(start, end))
                                       .order_by(Alert.first_seen.desc()).limit(200)).all()],
        "attention": attention[:10],
        "attention_total": len(attention),
        "series": [{"server_id": sid, "server_name": names[sid], "is_demo": next(x.is_demo for x in servers if x.id == sid),
                    "points": pts} for sid, pts in series.items()],
        "recent_alerts": [to_dict(a, {"server_name": names.get(a.server_id)}) for a in recent(Alert, Alert.last_seen)],
        "recent_anomalies": [to_dict(a, {"server_name": names.get(a.server_id)}) for a in recent(Anomaly, Anomaly.detected_at)],
        "predictions": [to_dict(p, {"server_name": names.get(p.server_id), "probability": p.probability if p.calibrated else None})
                        for p in recent(Prediction, Prediction.created_at, status="active")],
        "investigations": [to_dict(i, {"incident_code": f"INC-{i.incident_id:06d}"})
                           for i in recent(Investigation, Investigation.started_at, n=5)],
        "recommendations": [to_dict(r) for r in recent(Recommendation, Recommendation.created_at, n=5, approval="pending")],
    }
