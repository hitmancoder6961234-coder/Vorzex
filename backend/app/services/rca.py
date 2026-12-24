"""Evidence-based root cause investigation (hybrid: rules + correlation + logs + dependencies + ML).

Rules of the engine:
* every candidate cause must reference stored evidence records;
* an ML classification can only *support* a cause that already has non-ML evidence;
* "confirmed" is never assigned automatically - only an administrator can confirm;
* insufficient evidence => "unknown".
"""
from __future__ import annotations

import logging
import re
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import (Alert, Anomaly, Evidence, Incident, InfraEvent, Investigation, LogEntry, MetricSample,
                      Prediction, ProcessSnapshot, Recommendation, Server, Service, ServiceCheck, utcnow)
from . import graph, incidents, knowledge, ml_client, prometheus, settings_store

log = logging.getLogger("vorzex.rca")

LOG_PATTERNS: dict[str, re.Pattern] = {
    "memory_exhaustion": re.compile(r"out of memory|oom[- _]?kill|cannot allocate memory|OutOfMemoryError|MemoryError", re.I),
    "disk_saturation": re.compile(r"no space left on device|disk quota exceeded|ENOSPC|disk full", re.I),
    "db_connection_saturation": re.compile(r"too many connections|remaining connection slots|connection pool (?:is )?(?:exhausted|timeout)|timeout acquiring|could not obtain (?:a )?connection|connection is not available", re.I),
    "network_issue": re.compile(r"connection refused|no route to host|network is unreachable|name resolution|ECONNRESET|connection reset", re.I),
    "app_degradation": re.compile(r"timed? ?out|timeout|slow request|deadline exceeded", re.I),
}

SYMPTOM_CAUSES = {"app_degradation"}

STEPS = [
    "Receive alert or anomaly", "Identify affected component", "Collect relevant metrics",
    "Retrieve application and system logs", "Examine recent infrastructure events", "Correlate related symptoms",
    "Examine service dependencies", "Identify possible root causes", "Assign evidence-based confidence",
    "Generate recommendations",
]


class _Collector:
    def __init__(self, db: Session, inv: Investigation):
        self.db, self.inv = db, inv
        self.items: list[tuple[Evidence, str | None, int]] = []  # (evidence, cause, strength)

    def add(self, kind: str, key: str, summary: str, data: dict, cause: str | None = None, strength: int = 1, ts=None):
        ev = Evidence(investigation_id=self.inv.id, kind=kind, key=key, summary=summary[:500], data=data,
                      ts=ts or utcnow())
        self.db.add(ev)
        self.items.append((ev, cause, strength))
        return ev


def _step(inv: Investigation, idx: int, status: str, detail: str) -> None:
    steps = list(inv.steps or [{"name": n, "status": "pending", "detail": ""} for n in STEPS])
    steps[idx] = {"name": STEPS[idx], "status": status, "detail": detail}
    inv.steps = steps


