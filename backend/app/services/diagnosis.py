"""AI Diagnosis: turns an investigation into a structured, plain-language diagnosis.

The explanation is built ONLY from stored evidence records. It keeps four kinds of statement apart:
  observations  - measured facts (metrics, events, logs, processes, probes)
  inferences    - what the evidence suggests (ranked candidate causes, with confidence)
  predictions   - forecasts that were active at the time
  unknowns      - evidence that is missing, so the user knows what would make the diagnosis stronger

Explainers are pluggable. "rules" (this module) needs no external service. An AI model can be added later as
another explainer: it receives the same structured dict and may only rephrase it - never add facts.
"""
from __future__ import annotations

from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import (Alert, Evidence, Incident, IncidentEvent, InfraEvent, Investigation, LogEntry, ProcessSnapshot,
                      Recommendation, Server, Service, ServiceDependency)
from . import knowledge, ml_client

EXPLAINER = {"name": "rules", "label": "Evidence-based explainer (no external AI)", "version": "1.0"}
STATUSES = ("investigating", "identified", "monitoring", "resolved", "unconfirmed")
OBSERVATION_KINDS = {"metric", "event", "log", "probe", "process", "dependency", "anomaly"}
CONFIDENCE_TEXT = {
    "confirmed": "confirmed by an administrator",
    "probable": "probable - several independent kinds of evidence point to it",
    "suspected": "suspected - some evidence points to it, but it is not strong enough to call it identified",
    "unknown": "unknown - not enough evidence",
}
IMPACT = {
    "process_cpu": "Other services on this server get less CPU time, so requests slow down; if the load keeps "
                   "growing the server can become unresponsive.",
    "process_memory": "The server may start swapping (everything slows down) and the kernel may kill processes "
                      "when memory runs out.",
    "memory_exhaustion": "Swapping slows everything down and the kernel may kill processes (OOM).",
    "cpu_saturation": "Requests queue up and response times rise for everything on the server.",
    "disk_saturation": "Writes start failing (logs, databases, uploads) and databases can be damaged.",
    "db_connection_saturation": "New requests that need the database wait or fail.",
    "dependency_failure": "Every service that depends on the failing one is degraded too.",
    "network_issue": "Connections fail or time out between this server and others.",
    "app_degradation": "Users see slow or failed requests.",
    "host_unreachable": "Everything running on this server is unavailable.",
    "monitoring_failure": "Vorzex is partly blind: metrics may be missing although the server itself may be fine.",
}


def _fmt(dt) -> str:
    return dt.strftime("%Y-%m-%d %H:%M UTC") if dt else "-"


def build(db: Session, inv: Investigation) -> dict:
    incident = db.get(Incident, inv.incident_id)
    server = db.get(Server, incident.server_id) if incident and incident.server_id else None
    evidence = db.scalars(select(Evidence).where(Evidence.investigation_id == inv.id).order_by(Evidence.ts)).all()
    by_id = {e.id: e for e in evidence}
    recs = db.scalars(select(Recommendation).where(Recommendation.investigation_id == inv.id)).all()
    alerts = db.scalars(select(Alert).where(Alert.incident_id == incident.id)).all() if incident else []

    observations = [{"kind": e.kind, "text": e.summary, "ts": e.ts.isoformat() if e.ts else None}
                    for e in evidence if e.kind in OBSERVATION_KINDS][:25]
    predictions = [{"text": e.summary, "ts": e.ts.isoformat() if e.ts else None}
                   for e in evidence if e.kind == "prediction"][:10]
    candidates = list(inv.candidates or [])
    top = candidates[0] if candidates and inv.confidence != "unknown" else None
    inferences, alternatives = [], []
    for i, c in enumerate(candidates[:5]):
        support = [by_id[x].summary for x in c.get("evidence_ids", []) if x in by_id][:4]
        item = {"cause": c["cause"], "label": c["label"], "confidence": c["confidence"],
                "confidence_text": CONFIDENCE_TEXT.get(c["confidence"], c["confidence"]), "score": c["score"],
                "evidence_kinds": c.get("evidence_kinds", []), "supporting": support}
        (inferences if i == 0 and top else alternatives).append(item)

    unknowns = _missing(db, server, inv, evidence)
    actions = []
    for c in ([top] if top else []) + [a for a in candidates[1:3] if a["confidence"] != "unknown"]:
        kb = knowledge.CAUSES.get(c["cause"])
        if kb:
            actions.append({"for": kb["label"], "action": kb["action"], "risk": kb["risk"],
                            "priority": "high" if c is top else "medium"})
    if not actions:
        actions.append({"for": "Gather more evidence", "priority": "high", "risk": "",
                        "action": "Look at the busiest processes and the system log on the server around the time of "
                                  "the alert; " + (unknowns[0]["how"] if unknowns else "re-run the analysis later.")})

    severity = incident.severity if incident else "info"
    what = alerts[0].title if alerts else (incident.title if incident else "Abnormal behaviour")
    narrative = _narrative(server, incident, alerts, top, evidence, by_id, unknowns)
    return {
        "title": incident.title if incident else what,
        "server": {"id": server.id, "name": server.name, "source": server.source} if server else None,
        "severity": severity,
        "detected_at": incident.opened_at.isoformat() if incident else None,
        "description": f"{what}. {len(alerts)} related alert(s) were grouped into {incident.code}." if incident else what,
        "most_likely_cause": inferences[0] if inferences else None,
        "observations": observations,
        "inferences": inferences,
        "alternatives": alternatives,
        "predictions": predictions,
        "unknowns": unknowns,
        "actions": actions,
        "impact": IMPACT.get(top["cause"], "") if top else "Unclear until the cause is known.",
        "narrative": narrative,
        "timeline": timeline(db, incident, inv, server) if incident else [],
        "explainer": EXPLAINER,
        "read_only": True,
    }


