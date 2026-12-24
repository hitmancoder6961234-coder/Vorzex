"""Monitoring pipeline.

Two separate loops (architectural requirement):
* health loop  (every ~60 s, cheap): Prometheus `up`, critical thresholds, service probes, ML API health.
  A critical event opens an incident and starts an investigation immediately - it never waits for
  the routine cycle.
* routine loop (checked every 60 s, runs per server only when its interval is due: default 5 min):
  stores one telemetry sample, runs the baseline detector, trend forecasts and - batched, once per
  cycle - the ML service calls. Expensive inference never runs on every health check.
"""
from __future__ import annotations

import logging
import statistics
import time
from concurrent.futures import ThreadPoolExecutor
from datetime import timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import SessionLocal
from ..models import (Anomaly, InfraEvent, MetricSample, MlJob, Prediction, Server, Service, ServiceCheck,
                      utcnow)
from . import demo, detector, discovery, incidents, ml_client, prometheus, rca, settings_store

log = logging.getLogger("vorzex.monitor")
FIRST_SCRAPE_GRACE_S = 180  # a new target is "unknown", not "offline", until Prometheus has scraped it
_pool = ThreadPoolExecutor(max_workers=2, thread_name_prefix="rca")
STATE: dict[str, dict] = {"health": {}, "collector": {}, "ml": {}, "cleanup": {}}


def _mark(job: str, ok: bool, detail: str = "", duration_ms: float | None = None) -> None:
    STATE[job] = {"last_run": utcnow().isoformat(), "ok": ok, "detail": detail[:300], "duration_ms": duration_ms}


def investigate_async(incident_id: int) -> None:
    def _run():
        db = SessionLocal()
        try:
            rca.run(db, incident_id)
        except Exception:  # noqa: BLE001
            log.exception("investigation failed for incident %s", incident_id)
        finally:
            db.close()
    _pool.submit(_run)


# ---------------------------------------------------------------- health loop
def health_loop() -> None:
    started = time.perf_counter()
    db = SessionLocal()
    new_incidents: list[int] = []
    try:
        thresholds = settings_store.get(db, "thresholds")
        servers = db.scalars(select(Server).where(Server.is_demo.is_(False))).all()
        targets = {s.exporter_target: s for s in servers if s.exporter_target}
        prom_ok, prom_err = prometheus.ready() if targets else (True, "")
        if targets and prom_ok:
            up = prometheus.query_by_instance(prometheus.QUERIES["up"])
            cpu = prometheus.query_by_instance(prometheus.QUERIES["cpu_pct"])
            mem_t = prometheus.query_by_instance(prometheus.QUERIES["mem_total"])
            mem_a = prometheus.query_by_instance(prometheus.QUERIES["mem_avail"])
            disk_t = prometheus.query_by_instance(prometheus.QUERIES["disk_total"])
            disk_a = prometheus.query_by_instance(prometheus.QUERIES["disk_avail"])
            for target, server in targets.items():
                is_up = up.get(target, 0.0) >= 1
                prev = server.status
                if not is_up and target not in up and server.created_at \
                        and (utcnow() - server.created_at).total_seconds() < FIRST_SCRAPE_GRACE_S:
                    # Prometheus has not had a chance to scrape a just-added target yet: not an outage.
                    server.status, server.status_reason = "unknown", "Waiting for the first Prometheus scrape"
                    continue
                if not is_up:
                    server.status, server.status_reason = "offline", "Exporter not reachable from Prometheus (up=0)" \
                        if target in up else "Target not (yet) scraped by Prometheus"
                    if prev != "offline":
                        db.add(InfraEvent(server_id=server.id, kind="status_change", message=f"{prev} -> offline"))
                    _, inc, new = incidents.raise_alert(
                        db, server=server, rule="server_down", severity="critical",
                        title=f"{server.name} is unreachable", description=server.status_reason,
                        metric={"up": up.get(target)})
                    if new:
                        new_incidents.append(inc.id)
                    continue
                server.last_seen = utcnow()
                if prev == "offline":
                    db.add(InfraEvent(server_id=server.id, kind="status_change", message="offline -> reachable"))
                    incidents.clear_alerts(db, server.id, {"server_down"})
                values = {
                    "cpu_pct": cpu.get(target),
                    "mem_pct": _pct_used(mem_t.get(target), mem_a.get(target)),
                    "disk_pct": _pct_used(disk_t.get(target), disk_a.get(target)),
                }
                evaluate_critical(db, server, values, thresholds, new_incidents)
        elif targets and not prom_ok:
            # A failure of our own monitoring pipeline is NOT an infrastructure failure.
            for s in targets.values():
                s.status, s.status_reason = "unknown", f"Monitoring pipeline unavailable: Prometheus {prom_err}"
        agents = agent_health(db, new_incidents)
        db.commit()
        _probe_services(db, thresholds, new_incidents)
        db.commit()
        ml_client.check_health(db)
        _process_ml_queue(db)
        _mark("health", True, f"{len(targets)} target(s), {agents} agent(s), prometheus={'ok' if prom_ok else prom_err}",
              (time.perf_counter() - started) * 1000)
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        log.exception("health loop failed")
        _mark("health", False, str(exc))
    finally:
        db.close()
    for iid in new_incidents:
        investigate_async(iid)


