"""Settings, data management, audit, system health, evaluation, ingest."""
import csv
import io
import os
import shutil
from datetime import timedelta

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import StreamingResponse
from sqlalchemy import select, text
from sqlalchemy.orm import Session

from .. import __version__
from ..core.config import get_settings
from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
from ..models import (AuditLog, Experiment, Incident, InfraEvent, LogEntry, MetricSample, Server, Service, User, utcnow)
from ..schemas import (EventIn, ExperimentIn, LogBatchIn, MonitoringIn, NotificationSettingsIn, RetentionIn,
                       ThresholdsIn)
from ..services import audit, demo, evaluation, ml_client, monitor, notifier, prometheus, retention, scheduler, settings_store
from .util import paginate, time_window, to_dict

router = APIRouter(prefix="/api", tags=["system"])


@router.get("/health")
def liveness():
    return {"status": "ok", "version": __version__}


# ------------------------------------------------------------ settings
@router.get("/settings")
def get_all(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return settings_store.all_settings(db) | {
        "interval_options": [{"value": k, "label": v} for k, v in settings_store.INTERVAL_OPTIONS.items()],
        "email_configured": notifier.email_configured(), "version": __version__}


@router.put("/settings/monitoring")
def put_monitoring(body: MonitoringIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("settings"))):
    old = settings_store.get(db, "monitoring_interval_s")
    settings_store.set_(db, "monitoring_interval_s", body.monitoring_interval_s)
    audit.record(db, "monitoring_interval_changed", "global", {"from": old, "to": body.monitoring_interval_s},
                 user=admin, ip=client_ip(request))
    return {"monitoring_interval_s": body.monitoring_interval_s, "applied": "next collection cycle (no restart needed)"}


@router.put("/settings/thresholds")
def put_thresholds(body: ThresholdsIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("settings"))):
    for k in ("cpu", "mem", "disk"):
        if getattr(body, f"{k}_warning") >= getattr(body, f"{k}_critical"):
            raise HTTPException(422, f"{k} warning threshold must be below its critical threshold")
    settings_store.set_(db, "thresholds", body.model_dump())
    audit.record(db, "thresholds_changed", "global", body.model_dump(), user=admin, ip=client_ip(request))
    return settings_store.get(db, "thresholds")


@router.put("/settings/notifications")
def put_notifications(body: NotificationSettingsIn, request: Request, db: Session = Depends(get_db),
                      admin: User = Depends(require_perm("settings"))):
    if body.notify_email_enabled and not notifier.email_configured():
        raise HTTPException(400, "E-mail is not configured on the server (SMTP_* environment variables)")
    for k, v in body.model_dump().items():
        settings_store.set_(db, k, v)
    audit.record(db, "notification_settings_changed", "global", body.model_dump(), user=admin, ip=client_ip(request))
    return body.model_dump()


@router.post("/settings/notifications/test-email")
def test_email(admin: User = Depends(require_perm("settings"))):
    if not notifier.email_configured():
        raise HTTPException(400, "E-mail is not configured on the server")
    ok = notifier.send_email("Vorzex test e-mail", f"Test e-mail requested by {admin.username}.")
    if not ok:
        raise HTTPException(502, "Sending failed - check SMTP settings and backend logs")
    return {"ok": True}


# ------------------------------------------------------------ data management
@router.get("/data")
def data_overview(db: Session = Depends(get_db), _: User = Depends(current_user)):
    s = get_settings()
    reports = s.reports_dir
    try:
        usage = shutil.disk_usage(reports if os.path.exists(reports) else ".")
        disk = {"total": usage.total, "used": usage.used, "free": usage.free}
    except OSError:
        disk = None
    return {"database_bytes": retention.database_size(db), "reports_bytes": retention.dir_size(reports),
            "storage": disk, "tables": retention.table_counts(db),
            "retention": {k: settings_store.get(db, k) for k in ("retention_telemetry_days", "retention_incident_days",
                                                                 "retention_logs_days", "retention_api_logs_days")},
            "last_cleanup": monitor.STATE.get("cleanup"),
            "demo_present": bool(db.scalar(select(Server).where(Server.is_demo.is_(True))))}


@router.put("/data/retention")
def put_retention(body: RetentionIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("data"))):
    for k, v in body.model_dump().items():
        settings_store.set_(db, k, v)
    audit.record(db, "retention_changed", "global", body.model_dump(), user=admin, ip=client_ip(request))
    return body.model_dump()


@router.post("/data/cleanup")
def cleanup(request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("data"))):
    res = retention.run_cleanup(db)
    monitor._mark("cleanup", True, str(res))
    audit.record(db, "log_cleanup", "manual", res, user=admin, ip=client_ip(request))
    return res


@router.post("/data/demo")
def load_demo(request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("data"))):
    res = demo.seed(db)
    audit.record(db, "demo_data_loaded", "demo", res, user=admin, ip=client_ip(request))
    return res


