"""DEMO DATA generator.

Everything created here has is_demo=True and is shown with a DEMO DATA badge in the UI.
It exists so the platform can be demonstrated before real servers are connected. It can be
removed at any time from Data Management. Demo servers never feed ML training exports.
"""
from __future__ import annotations

import math
import random
from datetime import timedelta

from sqlalchemy import delete, select
from sqlalchemy.orm import Session

from ..models import (Alert, Anomaly, Incident, InfraEvent, LogEntry, MetricSample, Prediction, Recommendation,
                      Server, Service, ServiceDependency, utcnow)
from . import detector, settings_store

DEMO_SERVERS = [
    ("demo-web-01", "linux", "web-01.demo.local", "Public web tier (nginx + frontend)"),
    ("demo-api-01", "docker", "api-01.demo.local", "Docker host running the backend API and cache"),
    ("demo-db-01", "linux", "db-01.demo.local", "PostgreSQL primary and object storage"),
]
GB = 1024 ** 3


def _profile(name: str, t, seeded_at) -> dict:
    """Deterministic shape + noise for a demo server at time t."""
    hours_before_seed = (seeded_at - t).total_seconds() / 3600  # >0 in the past
    hod = t.hour + t.minute / 60
    diurnal = (math.sin((hod - 9) / 24 * 2 * math.pi) + 1) / 2  # 0..1 peak mid-afternoon
    rnd = random.Random(f"{name}{int(t.timestamp() // 300)}")
    n = lambda s: rnd.gauss(0, s)  # noqa: E731
    m = dict(cpu_pct=18 + 30 * diurnal + n(3), mem_pct=48 + 6 * diurnal + n(1.2), swap_pct=2 + abs(n(0.5)),
             disk_pct=41.0, load1=0.4 + 1.6 * diurnal + abs(n(0.2)), procs=2 + abs(n(1)),
             disk_read_bps=abs(800_000 + 600_000 * diurnal + n(150_000)),
             disk_write_bps=abs(1_200_000 + 900_000 * diurnal + n(200_000)),
             net_in_bps=abs(2_500_000 + 5_000_000 * diurnal + n(400_000)),
             net_out_bps=abs(3_000_000 + 6_500_000 * diurnal + n(500_000)), net_err_ps=0.0,
             tcp_conns=80 + 140 * diurnal + n(10), resp_ms=120 + 60 * diurnal + n(12), err_rate=max(0, 0.3 + n(0.2)),
             availability=100.0, req_count=12.0)
    if name == "demo-web-01":
        # steady disk growth (log volume) -> trend forecast
        m["disk_pct"] = 62 + (7 * 24 - max(0.0, hours_before_seed)) * 0.13 + n(0.05)
    if name == "demo-api-01":
        leak_h = 10 - hours_before_seed  # leak started 10 h before seeding
        if leak_h > 0:
            m["mem_pct"] = min(94.5, 55 + leak_h * 3.9 + n(0.6))
            m["swap_pct"] = min(60, 2 + max(0, leak_h - 6) * 9 + n(1))
    if name == "demo-db-01":
        sat_h = 3 - hours_before_seed  # connection saturation in the last 3 h
        m["cpu_pct"] = 25 + 25 * diurnal + n(3)
        m["mem_pct"] = 62 + 4 * diurnal + n(1)
        m["disk_pct"] = 58 + n(0.05)
        if sat_h > 0:
            m["tcp_conns"] = 480 + n(15)
            m["resp_ms"] = 1900 + n(150)
            m["err_rate"] = 7.5 + abs(n(1.5))
            m["cpu_pct"] += 22
            m["availability"] = 96.0
    m["cpu_pct"] = max(1, min(99.5, m["cpu_pct"]))
    m["mem_pct"] = max(5, min(99.5, m["mem_pct"]))
    return m