def run(db: Session, incident_id: int) -> Investigation:
    incident = db.get(Incident, incident_id)
    if incident is None:
        raise ValueError("incident not found")
    inv = Investigation(incident_id=incident.id, status="collecting_evidence",
                        steps=[{"name": n, "status": "pending", "detail": ""} for n in STEPS])
    db.add(inv)
    if incident.status in ("pending", "unresolved", "probable_cause"):
        incident.status = "collecting_evidence"
    incidents.add_event(db, incident, "investigation_started", "Automated root cause investigation started")
    db.flush()
    ev = _Collector(db, inv)
    thresholds = settings_store.get(db, "thresholds")
    since = incident.opened_at - timedelta(minutes=60)
    server = db.get(Server, incident.server_id) if incident.server_id else None

    # 1. alerts
    alerts = db.scalars(select(Alert).where(Alert.incident_id == incident.id)).all()
    for a in alerts:
        ev.add("event", f"alert:{a.rule}", f"Alert {a.code}: {a.title} ({a.severity}, seen {a.occurrences}x)",
               {"alert_id": a.id, "rule": a.rule, "metric": a.metric}, ts=a.first_seen)
    _step(inv, 0, "done", f"{len(alerts)} alert(s) attached to {incident.code}")

    # 2. affected component
    services = db.scalars(select(Service).where(Service.server_id == server.id)).all() if server else []
    unhealthy = [s for s in services if s.status in graph.UNHEALTHY]
    _step(inv, 1, "done", f"Server: {server.name if server else 'n/a'}; services on it: {len(services)}, "
                          f"unhealthy: {', '.join(s.name for s in unhealthy) or 'none'}")

    # Monitoring self-check: is this a failure of Vorzex's own pipeline?
    # agent servers push their data and do not depend on Prometheus
    prom_ok, prom_err = (True, "") if (not server or server.is_demo or server.source == "agent") else prometheus.ready()
    if not prom_ok:
        ev.add("event", "prometheus_down", f"Prometheus is not ready ({prom_err}); metric gaps may be a monitoring "
                                           f"failure, not an infrastructure failure", {"error": prom_err},
               cause="monitoring_failure", strength=3)

    # 3. metrics
    samples = db.scalars(select(MetricSample).where(MetricSample.server_id == (server.id if server else -1),
                                                    MetricSample.ts >= since).order_by(MetricSample.ts)).all()
    if server and server.status == "offline" and prom_ok:
        ev.add("metric", "up", f"{server.name} is not answering Prometheus scrapes (up=0)",
               {"status_reason": server.status_reason}, cause="host_unreachable", strength=3)
    if samples:
        def peak(attr):
            vals = [getattr(s, attr) for s in samples if getattr(s, attr) is not None]
            return (max(vals), sum(vals) / len(vals), len(vals)) if vals else (None, None, 0)
        checks = [
            ("mem_pct", "mem_warning", "memory_exhaustion", "Memory utilisation", "%"),
            ("swap_pct", None, "memory_exhaustion", "Swap usage", "%"),
            ("disk_pct", "disk_warning", "disk_saturation", "Disk utilisation", "%"),
            ("cpu_pct", "cpu_warning", "cpu_saturation", "CPU utilisation", "%"),
            ("resp_ms", "resp_ms_warning", "app_degradation", "Response time (symptom)", " ms"),
            ("err_rate", "err_rate_warning", "app_degradation", "Error rate (symptom)", "%"),
        ]
        for attr, tkey, cause, label, unit in checks:
            mx, avg, n = peak(attr)
            if mx is None:
                continue
            limit = thresholds.get(tkey, 85) if tkey else 50
            if mx >= limit:
                crit = thresholds.get(tkey.replace("warning", "critical"), 101) if tkey else 101
                strength = 2 if (mx >= crit or (avg is not None and avg >= limit)) else 1
                if cause in SYMPTOM_CAUSES:
                    strength = 1
                ev.add("metric", attr, f"{label} peaked at {mx:,.1f}{unit} (avg {avg:,.1f}{unit}, threshold "
                                       f"{limit}{unit}, {n} samples)",
                       {"peak": mx, "avg": avg, "threshold": limit, "samples": n}, cause=cause, strength=strength)
        if server and server.cpu_cores:
            mx, avg, n = peak("load1")
            if mx is not None and mx > server.cpu_cores * 1.5:
                ev.add("metric", "load1", f"Load average {mx:.2f} exceeds 1.5x the {server.cpu_cores} CPU cores",
                       {"peak": mx, "cores": server.cpu_cores}, cause="cpu_saturation", strength=1)
        mx, avg, n = peak("net_err_ps")
        if mx and mx > 1:
            ev.add("metric", "net_err_ps", f"Network packet errors up to {mx:.1f}/s",
                   {"peak": mx}, cause="network_issue", strength=1)
    _step(inv, 2, "done", f"{len(samples)} metric samples examined since {since:%H:%M} UTC")

    # 4. logs
    logs = db.scalars(select(LogEntry).where(LogEntry.ts >= since,
                                             (LogEntry.server_id == (server.id if server else -1)))
                      .order_by(LogEntry.ts.desc()).limit(2000)).all()
    log_hits: dict[str, list[LogEntry]] = {}
    for entry in logs:
        for cause, pat in LOG_PATTERNS.items():
            if pat.search(entry.message):
                log_hits.setdefault(cause, []).append(entry)
    for cause, hits in log_hits.items():
        sample = hits[:5]
        ev.add("log", f"log:{cause}", f"{len(hits)} log line(s) match {knowledge.CAUSES[cause]['label'].lower()} "
                                      f"patterns, e.g. \"{sample[0].message[:140]}\"",
               {"count": len(hits), "examples": [{"ts": h.ts.isoformat(), "source": h.source, "message": h.message[:300]}
                                                 for h in sample]},
               cause=cause, strength=2 if len(hits) >= 3 else 1)
    _step(inv, 3, "done", f"{len(logs)} log lines scanned, {sum(len(v) for v in log_hits.values())} matched known patterns")

    # 5. infrastructure events
    events = db.scalars(select(InfraEvent).where(InfraEvent.ts >= since - timedelta(hours=1),
                                                 InfraEvent.server_id == (server.id if server else -1))
                        .order_by(InfraEvent.ts.desc()).limit(50)).all()
    for e in events[:10]:
        ev.add("event", f"event:{e.kind}", f"{e.ts:%H:%M} UTC {e.kind}: {e.message[:200]}", {"kind": e.kind}, ts=e.ts)
    _step(inv, 4, "done", f"{len(events)} infrastructure event(s) in the window")

    # 6. correlate anomalies / predictions
    anomalies = db.scalars(select(Anomaly).where(Anomaly.server_id == (server.id if server else -1),
                                                 Anomaly.detected_at >= since)).all()
    hosts_db = any(s.kind == "database" for s in services)
    for a in anomalies:
        cause = knowledge.FINDING_TO_CAUSE.get(a.metric)
        if a.metric == "tcp_conns" and hosts_db:
            cause = "db_connection_saturation"
        ev.add("anomaly", f"anomaly:{a.metric}", f"{a.code}: {a.evidence.get('explanation', a.metric)} [{a.method}]",
               {"anomaly_id": a.id, "severity": a.severity, "method": a.method}, cause=cause,
               strength=2 if a.severity in ("high", "critical") else 1, ts=a.detected_at)
    preds = db.scalars(select(Prediction).where(Prediction.server_id == (server.id if server else -1),
                                                Prediction.created_at >= since - timedelta(hours=6),
                                                Prediction.risk_level == "high")).all()
    for p in preds:
        ev.add("prediction", f"prediction:{p.category}", f"Earlier {p.method} prediction: {p.category} risk {p.risk_level}",
               {"prediction_id": p.id}, cause=knowledge.FINDING_TO_CAUSE.get(p.category), strength=1, ts=p.created_at)
    _step(inv, 5, "done", f"{len(anomalies)} anomaly record(s), {len(preds)} high-risk prediction(s) correlated")

    # 7. dependencies
    dep = graph.analyse(db, {s.id for s in services} if services else None)
    services_by_id, depends_on, dependents = graph.load(db)
    for root in dep["root_components"]:
        impacted = graph.downstream_impact(root["id"], dependents)
        bad_dependents = [services_by_id[i].name for i in impacted if services_by_id[i].status in graph.UNHEALTHY]
        if root["server_id"] != (server.id if server else None) or bad_dependents:
            cause = "dependency_failure"
            if root["kind"] == "database" and (log_hits.get("db_connection_saturation") or len(bad_dependents) >= 2):
                cause = "db_connection_saturation"
            ev.add("dependency", f"dependency:{root['name']}",
                   f"Upstream {root['kind']} '{root['name']}' is {root['status']}; "
                   f"{len(bad_dependents)} dependent service(s) also unhealthy: {', '.join(bad_dependents) or 'none'}",
                   {"root": root, "unhealthy_dependents": bad_dependents},
                   cause=cause, strength=2 if bad_dependents else 1)
    for s in unhealthy:
        last = db.scalars(select(ServiceCheck).where(ServiceCheck.service_id == s.id, ServiceCheck.ok.is_(False))
                          .order_by(ServiceCheck.ts.desc()).limit(3)).all()
        if last:
            errs = "; ".join(sorted({c.error or f'HTTP {c.status_code}' for c in last}))[:200]
            cause = "network_issue" if LOG_PATTERNS["network_issue"].search(errs) else (
                "app_degradation" if LOG_PATTERNS["app_degradation"].search(errs) else None)
            ev.add("probe", f"probe:{s.name}", f"Health probe of {s.name} failing: {errs}",
                   {"service_id": s.id, "errors": errs}, cause=cause, strength=1)
    inv.affected = dep
    _step(inv, 6, "done", f"Roots: {', '.join(dep['investigate_first']) or 'none'}; "
                          f"affected: {len(dep['affected_services'])}")

    # Processes (agent servers): which process dominated, and did it start shortly before the problem?
    if server:
        _process_evidence(db, ev, server, incident, samples)

    # ML classification (supporting only)
    if ml_client.is_available(db) and samples:
        last = samples[-1]
        feats = {k: getattr(last, k) for k in ("cpu_pct", "mem_pct", "swap_pct", "disk_pct", "load1", "net_in_bps",
                                                "net_out_bps", "net_err_ps", "tcp_conns", "resp_ms", "err_rate")}
        try:
            code, body, _ = ml_client.call(db, "/classify-issue", {"server_id": server.id, "features": feats})
            if code == 200 and body.get("label"):
                inv.ml_used = True
                inv.ml_note = f"{body.get('model_name', 'classifier')} {body.get('model_version', '')}: {body['label']}"
                ev.add("ml", "ml:classify", f"ML classifier suggests '{body['label']}'"
                                            + (f" (confidence {body['confidence']:.2f})" if body.get('confidence') is not None else ""),
                       body, cause=knowledge.FINDING_TO_CAUSE.get(body["label"], body["label"]
                                                                  if body["label"] in knowledge.CAUSES else None),
                       strength=1)
            else:
                inv.ml_note = f"ML classifier not used (HTTP {code}: {str(body.get('detail', ''))[:120]})"
        except ml_client.MLUnavailable as exc:
            inv.ml_note = f"ML service unavailable: {str(exc)[:150]}"
    elif not ml_client.is_available(db):
        inv.ml_note = "ML service unavailable - investigation used rules, metrics, logs and dependencies only"

    # 8/9. candidates & confidence
    db.flush()
    scores: dict[str, dict] = {}
    for e, cause, strength in ev.items:
        if not cause or cause not in knowledge.CAUSES:
            continue
        c = scores.setdefault(cause, {"score": 0, "kinds": set(), "evidence_ids": [], "non_ml": 0})
        c["score"] += strength
        c["kinds"].add(e.kind)
        c["evidence_ids"].append(e.id)
        if e.kind != "ml":
            c["non_ml"] += strength
    candidates = []
    for cause, c in scores.items():
        if c["non_ml"] == 0:
            continue  # ML alone may not establish a cause
        independent = len(c["kinds"] - {"ml"})
        conf = "probable" if (c["score"] >= 4 and independent >= 2) else "suspected" if c["score"] >= 2 else "unknown"
        candidates.append({"cause": cause, "label": knowledge.CAUSES[cause]["label"], "score": c["score"],
                           "confidence": conf, "evidence_kinds": sorted(c["kinds"]), "evidence_ids": c["evidence_ids"]})
    # Symptom-level explanations (e.g. "latency degradation") rank below any resource/dependency cause
    # that has real support, so the engine points at the source instead of the symptom.
    rank = {"probable": 0, "suspected": 1, "unknown": 2}
    has_real_cause = any(c["cause"] not in SYMPTOM_CAUSES and c["confidence"] != "unknown" for c in candidates)
    candidates.sort(key=lambda x: (has_real_cause and x["cause"] in SYMPTOM_CAUSES,
                                   rank[x["confidence"]], -x["score"], x["cause"]))
    _step(inv, 7, "done", f"{len(candidates)} candidate cause(s) with supporting evidence")

    top = candidates[0] if candidates else None
    if top and len(candidates) > 1 and candidates[1]["score"] == top["score"] and top["confidence"] == "probable":
        top = dict(top, confidence="suspected")  # tie => do not over-claim
    inv.candidates = candidates
    if top and top["confidence"] != "unknown":
        inv.root_cause, inv.root_cause_label, inv.confidence = top["cause"], top["label"], top["confidence"]
        inv.summary = (f"{top['confidence'].capitalize()} root cause: {top['label']}, supported by "
                       f"{len(top['evidence_ids'])} evidence record(s) ({', '.join(top['evidence_kinds'])}).")
    else:
        inv.root_cause, inv.root_cause_label, inv.confidence = "", "Unknown", "unknown"
        inv.summary = "Insufficient evidence to identify a root cause. More data (logs, dependencies) is needed."
    _step(inv, 8, "done", f"Confidence: {inv.confidence}")

    # 10. recommendations
    recs = 0
    for cand in candidates[:3]:
        if cand["confidence"] == "unknown" or (has_real_cause and cand["cause"] in SYMPTOM_CAUSES):
            continue
        kb = knowledge.CAUSES[cand["cause"]]
        exists = db.scalar(select(Recommendation).where(Recommendation.incident_id == incident.id,
                                                        Recommendation.rule_key == cand["cause"]))
        if exists:
            continue
        evid = [e.summary for e, c, _ in ev.items if c == cand["cause"]][:4]
        db.add(Recommendation(incident_id=incident.id, investigation_id=inv.id, rule_key=cand["cause"],
                              issue=f"{kb['label']} ({cand['confidence']})", evidence_summary="\n".join(evid),
                              action=kb["action"], benefit=kb["benefit"], risk=kb["risk"], is_demo=incident.is_demo))
        recs += 1
    _step(inv, 9, "done", f"{recs} advisory recommendation(s) created (no automatic remediation)")

    inv.status, inv.finished_at = "completed", utcnow()
    inv.diagnosis_status = "resolved" if incident.status == "resolved" else (
        "identified" if inv.confidence in ("probable", "confirmed") else "unconfirmed")
    db.flush()
    from . import diagnosis
    inv.diagnosis = diagnosis.build(db, inv)
    if incident.status not in ("confirmed", "resolved"):
        incident.status = "probable_cause" if inv.confidence == "probable" else "unresolved"
    incidents.add_event(db, incident, "investigation_completed",
                        f"Investigation {inv.code}: {inv.root_cause_label} ({inv.confidence})")
    db.commit()
    incidents.persist_report(db, incident)
    return inv