_LABEL = {"cpu": "CPU utilisation", "mem": "Memory utilisation", "disk": "Disk utilisation"}


def evaluate_critical(db: Session, server: Server, values: dict, thresholds: dict, new_incidents: list[int]) -> set:
    """Critical-threshold alerts for cpu/mem/disk and the resulting server status (shared by Prometheus + agent)."""
    crit_rules = set()
    for metric, val in values.items():
        key = metric.split("_")[0]
        if val is not None and val >= thresholds[f"{key}_critical"]:
            crit_rules.add(f"{key}_critical")
            _, inc, new = incidents.raise_alert(
                db, server=server, rule=f"{key}_critical", severity="critical",
                title=f"{server.name}: {_LABEL[key]} at {val:.1f}%",
                description=f"{_LABEL[key]} {val:.1f}% is above the critical threshold "
                            f"{thresholds[f'{key}_critical']}%", metric={metric: round(val, 2)})
            if new:
                new_incidents.append(inc.id)
    incidents.clear_alerts(db, server.id, {f"{k}_critical" for k in ("cpu", "mem", "disk")} - crit_rules)
    server.status, server.status_reason = _status_from(values, thresholds, crit_rules)
    return crit_rules


def agent_health(db: Session, new_incidents: list[int]) -> int:
    """Connection state of agent servers: pending setup, connected, or offline after a grace period."""
    grace = int(settings_store.get(db, "agent_offline_after_s") or 300)
    now = utcnow()
    servers = db.scalars(select(Server).where(Server.source == "agent", Server.is_demo.is_(False))).all()
    for s in servers:
        if s.agent_status == "revoked":
            s.status, s.status_reason = "unknown", "Agent token revoked - create a new token to reconnect"
            continue
        contacts = [_aware(t) for t in (s.last_heartbeat, s.last_report_at) if t]
        if not contacts:
            if s.agent_status != "auth_failed":
                s.agent_status = "pending_setup"
            s.status, s.status_reason = "unknown", ("Agent token rejected - check the server ID and token"
                                                    if s.agent_status == "auth_failed" else
                                                    "Waiting for the agent to connect")
            continue
        silent = (now - max(contacts)).total_seconds()
        if silent > grace:
            if s.agent_status != "offline":
                db.add(InfraEvent(server_id=s.id, kind="status_change",
                                  message=f"{s.agent_status or 'connected'} -> offline (no contact for {int(silent)} s)"))
            s.agent_status = "offline"
            s.status, s.status_reason = "offline", f"No contact from the agent for {int(silent // 60)} min"
            _, inc, new = incidents.raise_alert(
                db, server=s, rule="server_down", severity="critical", title=f"{s.name} stopped reporting",
                description=f"The Vorzex agent has not contacted the platform for {int(silent // 60)} minutes. "
                            "The server, its network or the agent service may be down.",
                metric={"silent_s": int(silent)})
            if new:
                new_incidents.append(inc.id)
    return len(servers)


def _pct_used(total, avail):
    if not total or avail is None:
        return None
    return max(0.0, min(100.0, (1 - avail / total) * 100))


