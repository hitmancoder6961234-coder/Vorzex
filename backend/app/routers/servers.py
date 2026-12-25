from datetime import datetime

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
from ..models import (Alert, Anomaly, InfraEvent, MetricSample, Prediction, ProcessSnapshot, Server, Service, User,
                      utcnow)
from ..schemas import ServerIn, ServerPatch
from ..services import agent, audit, prometheus, settings_store
from ..services import server_report as server_report_svc
from .util import time_window, to_dict

router = APIRouter(prefix="/api/servers", tags=["servers"])

SERIES_FIELDS = ["cpu_pct", "load1", "load5", "load15", "procs", "mem_pct", "mem_used", "mem_total", "swap_pct",
                 "disk_pct", "disk_used", "disk_total", "disk_read_bps", "disk_write_bps", "net_in_bps",
                 "net_out_bps", "net_err_ps", "tcp_conns", "resp_ms", "req_count", "err_rate", "availability",
                 "uptime_s", "mem_avail", "iowait_pct", "temp_c", "net_drop_ps"]


def server_out(db: Session, s: Server) -> dict:
    latest = db.scalar(select(MetricSample).where(MetricSample.server_id == s.id).order_by(MetricSample.ts.desc()).limit(1))
    open_alerts = db.scalar(select(func.count()).select_from(Alert).where(Alert.server_id == s.id, Alert.status == "open",
                                                                          Alert.cleared_at.is_(None)))
    interval = s.monitoring_interval_s or settings_store.get(db, "monitoring_interval_s")
    return to_dict(s, {
        "effective_interval_s": interval, "uses_default_interval": s.monitoring_interval_s is None,
        "open_alerts": open_alerts, "service_count": len(s.services),
        "latest": to_dict(latest) if latest else None,
    })


@router.get("")
def list_servers(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return [server_out(db, s) for s in db.scalars(select(Server).order_by(Server.is_demo, Server.name)).all()]


@router.post("", status_code=201)
def create_server(body: ServerIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("servers"))):
    if db.scalar(select(Server).where(Server.name == body.name)):
        raise HTTPException(409, "A server with this name already exists")
    if body.exporter_target and db.scalar(select(Server).where(Server.exporter_target == body.exporter_target)):
        raise HTTPException(409, "This exporter target is already registered")
    data = body.model_dump()
    if body.source == "agent":
        data["exporter_target"] = ""
    s = Server(**data)
    token = None
    if body.source == "agent":
        token = agent.issue_token(s)
        s.agent_status, s.status_reason = "pending_setup", "Waiting for the agent to connect"
    db.add(s)
    db.flush()
    db.add(InfraEvent(server_id=s.id, kind="server_registered", message=f"Server {s.name} registered by {admin.username}"))
    audit.record(db, "server_registered", s.name, {**data, "agent_token": "issued" if token else None},
                 user=admin, ip=client_ip(request))
    prometheus.write_targets(db)
    out = server_out(db, s)
    if token:
        out["agent_token"] = token          # shown once; only its hash is stored
        out["setup"] = agent.setup_instructions(s, str(request.base_url))
    return out


@router.get("/{server_id}")
def get_server(server_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    out = server_out(db, s)
    out["services"] = [to_dict(x) for x in s.services]
    out["recent_events"] = [to_dict(e) for e in db.scalars(select(InfraEvent).where(InfraEvent.server_id == s.id)
                                                           .order_by(InfraEvent.ts.desc()).limit(20)).all()]
    out["open_anomalies"] = db.scalar(select(func.count()).select_from(Anomaly).where(Anomaly.server_id == s.id,
                                                                                     Anomaly.status == "open"))
    out["active_predictions"] = db.scalar(select(func.count()).select_from(Prediction).where(
        Prediction.server_id == s.id, Prediction.status == "active"))
    return out


@router.patch("/{server_id}")
def update_server(server_id: int, body: ServerPatch, request: Request, db: Session = Depends(get_db),
                  admin: User = Depends(require_perm("servers"))):
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    changes = body.model_dump(exclude_unset=True, exclude={"use_default_interval"})
    if body.use_default_interval:
        changes["monitoring_interval_s"] = None
    if "name" in changes and changes["name"] != s.name and db.scalar(select(Server).where(Server.name == changes["name"])):
        raise HTTPException(409, "A server with this name already exists")
    old_interval = s.monitoring_interval_s
    for k, v in changes.items():
        setattr(s, k, v)
    db.add(InfraEvent(server_id=s.id, kind="config_change", message=f"Server configuration changed: {', '.join(changes)}"))
    action = "monitoring_interval_changed" if "monitoring_interval_s" in changes and old_interval != s.monitoring_interval_s \
        else "server_updated"
    audit.record(db, action, s.name, changes, user=admin, ip=client_ip(request))
    prometheus.write_targets(db)
    return server_out(db, s)


def _agent_server(db: Session, server_id: int) -> Server:
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    if s.source != "agent":
        raise HTTPException(400, "This server is monitored through Prometheus, not the Vorzex agent")
    return s


@router.get("/{server_id}/agent-setup")
def agent_setup(server_id: int, request: Request, db: Session = Depends(get_db), _: User = Depends(require_perm("servers"))):
    return agent.setup_instructions(_agent_server(db, server_id), str(request.base_url))


@router.post("/{server_id}/agent-token")
def rotate_agent_token(server_id: int, request: Request, db: Session = Depends(get_db),
                       admin: User = Depends(require_perm("servers"))):
    """New token for this server. The old one stops working immediately."""
    s = _agent_server(db, server_id)
    token = agent.issue_token(s)
    if s.agent_status in ("revoked", "auth_failed", ""):
        s.agent_status = "pending_setup" if not s.first_contact_at else "offline"
    db.add(InfraEvent(server_id=s.id, kind="agent_token", message=f"Agent token replaced by {admin.username}"))
    audit.record(db, "agent_token_rotated", s.name, {"hint": s.agent_token_hint}, user=admin, ip=client_ip(request))
    return {"agent_token": token, "setup": agent.setup_instructions(s, str(request.base_url))}


@router.delete("/{server_id}/agent-token")
def revoke_agent_token(server_id: int, request: Request, db: Session = Depends(get_db),
                       admin: User = Depends(require_perm("servers"))):
    s = _agent_server(db, server_id)
    s.agent_token_hash, s.agent_token_hint, s.agent_status = "", "", "revoked"
    s.status, s.status_reason = "unknown", "Agent token revoked - create a new token to reconnect"
    db.add(InfraEvent(server_id=s.id, kind="agent_token", message=f"Agent token revoked by {admin.username}"))
    audit.record(db, "agent_token_revoked", s.name, user=admin, ip=client_ip(request))
    return server_out(db, s)


@router.get("/{server_id}/processes")
def server_processes(server_id: int, at: datetime | None = None, db: Session = Depends(get_db),
                     _: User = Depends(current_user)):
    """Busiest processes from the latest agent report (or the report closest before `at`)."""
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    stmt = select(ProcessSnapshot).where(ProcessSnapshot.server_id == s.id)
    if at:
        stmt = stmt.where(ProcessSnapshot.ts <= at)
    snap = db.scalar(stmt.order_by(ProcessSnapshot.ts.desc()).limit(1))
    return {"server_id": s.id, "supported": s.source == "agent", "snapshot": to_dict(snap) if snap else None}


@router.delete("/{server_id}")
def delete_server(server_id: int, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("servers"))):
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    name = s.name
    db.delete(s)
    audit.record(db, "server_removed", name, user=admin, ip=client_ip(request))
    prometheus.write_targets(db)
    return {"ok": True}