def _process_evidence(db: Session, ev: "_Collector", server: Server, incident: Incident, samples: list) -> None:
    """Evidence from the agent's process snapshots around the incident. Correlation in time is reported as such,
    never as proof."""
    window_end = incident.opened_at + timedelta(minutes=10)
    snap = db.scalar(select(ProcessSnapshot).where(ProcessSnapshot.server_id == server.id,
                                                   ProcessSnapshot.ts <= window_end,
                                                   ProcessSnapshot.ts >= incident.opened_at - timedelta(minutes=30))
                     .order_by(ProcessSnapshot.ts.desc()).limit(1))
    if not snap:
        return
    cores = max(server.cpu_cores or 1, 1)
    onset = _onset(samples, incident)
    earlier = db.scalar(select(ProcessSnapshot).where(ProcessSnapshot.server_id == server.id,
                                                      ProcessSnapshot.ts < (onset or incident.opened_at) - timedelta(minutes=1))
                        .order_by(ProcessSnapshot.ts.desc()).limit(1))
    earlier_pids = {p["pid"] for p in (earlier.top_cpu + earlier.top_mem)} if earlier else set()
    total_cpu = (samples[-1].cpu_pct if samples and samples[-1].cpu_pct is not None else None)

    def started_note(p: dict) -> tuple[str, int]:
        if not p.get("started_at") or not onset:
            return "", 0
        started = datetime.fromtimestamp(p["started_at"], timezone.utc)
        mins = (onset - started).total_seconds() / 60
        if -2 <= mins <= 30:
            return f"; it started at {started:%H:%M} UTC, {max(mins, 0):.0f} min before the problem began", 1
        return f"; it has been running since {started:%Y-%m-%d %H:%M} UTC (before the problem)", 0

    top = (snap.top_cpu or [None])[0]
    if top and top.get("cpu_pct", 0) >= 40:
        share = top["cpu_pct"] / cores
        note, recent = started_note(top)
        dominant = total_cpu is not None and total_cpu > 0 and share >= 0.5 * total_cpu
        ev.add("process", f"process:cpu:{top['pid']}",
               f"Process {top['name']} (PID {top['pid']}) used {top['cpu_pct']:.0f}% of one core "
               f"({share:.0f}% of all {cores} cores)" + note
               + ("" if top["pid"] in earlier_pids or not earlier else "; it was not among the busiest processes before"),
               {"process": top, "cores": cores, "server_cpu_pct": total_cpu, "snapshot_ts": snap.ts.isoformat()},
               cause="process_cpu", strength=(2 if dominant else 1) + recent, ts=snap.ts)
    topm = (snap.top_mem or [None])[0]
    if topm and topm.get("mem_pct", 0) >= 30:
        note, recent = started_note(topm)
        ev.add("process", f"process:mem:{topm['pid']}",
               f"Process {topm['name']} (PID {topm['pid']}) used {topm['mem_pct']:.0f}% of memory "
               f"({topm['rss'] / 1e9:.2f} GB)" + note,
               {"process": topm, "snapshot_ts": snap.ts.isoformat()},
               cause="process_memory", strength=(2 if topm["mem_pct"] >= 50 else 1) + recent, ts=snap.ts)


def _onset(samples: list, incident: Incident):
    """First sample of the run of high CPU / memory that ends at the incident (when the problem began)."""
    onset = None
    for s in reversed([x for x in samples if x.ts <= incident.opened_at + timedelta(minutes=5)]):
        high = (s.cpu_pct or 0) >= 80 or (s.mem_pct or 0) >= 85
        if not high:
            break
        onset = s.ts
    return onset or incident.opened_at