def _status_from(values: dict, thresholds: dict, crit_rules: set) -> tuple[str, str]:
    if crit_rules:
        return "critical", ", ".join(sorted(crit_rules))
    warn = [m for m, v in values.items() if v is not None and v >= thresholds[f"{m.split('_')[0]}_warning"]]
    if warn:
        return "warning", "Above warning threshold: " + ", ".join(warn)
    return "healthy", ""


def _probe_services(db: Session, thresholds: dict, new_incidents: list[int]) -> None:
    services = db.scalars(select(Service).where(Service.health_url != "", Service.is_demo.is_(False))).all()
    if not services:
        return
    with httpx.Client(timeout=10, follow_redirects=True) as client:
        for svc in services:
            started = time.perf_counter()
            ok, code, err, body = False, None, "", ""
            try:
                r = client.get(svc.health_url)
                code, ok = r.status_code, r.status_code < 400
                if "json" in r.headers.get("content-type", "") and len(r.content) <= 200_000:
                    body = r.text
                if not ok:
                    err = f"HTTP {r.status_code}"
            except httpx.HTTPError as exc:
                err = f"{type(exc).__name__}: {exc}"[:300]
            latency = (time.perf_counter() - started) * 1000
            db.add(ServiceCheck(service_id=svc.id, ok=ok, latency_ms=round(latency, 1), status_code=code, error=err))
            if body:
                try:
                    discovery.note_health_payload(db, svc, body)
                except Exception:  # noqa: BLE001 - discovery must never break probing
                    log.exception("dependency discovery from %s failed", svc.name)
            prev = svc.status
            svc.status = "down" if not ok else ("degraded" if latency >= thresholds["resp_ms_warning"] else "up")
            svc.last_check, svc.last_latency_ms, svc.last_error = utcnow(), round(latency, 1), err
            if prev != svc.status:
                db.add(InfraEvent(server_id=svc.server_id, kind="service_status",
                                  message=f"{svc.name}: {prev} -> {svc.status}" + (f" ({err})" if err else "")))
            server = db.get(Server, svc.server_id) if svc.server_id else None
            if svc.status == "down":
                _, inc, new = incidents.raise_alert(db, server=server, service_id=svc.id, rule="service_down",
                                                    severity="critical", title=f"Service {svc.name} is down",
                                                    description=err, metric={"status_code": code})
                if new:
                    new_incidents.append(inc.id)
            elif server:
                incidents.clear_alerts(db, server.id, {"service_down"})


# ---------------------------------------------------------------- routine loop
def collector_loop(force: bool = False) -> None:
    started = time.perf_counter()
    db = SessionLocal()
    try:
        default_interval = int(settings_store.get(db, "monitoring_interval_s"))
        now = utcnow()
        servers = db.scalars(select(Server)).all()
        due = [s for s in servers if force or s.last_collected is None or
               (now - _aware(s.last_collected)).total_seconds() >= (s.monitoring_interval_s or default_interval) - 5]
        if not due:
            _mark("collector", True, "no server due", (time.perf_counter() - started) * 1000)
            return
        due = [s for s in due if s.source != "agent"]   # agents push their own reports
        real = [s for s in due if not s.is_demo and s.exporter_target]
        data: dict[str, dict[str, float]] = {}
        err = ""
        if real:
            try:
                data = prometheus.collect_all()
            except Exception as exc:  # noqa: BLE001
                err = f"Prometheus query failed: {exc}"
                log.warning(err)
        new_samples: list[tuple[Server, MetricSample]] = []
        for s in due:
            if s.is_demo:
                sample = demo.live_sample(db, s)
            else:
                m = data.get(s.exporter_target)
                if not m or m.get("up", 0) < 1:
                    s.last_collected = now  # try again next interval; offline state is handled by health loop
                    continue
                sample = _sample_from(s, m)
                sample.ts = now
                _app_metrics(db, s, sample, s.monitoring_interval_s or default_interval)
            db.add(sample)
            s.last_collected = now
            db.flush()
            new_samples.append((s, sample))
            anomalies = detector.detect_for_sample(db, s, sample)
            _alerts_for_sample(db, s, sample, anomalies)
            _trend_forecasts(db, s)
        db.commit()
        _ml_batch(db, new_samples)
        _mark("collector", not err, err or f"{len(new_samples)} sample(s) stored",
              (time.perf_counter() - started) * 1000)
    except Exception as exc:  # noqa: BLE001
        db.rollback()
        log.exception("collector loop failed")
        _mark("collector", False, str(exc))
    finally:
        db.close()