@router.delete("/data/demo")
def remove_demo(request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("data"))):
    res = demo.purge(db)
    audit.record(db, "demo_data_removed", "demo", res, user=admin, ip=client_ip(request))
    return res


@router.get("/data/export/telemetry.csv")
def export_telemetry(window=Depends(time_window), horizon_minutes: int = 60, db: Session = Depends(get_db),
                     admin: User = Depends(require_perm("data"))):
    """Training export for the ML laptop: real (non-demo) telemetry, labelled from recorded experiments and
    critical incidents. `in_experiment` = ground-truth anomaly window; `failure_within_horizon` = a critical
    incident opened on that server within the horizon after the sample."""
    start, end = window
    servers = {s.id: s for s in db.scalars(select(Server).where(Server.is_demo.is_(False))).all()}
    exps = db.scalars(select(Experiment)).all()
    incs = db.scalars(select(Incident).where(Incident.severity == "critical", Incident.is_demo.is_(False))).all()
    fields = ["cpu_pct", "load1", "mem_pct", "swap_pct", "disk_pct", "disk_read_bps", "disk_write_bps", "net_in_bps",
              "net_out_bps", "net_err_ps", "tcp_conns", "resp_ms", "err_rate"]
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["ts", "server_id", "server"] + fields + ["in_experiment", "experiment_kind", "failure_within_horizon"])
    rows = db.scalars(select(MetricSample).where(MetricSample.server_id.in_(list(servers) or [-1]),
                                                 MetricSample.ts.between(start, end)).order_by(MetricSample.ts)).all()
    h = timedelta(minutes=horizon_minutes)
    for r in rows:
        exp = next((e for e in exps if e.server_id == r.server_id and e.started_at <= r.ts <= e.ended_at), None)
        fail = any(i.server_id == r.server_id and r.ts < i.opened_at <= r.ts + h for i in incs)
        w.writerow([r.ts.isoformat(), r.server_id, servers[r.server_id].name] + [getattr(r, f) for f in fields]
                   + [int(exp is not None), exp.kind if exp else "", int(fail)])
    audit.record(db, "telemetry_exported", "csv", {"rows": len(rows)}, user=admin)
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": 'attachment; filename="vorzex-telemetry.csv"'})


# ------------------------------------------------------------ audit
@router.get("/audit")
def audit_logs(window=Depends(time_window), action: str | None = None, username: str | None = None,
               page: int = 1, size: int = 50, db: Session = Depends(get_db), _: User = Depends(require_perm("audit"))):
    start, end = window
    stmt = select(AuditLog).where(AuditLog.ts.between(start, end))
    if action:
        stmt = stmt.where(AuditLog.action == action)
    if username:
        stmt = stmt.where(AuditLog.username.ilike(f"%{username}%"))
    res = paginate(db, stmt.order_by(AuditLog.ts.desc()), page, size, to_dict)
    res["actions"] = sorted({a for (a,) in db.query(AuditLog.action).distinct().all()})
    return res


# ------------------------------------------------------------ system health (self-monitoring)
@router.get("/system/health")
def system_health(db: Session = Depends(get_db), _: User = Depends(current_user)):
    comps = []
    try:
        db.execute(text("SELECT 1"))
        comps.append({"name": "Database", "status": "up", "detail": f"{retention.database_size(db) or 0} bytes"})
    except Exception as exc:  # noqa: BLE001
        comps.append({"name": "Database", "status": "down", "detail": str(exc)[:200]})
    comps.append({"name": "Main backend", "status": "up", "detail": f"version {__version__}"})
    real_targets = db.query(Server).filter(Server.is_demo.is_(False), Server.exporter_target != "").count()
    ok, err = prometheus.ready()
    comps.append({"name": "Prometheus", "status": "up" if ok else ("down" if real_targets else "not_used"),
                  "detail": err or ("ready" if ok else "No real servers registered yet")})
    st = monitor.STATE
    comps.append({"name": "Scheduler", "status": "up" if scheduler.running() else "down",
                  "detail": ", ".join(f"{j['id']} next {j['next_run'][11:19] if j['next_run'] else '-'}" for j in scheduler.jobs())})
    for key, label in (("health", "Health-check loop"), ("collector", "Monitoring collector")):
        s = st.get(key) or {}
        status = "unknown" if not s else ("up" if s.get("ok") else "degraded")
        comps.append({"name": label, "status": status, "detail": s.get("detail", "not run yet"),
                      "last_run": s.get("last_run"), "duration_ms": s.get("duration_ms")})
    cfg = ml_client.get_config(db)
    comps.append({"name": "ML API (laptop)", "status": {"online": "up", "offline": "down", "error": "degraded"}.get(cfg.status, "disconnected"),
                  "detail": cfg.last_error or (f"{cfg.last_latency_ms} ms" if cfg.last_latency_ms else cfg.status),
                  "last_run": cfg.last_check_at.isoformat() if cfg.last_check_at else None})
    s = get_settings()
    try:
        os.makedirs(s.reports_dir, exist_ok=True)
        probe = os.path.join(s.reports_dir, ".write-test")
        with open(probe, "w") as fh:
            fh.write("ok")
        os.remove(probe)
        usage = shutil.disk_usage(s.reports_dir)
        comps.append({"name": "Report storage", "status": "up" if usage.free / usage.total > 0.05 else "degraded",
                      "detail": f"{usage.free / 1024 ** 3:.1f} GB free"})
    except OSError as exc:
        comps.append({"name": "Report storage", "status": "down", "detail": str(exc)[:200]})
    return {"components": comps, "checked_at": utcnow().isoformat()}