def _sample(server: Server, t, seeded_at) -> MetricSample:
    m = _profile(server.name, t, seeded_at)
    mem_total = 8 * GB if server.name != "demo-db-01" else 16 * GB
    disk_total = 100 * GB
    return MetricSample(
        server_id=server.id, ts=t, is_demo=True, cpu_pct=round(m["cpu_pct"], 2), load1=round(m["load1"], 2),
        load5=round(m["load1"] * 0.9, 2), load15=round(m["load1"] * 0.8, 2), procs=round(m["procs"]),
        uptime_s=(t - (seeded_at - timedelta(days=21))).total_seconds(), mem_total=mem_total,
        mem_used=mem_total * m["mem_pct"] / 100, mem_avail=mem_total * (1 - m["mem_pct"] / 100),
        mem_pct=round(m["mem_pct"], 2), swap_pct=round(max(0, m["swap_pct"]), 2), disk_total=disk_total,
        disk_used=disk_total * m["disk_pct"] / 100, disk_pct=round(m["disk_pct"], 2),
        disk_read_bps=m["disk_read_bps"], disk_write_bps=m["disk_write_bps"], net_in_bps=m["net_in_bps"],
        net_out_bps=m["net_out_bps"], net_err_ps=m["net_err_ps"], tcp_conns=round(max(0, m["tcp_conns"])),
        resp_ms=round(max(5, m["resp_ms"]), 1), err_rate=round(m["err_rate"], 2), availability=m["availability"],
        req_count=m["req_count"])


def live_sample(db: Session, server: Server) -> MetricSample:
    seeded = settings_store.get(db, "demo_seeded_at")
    from datetime import datetime
    seeded_at = datetime.fromisoformat(seeded) if seeded else utcnow()
    return _sample(server, utcnow(), seeded_at)