def _aware(dt):
    from datetime import timezone
    return dt if dt.tzinfo else dt.replace(tzinfo=timezone.utc)


def _sample_from(server: Server, m: dict[str, float]) -> MetricSample:
    mem_total, mem_avail = m.get("mem_total"), m.get("mem_avail")
    disk_total, disk_avail = m.get("disk_total"), m.get("disk_avail")
    swap_total, swap_free = m.get("swap_total"), m.get("swap_free")
    if m.get("cpu_cores"):
        server.cpu_cores = int(m["cpu_cores"])
    return MetricSample(
        server_id=server.id, cpu_pct=m.get("cpu_pct"), load1=m.get("load1"), load5=m.get("load5"),
        load15=m.get("load15"), procs=m.get("procs"), uptime_s=m.get("uptime_s"),
        mem_total=mem_total, mem_avail=mem_avail,
        mem_used=(mem_total - mem_avail) if mem_total and mem_avail is not None else None,
        mem_pct=_pct_used(mem_total, mem_avail),
        swap_pct=_pct_used(swap_total, swap_free) if swap_total else 0.0,
        disk_total=disk_total, disk_used=(disk_total - disk_avail) if disk_total and disk_avail is not None else None,
        disk_pct=_pct_used(disk_total, disk_avail),
        disk_read_bps=m.get("disk_read_bps"), disk_write_bps=m.get("disk_write_bps"),
        net_in_bps=m.get("net_in_bps"), net_out_bps=m.get("net_out_bps"), net_err_ps=m.get("net_err_ps"),
        tcp_conns=m.get("tcp_conns"))


def _app_metrics(db: Session, server: Server, sample: MetricSample, interval_s: int) -> None:
    """Application metrics from the health probes of services registered on this server."""
    since = utcnow() - timedelta(seconds=interval_s)
    checks = db.scalars(select(ServiceCheck).join(Service, Service.id == ServiceCheck.service_id)
                        .where(Service.server_id == server.id, ServiceCheck.ts >= since)).all()
    if not checks:
        return
    lat = [c.latency_ms for c in checks if c.ok and c.latency_ms is not None]
    sample.req_count = float(len(checks))
    sample.resp_ms = round(statistics.mean(lat), 1) if lat else None
    sample.err_rate = round(100 * sum(1 for c in checks if not c.ok) / len(checks), 2)
    sample.availability = round(100 * sum(1 for c in checks if c.ok) / len(checks), 2)


def _alerts_for_sample(db: Session, server: Server, sample: MetricSample, anomalies: list[Anomaly]) -> None:
    thresholds = settings_store.get(db, "thresholds")
    active = set()
    for metric, key in (("cpu_pct", "cpu"), ("mem_pct", "mem"), ("disk_pct", "disk")):
        v = getattr(sample, metric)
        if v is not None and thresholds[f"{key}_warning"] <= v < thresholds[f"{key}_critical"]:
            active.add(f"{key}_warning")
            incidents.raise_alert(db, server=server, rule=f"{key}_warning", severity="medium", important=False,
                                  title=f"{server.name}: {_LABEL[key]} {v:.1f}%",
                                  description=f"Above warning threshold {thresholds[f'{key}_warning']}%",
                                  metric={metric: round(v, 2)})
    if sample.resp_ms is not None and sample.resp_ms >= thresholds["resp_ms_warning"]:
        active.add("resp_slow")
        incidents.raise_alert(db, server=server, rule="resp_slow", severity="medium", important=False,
                              title=f"{server.name}: slow responses ({sample.resp_ms:.0f} ms)",
                              metric={"resp_ms": sample.resp_ms})
    incidents.clear_alerts(db, server.id, {"cpu_warning", "mem_warning", "disk_warning", "resp_slow"} - active)
    new_ids = []
    for a in anomalies:
        sev = {"critical": "critical", "high": "high", "medium": "medium", "low": "low"}[a.severity]
        _, inc, new = incidents.raise_alert(
            db, server=server, rule=f"anomaly_{a.metric}", severity=sev, anomaly_id=a.id,
            important=a.severity in ("critical", "high"),
            title=f"Anomaly on {server.name}: {a.evidence.get('label', a.metric)}",
            description=a.evidence.get("explanation", ""), metric={a.metric: a.observed})
        if new:
            new_ids.append(inc.id)
    db.flush()
    db.commit()
    for iid in new_ids:
        investigate_async(iid)