def _missing(db: Session, server: Server | None, inv: Investigation, evidence: list[Evidence]) -> list[dict]:
    kinds = {e.kind for e in evidence}
    out = []
    if server and server.source != "agent":
        out.append({"what": "Process-level data",
                    "how": "install the Vorzex agent on this server to see which process caused the problem"})
    elif server and "process" not in kinds:
        out.append({"what": "A busy process at the time", "how": "no single process stood out in the agent's reports"})
    if "log" not in kinds:
        out.append({"what": "Matching log lines", "how": "send application logs to Vorzex (log ingest) or enable "
                                                         "system events in the agent"})
    if server and not db.scalar(select(ServiceDependency.id).join(Service, Service.id == ServiceDependency.source_id)
                                .where(Service.server_id == server.id).limit(1)):
        out.append({"what": "Service dependencies", "how": "register the services on this server and how they "
                                                           "depend on each other (Dependencies page)"})
    if not inv.ml_used:
        out.append({"what": "ML classification", "how": "connect the ML service (AI Model API page) - optional, the "
                                                        "diagnosis does not depend on it"})
    return out


def _narrative(server, incident, alerts, top, evidence, by_id, unknowns) -> str:
    name = server.name if server else "the system"
    parts = []
    if alerts:
        parts.append(f"On {name}, Vorzex detected: {alerts[0].title.split(': ', 1)[-1]}"
                     f" (first seen {_fmt(alerts[0].first_seen)}).")
    if top:
        support = [by_id[x].summary for x in top.get("evidence_ids", []) if x in by_id]
        proc = next((s for s in support if s.startswith("Process ")), None)
        parts.append(f"The strongest explanation supported by the evidence is: {top['label'].lower()} "
                     f"({CONFIDENCE_TEXT.get(top['confidence'], top['confidence']).split(' - ')[0]}).")
        if proc:
            parts.append(proc + ".")
            parts.append("This process is the strongest identified contributor, but the reason it is so busy "
                         "(expected workload, a bug, or an unexpected task) is not confirmed by the data Vorzex has.")
        elif support:
            parts.append("Main evidence: " + "; ".join(support[:2]) + ".")
        if top["confidence"] != "confirmed":
            parts.append("Things happening at the same time are not proof that one caused the other.")
    else:
        parts.append("Vorzex could not yet determine a root cause - there is not enough evidence.")
        if unknowns:
            parts.append("What would help: " + "; ".join(u["what"].lower() for u in unknowns[:3]) + ".")
    return " ".join(parts)


def timeline(db: Session, incident: Incident, inv: Investigation, server: Server | None) -> list[dict]:
    """What happened around the incident, oldest first (server events, process starts, logs, alerts, analysis)."""
    start, end = incident.opened_at - timedelta(minutes=60), (incident.resolved_at or incident.opened_at) + timedelta(minutes=30)
    items: list[dict] = []
    if server:
        for e in db.scalars(select(InfraEvent).where(InfraEvent.server_id == server.id, InfraEvent.ts.between(start, end))
                            .order_by(InfraEvent.ts).limit(30)).all():
            items.append({"ts": e.ts, "kind": "event", "text": e.message})
        for l in db.scalars(select(LogEntry).where(LogEntry.server_id == server.id, LogEntry.ts.between(start, end),
                                                   LogEntry.level.in_(("error", "critical", "warning")))
                            .order_by(LogEntry.ts).limit(15)).all():
            items.append({"ts": l.ts, "kind": "log", "text": f"[{l.source or 'log'}] {l.message[:200]}"})
        snap = db.scalar(select(ProcessSnapshot).where(ProcessSnapshot.server_id == server.id,
                                                       ProcessSnapshot.ts.between(start, end))
                         .order_by(ProcessSnapshot.ts.desc()).limit(1))
        if snap:
            from datetime import datetime, timezone
            seen = set()
            for p in (snap.top_cpu or [])[:3] + (snap.top_mem or [])[:2]:
                if p["pid"] in seen or not p.get("started_at"):
                    continue
                seen.add(p["pid"])
                st = datetime.fromtimestamp(p["started_at"], timezone.utc)
                if start <= st <= end:
                    items.append({"ts": st, "kind": "process",
                                  "text": f"Process {p['name']} (PID {p['pid']}) started - now {p['cpu_pct']:.0f}% CPU, "
                                          f"{p['mem_pct']:.0f}% memory"})
    for a in db.scalars(select(Alert).where(Alert.incident_id == incident.id)).all():
        items.append({"ts": a.first_seen, "kind": "alert", "text": f"Alert {a.code}: {a.title} ({a.severity})"})
    for e in db.scalars(select(IncidentEvent).where(IncidentEvent.incident_id == incident.id)
                        .order_by(IncidentEvent.ts).limit(20)).all():
        if e.kind in ("alert_linked",):
            continue
        items.append({"ts": e.ts, "kind": "analysis" if "investigation" in e.kind else "incident", "text": e.message})
    items.sort(key=lambda x: x["ts"])
    return [{**i, "ts": i["ts"].isoformat()} for i in items[-40:]]


def ensure(db: Session, inv: Investigation) -> dict:
    """Diagnosis for investigations made before this feature existed."""
    if not inv.diagnosis and inv.status == "completed":
        inv.diagnosis = build(db, inv)
        db.commit()
    return inv.diagnosis or {}


def explainer_status(db: Session) -> dict:
    return {**EXPLAINER, "ml_connected": ml_client.is_available(db)}