def seed(db: Session) -> dict:
    from . import incidents, monitor, rca  # local import: avoid cycles
    if db.scalar(select(Server).where(Server.is_demo.is_(True))):
        return {"created": False, "message": "Demo data already present"}
    now = utcnow().replace(second=0, microsecond=0)
    settings_store.set_(db, "demo_seeded_at", now.isoformat())
    servers = {}
    for name, kind, host, desc in DEMO_SERVERS:
        s = Server(name=name, kind=kind, hostname=host, environment="demo", description=desc, is_demo=True,
                   status="healthy", cpu_cores=4, last_seen=now, last_collected=now)
        db.add(s)
        servers[name] = s
    db.flush()
    svc = {}
    for key, server, kind, status in [("Frontend App", "demo-web-01", "application", "degraded"),
                                      ("Backend API", "demo-api-01", "backend", "degraded"),
                                      ("Redis Cache", "demo-api-01", "container", "up"),
                                      ("PostgreSQL", "demo-db-01", "database", "degraded"),
                                      ("Object Storage", "demo-db-01", "storage", "up"),
                                      ("Reporting Worker", "demo-api-01", "container", "degraded")]:
        svc[key] = Service(name=key, server_id=servers[server].id, kind=kind, status=status, is_demo=True,
                           last_check=now, last_latency_ms=1900.0 if status == "degraded" else 12.0,
                           last_error="Timeout acquiring database connection" if status == "degraded" else "")
        db.add(svc[key])
    db.flush()
    for a, b, d in [("Frontend App", "Backend API", "REST calls"), ("Backend API", "PostgreSQL", "SQL (pool 20)"),
                    ("Backend API", "Redis Cache", "session cache"), ("PostgreSQL", "Object Storage", "WAL archive"),
                    ("Reporting Worker", "PostgreSQL", "batch queries")]:
        db.add(ServiceDependency(source_id=svc[a].id, target_id=svc[b].id, description=d))

    # 7 days of telemetry at 5-minute resolution
    start = now - timedelta(days=7)
    rows = []
    for s in servers.values():
        t = start
        while t <= now:
            rows.append(_sample(s, t, now))
            t += timedelta(minutes=5)
    db.add_all(rows)
    db.flush()

    # infrastructure events & logs
    api, dbs = servers["demo-api-01"], servers["demo-db-01"]
    db.add_all([
        InfraEvent(server_id=api.id, ts=now - timedelta(hours=3, minutes=20), kind="deployment",
                   message="Backend API v2.4.1 deployed (new reporting endpoints)"),
        InfraEvent(server_id=dbs.id, ts=now - timedelta(hours=3, minutes=5), kind="config_change",
                   message="Reporting Worker concurrency raised from 4 to 16"),
        InfraEvent(server_id=api.id, ts=now - timedelta(hours=10, minutes=5), kind="deployment",
                   message="Image cache library upgraded to 3.2.0"),
    ])
    for i in range(14):
        t = now - timedelta(minutes=170 - i * 12)
        db.add(LogEntry(server_id=dbs.id, service_id=svc["PostgreSQL"].id, ts=t, level="error", source="postgresql",
                        message="FATAL: remaining connection slots are reserved for non-replication superuser connections"))
        db.add(LogEntry(server_id=api.id, service_id=svc["Backend API"].id, ts=t + timedelta(seconds=20), level="error",
                        source="backend-api", message="HikariPool-1 - Connection is not available, request timed out after 30000ms"))
        db.add(LogEntry(server_id=dbs.id, service_id=svc["PostgreSQL"].id, ts=t + timedelta(seconds=40), level="error",
                        source="backend-api", message="Timeout acquiring connection from pool for /api/reports"))
    for i in range(5):
        db.add(LogEntry(server_id=api.id, ts=now - timedelta(minutes=50 - i * 9), level="warning", source="kernel",
                        message="Memory cgroup out of memory: Killed process 4121 (java) total-vm:3021444kB"))
    db.commit()

    # replay detection over the last 24 h so anomalies/alerts/incidents come from the real pipeline
    for s in servers.values():
        hist = db.scalars(select(MetricSample).where(MetricSample.server_id == s.id).order_by(MetricSample.ts)).all()
        cutoff = now - timedelta(hours=24)
        for idx, sample in enumerate(hist):
            if sample.ts < cutoff:
                continue
            found = detector.evaluate(hist[max(0, idx - 288):idx], sample, settings_store.get(db, "anomaly"),
                                      settings_store.get(db, "thresholds"))
            for f in found:
                recent = db.scalar(select(Anomaly).where(Anomaly.server_id == s.id, Anomaly.metric == f.metric,
                                                         Anomaly.detected_at >= sample.ts - timedelta(minutes=60)))
                if recent:
                    recent.observed = max(recent.observed or 0, f.observed)
                    continue
                db.add(Anomaly(server_id=s.id, detected_at=sample.ts, metric=f.metric, observed=f.observed,
                               baseline=f.baseline, severity=f.severity, method=detector.METHOD, score=f.z,
                               evidence=f.evidence, is_demo=True))
                db.flush()
        db.commit()
        latest = hist[-1]
        anomalies = db.scalars(select(Anomaly).where(Anomaly.server_id == s.id,
                                                     Anomaly.detected_at >= now - timedelta(hours=3))).all()
        monitor._alerts_for_sample(db, s, latest, [])
        for a in anomalies:
            if a.severity in ("high", "critical"):
                sev = "critical" if a.severity == "critical" else "warning"
                incidents.raise_alert(db, server=s, rule=f"anomaly_{a.metric}", severity=sev, anomaly_id=a.id,
                                      important=True, title=f"Anomaly on {s.name}: {a.evidence.get('label', a.metric)}",
                                      description=a.evidence.get("explanation", ""), metric={a.metric: a.observed})
        monitor._trend_forecasts(db, s)
        vals = {"cpu_pct": latest.cpu_pct, "mem_pct": latest.mem_pct, "disk_pct": latest.disk_pct}
        s.status, s.status_reason = monitor._status_from(vals, settings_store.get(db, "thresholds"), set())
        db.commit()
    # service-level critical alert for the DB saturation story
    incidents.raise_alert(db, server=dbs, service_id=svc["PostgreSQL"].id, rule="service_degraded", severity="critical",
                          title="PostgreSQL connection errors affecting dependants",
                          description="Backend API and Reporting Worker report connection timeouts")
    db.commit()
    for inc in db.scalars(select(Incident).where(Incident.is_demo.is_(True))).all():
        rca.run(db, inc.id)
    return {"created": True, "servers": len(servers), "samples": len(rows)}


def purge(db: Session) -> dict:
    ids = [s.id for s in db.scalars(select(Server).where(Server.is_demo.is_(True))).all()]
    counts = {}
    for model in (Recommendation, Incident, Alert, Prediction, Anomaly):
        res = db.execute(delete(model).where(model.is_demo.is_(True)))
        counts[model.__tablename__] = res.rowcount
    if ids:
        db.execute(delete(LogEntry).where(LogEntry.server_id.in_(ids)))
        db.execute(delete(InfraEvent).where(InfraEvent.server_id.in_(ids)))
        db.execute(delete(MetricSample).where(MetricSample.server_id.in_(ids)))
        svc_ids = [s.id for s in db.scalars(select(Service).where(Service.is_demo.is_(True))).all()]
        if svc_ids:
            db.execute(delete(ServiceDependency).where(ServiceDependency.source_id.in_(svc_ids) |
                                                       ServiceDependency.target_id.in_(svc_ids)))
            db.execute(delete(Service).where(Service.id.in_(svc_ids)))
        db.execute(delete(Server).where(Server.id.in_(ids)))
    db.commit()
    counts["servers"] = len(ids)
    return counts