def _trend_forecasts(db: Session, server: Server) -> None:
    """Statistical capacity forecast (linear trend) - labelled method='trend', never presented as ML."""
    since = utcnow() - timedelta(hours=24)
    rows = db.scalars(select(MetricSample).where(MetricSample.server_id == server.id, MetricSample.ts >= since)
                      .order_by(MetricSample.ts)).all()
    for attr, category, limit, max_h, min_r2 in (("disk_pct", "disk_capacity", 95.0, 168, 0.6),
                                                 ("mem_pct", "memory_exhaustion", 95.0, 24, 0.7)):
        pts = [((r.ts - rows[0].ts).total_seconds() / 3600, getattr(r, attr)) for r in rows if getattr(r, attr) is not None]
        existing = db.scalar(select(Prediction).where(Prediction.server_id == server.id, Prediction.category == category,
                                                      Prediction.method == "trend", Prediction.status == "active"))
        if len(pts) < 12 or pts[-1][0] < 2:
            continue
        slope, intercept, r2 = _linreg(pts)
        current = pts[-1][1]
        eta = (limit - current) / slope if slope > 0 else None
        if eta is None or eta <= 0 or eta > max_h or r2 < min_r2:
            if existing:
                existing.status = "expired"
            continue
        risk = "high" if eta <= max_h / 7 else "medium" if eta <= max_h / 2 else "low"
        supporting = {"metric": attr, "current": round(current, 2), "slope_per_hour": round(slope, 4),
                      "r2": round(r2, 3), "eta_hours": round(eta, 1), "limit": limit, "samples": len(pts),
                      "explanation": f"{attr} grows {slope:.3f} pts/h (R²={r2:.2f}); at this rate it reaches "
                                     f"{limit:.0f}% in ~{eta:.1f} h"}
        if existing:
            existing.risk_level, existing.supporting, existing.horizon_minutes = risk, supporting, int(eta * 60)
            existing.created_at = utcnow()
        else:
            p = Prediction(server_id=server.id, category=category, risk_level=risk, horizon_minutes=int(eta * 60),
                           supporting=supporting, method="trend", model_name="Linear trend extrapolation",
                           model_version="stat-1", probability=None, calibrated=False, is_demo=server.is_demo)
            db.add(p)
            db.flush()
            if risk == "high":
                incidents.raise_alert(db, server=server, rule=f"forecast_{category}", severity="high",
                                      important=False, prediction_id=p.id,
                                      title=f"{server.name}: {category.replace('_', ' ')} risk",
                                      description=supporting["explanation"])


def _linreg(pts: list[tuple[float, float]]) -> tuple[float, float, float]:
    n = len(pts)
    mx = sum(p[0] for p in pts) / n
    my = sum(p[1] for p in pts) / n
    sxx = sum((p[0] - mx) ** 2 for p in pts)
    sxy = sum((p[0] - mx) * (p[1] - my) for p in pts)
    syy = sum((p[1] - my) ** 2 for p in pts)
    if sxx == 0:
        return 0.0, my, 0.0
    slope = sxy / sxx
    r2 = (sxy * sxy) / (sxx * syy) if syy else 0.0
    return slope, my - slope * mx, r2


# ---------------------------------------------------------------- ML integration
FEATURES = ["cpu_pct", "load1", "mem_pct", "swap_pct", "disk_pct", "disk_read_bps", "disk_write_bps",
            "net_in_bps", "net_out_bps", "net_err_ps", "tcp_conns", "resp_ms", "err_rate"]


def _features(s: MetricSample) -> dict:
    return {f: getattr(s, f) for f in FEATURES}