def bucketize(rows: list[MetricSample], fields: list[str], start: datetime, end: datetime, points: int = 240) -> list[dict]:
    if not rows:
        return []
    span = (end - start).total_seconds()
    width = max(span / points, 60)
    buckets: dict[int, list[MetricSample]] = {}
    for r in rows:
        buckets.setdefault(int((r.ts - start).total_seconds() // width), []).append(r)
    out = []
    for idx in sorted(buckets):
        group = buckets[idx]
        item = {"ts": group[-1].ts.isoformat()}
        for f in fields:
            vals = [getattr(g, f) for g in group if getattr(g, f) is not None]
            item[f] = round(sum(vals) / len(vals), 3) if vals else None
        out.append(item)
    return out


@router.get("/{server_id}/metrics")
def server_metrics(server_id: int, window=Depends(time_window), fields: str | None = None,
                   db: Session = Depends(get_db), _: User = Depends(current_user)):
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    start, end = window
    wanted = [f for f in (fields.split(",") if fields else SERIES_FIELDS) if f in SERIES_FIELDS]
    rows = db.scalars(select(MetricSample).where(MetricSample.server_id == s.id, MetricSample.ts.between(start, end))
                      .order_by(MetricSample.ts)).all()
    anomalies = db.scalars(select(Anomaly).where(Anomaly.server_id == s.id, Anomaly.detected_at.between(start, end))).all()
    return {"server_id": s.id, "is_demo": s.is_demo, "start": start.isoformat(), "end": end.isoformat(),
            "points": bucketize(rows, wanted, start, end), "raw_count": len(rows),
            "anomalies": [{"ts": a.detected_at.isoformat(), "metric": a.metric, "severity": a.severity,
                           "observed": a.observed, "code": a.code} for a in anomalies],
            "events": [{"ts": a.first_seen.isoformat(), "severity": a.severity, "title": a.title, "rule": a.rule}
                       for a in db.scalars(select(Alert).where(Alert.server_id == s.id, Alert.first_seen.between(start, end))
                                           .order_by(Alert.first_seen.desc()).limit(200)).all()]}


def _report_server(db: Session, server_id: int) -> Server:
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    return s


@router.get("/{server_id}/report")
def server_report(server_id: int, window=Depends(time_window), db: Session = Depends(get_db),
                  _: User = Depends(current_user)):
    """Everything about one server for a period: uptime, resource use, outages, incidents, alerts, programs."""
    return server_report_svc.build(db, _report_server(db, server_id), *window)


@router.get("/{server_id}/report.pdf")
def server_report_pdf(server_id: int, window=Depends(time_window), tz: str = "UTC", db: Session = Depends(get_db),
                      user: User = Depends(current_user)):
    s = _report_server(db, server_id)
    data = server_report_svc.build(db, s, *window)
    body = server_report_svc.pdf(data, tz_name=tz[:64])
    start, end = window
    safe = "".join(c if c.isalnum() or c in "-_." else "-" for c in s.name)
    name = f"vorzex-{safe}-{start:%Y%m%d-%H%M}-{end:%Y%m%d-%H%M}.pdf"
    return Response(body, media_type="application/pdf",
                    headers={"Content-Disposition": f'attachment; filename="{name}"', "Cache-Control": "no-store"})