# ------------------------------------------------------------ evaluation & experiments
@router.get("/evaluation")
def get_evaluation(db: Session = Depends(get_db), _: User = Depends(current_user)):
    ml_eval = None
    if ml_client.is_available(db):
        try:
            code, body, _ = ml_client.call(db, "/evaluation")
            ml_eval = body if code == 200 else {"error": f"HTTP {code}"}
        except ml_client.MLUnavailable as exc:
            ml_eval = {"error": str(exc)}
    return {"anomaly_detection": evaluation.anomaly_detection(db), "failure_prediction": evaluation.failure_prediction(db),
            "root_cause": evaluation.root_cause(db), "api": evaluation.api_performance(db),
            "overhead": evaluation.overhead(db), "ml_training_metrics": ml_eval,
            "impact_analysis": {"measured": False, "reason": "Needs experiments annotated with expected affected services"}}


@router.get("/experiments")
def list_experiments(db: Session = Depends(get_db), _: User = Depends(current_user)):
    names = {s.id: s.name for s in db.scalars(select(Server)).all()}
    return [to_dict(e, {"server_name": names.get(e.server_id)}) for e in
            db.scalars(select(Experiment).order_by(Experiment.started_at.desc())).all()]


@router.post("/experiments", status_code=201)
def add_experiment(body: ExperimentIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("ml"))):
    if body.ended_at <= body.started_at:
        raise HTTPException(422, "End must be after start")
    if not db.get(Server, body.server_id):
        raise HTTPException(404, "Server not found")
    e = Experiment(**body.model_dump())
    db.add(e)
    db.flush()
    audit.record(db, "experiment_recorded", e.name, user=admin, ip=client_ip(request))
    return to_dict(e)


@router.delete("/experiments/{exp_id}")
def delete_experiment(exp_id: int, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("ml"))):
    e = db.get(Experiment, exp_id)
    if not e:
        raise HTTPException(404, "Experiment not found")
    db.delete(e)
    audit.record(db, "experiment_deleted", e.name, user=admin, ip=client_ip(request))
    return {"ok": True}


# ------------------------------------------------------------ ingest (agents push logs / events)
def _ingest_auth(x_ingest_token: str = Header(default="")):
    token = get_settings().log_ingest_token
    if not token or x_ingest_token != token:
        raise HTTPException(401, "Invalid or missing X-Ingest-Token")


@router.post("/ingest/logs", dependencies=[Depends(_ingest_auth)])
def ingest_logs(body: LogBatchIn, db: Session = Depends(get_db)):
    servers = {s.name: s.id for s in db.scalars(select(Server)).all()}
    services = {s.name: s.id for s in db.scalars(select(Service)).all()}
    stored = 0
    for e in body.entries:
        if e.server not in servers:
            continue
        db.add(LogEntry(server_id=servers[e.server], service_id=services.get(e.service) if e.service else None,
                        ts=e.ts or utcnow(), level=e.level, source=e.source, message=e.message))
        stored += 1
    db.commit()
    return {"stored": stored, "skipped": len(body.entries) - stored}


@router.post("/ingest/events", dependencies=[Depends(_ingest_auth)])
def ingest_event(body: EventIn, db: Session = Depends(get_db)):
    s = db.scalar(select(Server).where(Server.name == body.server))
    if not s:
        raise HTTPException(404, "Unknown server name")
    db.add(InfraEvent(server_id=s.id, kind=body.kind, message=body.message, ts=body.ts or utcnow()))
    db.commit()
    return {"ok": True}


@router.get("/logs")
def list_logs(window=Depends(time_window), server_id: int | None = None, level: str | None = None, q: str | None = None,
              page: int = 1, size: int = 50, db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    stmt = select(LogEntry).where(LogEntry.ts.between(start, end))
    if server_id:
        stmt = stmt.where(LogEntry.server_id == server_id)
    if level:
        stmt = stmt.where(LogEntry.level == level)
    if q:
        stmt = stmt.where(LogEntry.message.ilike(f"%{q}%"))
    return paginate(db, stmt.order_by(LogEntry.ts.desc()), page, size, to_dict)