def _ml_batch(db: Session, new_samples: list[tuple[Server, MetricSample]]) -> None:
    real = [(srv, s) for srv, s in new_samples if not srv.is_demo]
    if not real:
        return
    payload = {"sample_ids": [s.id for _, s in real]}
    if not ml_client.is_available(db):
        db.add(MlJob(kind="cycle", payload=payload, status="pending",
                     error="ML service unavailable when the cycle ran"))
        db.commit()
        return
    try:
        _run_ml_cycle(db, payload["sample_ids"])
    except ml_client.MLUnavailable as exc:
        db.rollback()
        db.add(MlJob(kind="cycle", payload=payload, status="pending", error=str(exc)[:500]))
        db.commit()


def _run_ml_cycle(db: Session, sample_ids: list[int]) -> None:
    samples = db.scalars(select(MetricSample).where(MetricSample.id.in_(sample_ids))).all()
    if not samples:
        return
    # 1. anomaly detection (one batched request)
    code, body, _ = ml_client.call(db, "/detect-anomaly", {
        "samples": [{"server_id": s.server_id, "ts": s.ts.isoformat(), "features": _features(s)} for s in samples]})
    if code == 200:
        name, version = body.get("model_name", "anomaly"), body.get("model_version", "")
        for res in body.get("results", []):
            if not res.get("is_anomaly"):
                continue
            server = db.get(Server, res["server_id"])
            if not server:
                continue
            top = (res.get("contributing") or [{}])[0]
            a = Anomaly(server_id=server.id, metric=top.get("feature", "multivariate"),
                        observed=top.get("value"), baseline={"note": "Isolation Forest multivariate score"},
                        severity="high" if res.get("score", 0) < -0.15 else "medium",
                        method=f"ML: {name} {version}".strip(), score=res.get("score"),
                        evidence={"label": "Multivariate pattern", "contributing": res.get("contributing", []),
                                  "explanation": f"{name} {version} flagged this sample (score {res.get('score')})"})
            db.add(a)
    # 2. failure prediction (one request with recent windows)
    windows = []
    for sid in {s.server_id for s in samples}:
        rows = db.scalars(select(MetricSample).where(MetricSample.server_id == sid)
                          .order_by(MetricSample.ts.desc()).limit(36)).all()
        windows.append({"server_id": sid, "samples": [_features(r) | {"ts": r.ts.isoformat()} for r in reversed(rows)]})
    code, body, _ = ml_client.call(db, "/predict-failure", {"windows": windows, "horizon_minutes": 60})
    if code == 200:
        for res in body.get("predictions", []):
            if res.get("risk_level") not in ("low", "medium", "high"):
                continue
            calibrated = bool(res.get("calibrated"))
            p = Prediction(server_id=res["server_id"], category=res.get("category", "failure"),
                           risk_level=res["risk_level"], horizon_minutes=int(res.get("horizon_minutes", 60)),
                           supporting={"top_features": res.get("top_features", []),
                                       "explanation": res.get("explanation", "")},
                           method="ml", model_name=body.get("model_name", ""), model_version=body.get("model_version", ""),
                           probability=res.get("probability") if calibrated else None, calibrated=calibrated)
            db.add(p)
    db.commit()


def _process_ml_queue(db: Session) -> None:
    """Pending inference from when the laptop was offline: run it if still relevant (< 1 h), else expire."""
    pending = db.scalars(select(MlJob).where(MlJob.status == "pending").order_by(MlJob.created_at)).all()
    if not pending:
        return
    for job in pending:
        if utcnow() - _aware(job.created_at) > timedelta(hours=1):
            job.status, job.error, job.processed_at = "expired", "No longer relevant (older than 1 hour)", utcnow()
    db.commit()
    if not ml_client.is_available(db):
        return
    for job in [j for j in pending if j.status == "pending"][:5]:
        job.attempts += 1
        try:
            _run_ml_cycle(db, job.payload.get("sample_ids", []))
            job.status, job.processed_at, job.error = "done", utcnow(), ""
        except ml_client.MLUnavailable as exc:
            job.error = str(exc)[:500]
            if job.attempts >= 5:
                job.status = "failed"
        db.commit()
