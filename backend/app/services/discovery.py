"""Automatic dependency discovery.

Finds probable "A depends on B" links and stores them as suggestions; a person accepts or dismisses each one, so
a wrong guess never changes the dependency graph (and the root cause analysis built on it) by itself.

Three sources of evidence, strongest first:
  * health_check        - a service's health endpoint reports on another registered service by name
                          (e.g. {"checks": {"postgresql": "ok", "redis": "ok"}})
  * failure_correlation - B went down shortly after A, more than once, in the last 14 days
  * same_server         - an application runs on the same server as a database / cache / storage service
"""
from __future__ import annotations

import json
import re
from collections import defaultdict
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import DependencySuggestion, Service, ServiceCheck, ServiceDependency, utcnow
from . import graph

WINDOW_S = 180          # B failing within 3 minutes after A counts as "after A"
MIN_SUPPORT = 2         # seen together at least twice
MIN_RATIO = 0.5         # in at least half of B's failures
LOOKBACK = timedelta(days=14)
PROVIDER_KINDS = {"database", "storage", "infrastructure"}
CONSUMER_KINDS = {"application", "backend"}
_word = re.compile(r"[^a-z0-9]+")


def _norm(name: str) -> str:
    return _word.sub("", name.lower())


def _aliases(svc: Service) -> set[str]:
    """Names a health endpoint might use for this service: "PostgreSQL" -> postgresql, postgres, pg ..."""
    n = _norm(svc.name)
    out = {n} if len(n) >= 3 else set()
    words = [w for w in _word.split(svc.name.lower()) if len(w) >= 4]
    out.update(words)
    for long, short in (("postgresql", "postgres"), ("postgresql", "pg"), ("mysql", "mariadb"),
                        ("redis", "cache"), ("rabbitmq", "amqp"), ("elasticsearch", "elastic")):
        if long in n:
            out.add(short)
    return {a for a in out if a not in {"service", "server", "worker", "app", "application", "backend", "api"}}


def _strings(payload, depth: int = 0) -> set[str]:
    """Every key and short string value inside a JSON health response, normalised."""
    out: set[str] = set()
    if depth > 4:
        return out
    if isinstance(payload, dict):
        for k, v in payload.items():
            out.add(_norm(str(k)))
            out |= _strings(v, depth + 1)
    elif isinstance(payload, list):
        for v in payload[:50]:
            out |= _strings(v, depth + 1)
    elif isinstance(payload, str) and len(payload) <= 80:
        out.add(_norm(payload))
    return out


def _upsert(db: Session, found: dict, source: Service, target: Service, method: str, confidence: float,
            evidence: str, existing: set[tuple[int, int]]) -> None:
    if source.id == target.id or (source.id, target.id) in existing or (target.id, source.id) in existing:
        return
    key = (source.id, target.id)
    cur = found.get(key)
    if cur is None or confidence > cur["confidence"]:
        found[key] = {"method": method, "confidence": round(confidence, 2), "evidence": evidence[:500]}


def from_health_payload(body: str, svc: Service, others: list[Service]) -> list[tuple[Service, str]]:
    try:
        payload = json.loads(body)
    except (ValueError, TypeError):
        return []
    tokens = _strings(payload)
    hits = []
    for o in others:
        if o.id == svc.id:
            continue
        matched = sorted(a for a in _aliases(o) if a in tokens)
        if matched:
            hits.append((o, matched[0]))
    return hits


def note_health_payload(db: Session, svc: Service, body: str) -> int:
    """Called by the service prober with the raw health response."""
    if not body or len(body) > 200_000:
        return 0
    others = db.scalars(select(Service).where(Service.id != svc.id)).all()
    hits = from_health_payload(body, svc, others)
    if not hits:
        return 0
    found: dict = {}
    existing = _existing(db)
    for o, alias in hits:
        _upsert(db, found, svc, o, "health_check", 0.9,
                f'{svc.name}\'s health check reports on "{alias}", which matches {o.name}.', existing)
    return _store(db, found)


def _existing(db: Session) -> set[tuple[int, int]]:
    return {(d.source_id, d.target_id) for d in db.scalars(select(ServiceDependency)).all()}


def _failure_onsets(db: Session) -> dict[int, list]:
    """Times each service went from healthy to failing (from the probe history)."""
    since = utcnow() - LOOKBACK
    onsets: dict[int, list] = defaultdict(list)
    last_ok: dict[int, bool] = {}
    for c in db.scalars(select(ServiceCheck).where(ServiceCheck.ts >= since)
                        .order_by(ServiceCheck.service_id, ServiceCheck.ts)).all():
        if last_ok.get(c.service_id, True) and not c.ok:
            onsets[c.service_id].append(c.ts)
        last_ok[c.service_id] = c.ok
    return onsets


def correlate(onsets: dict[int, list]) -> list[tuple[int, int, int, float]]:
    """(dependent, provider, support, ratio): the dependent tends to fail right after the provider."""
    out = []
    for b, b_times in onsets.items():
        for a, a_times in onsets.items():
            if a == b or not a_times:
                continue
            support = 0
            for t in b_times:
                if any(0 <= (t - ta).total_seconds() <= WINDOW_S for ta in a_times):
                    support += 1
            reverse = sum(1 for t in a_times if any(0 < (t - tb).total_seconds() <= WINDOW_S for tb in b_times))
            ratio = support / len(b_times)
            if support >= MIN_SUPPORT and ratio >= MIN_RATIO and support > reverse:
                out.append((b, a, support, ratio))
    return out


def discover(db: Session) -> dict:
    """Run every discovery method. Returns how many suggestions are new / pending."""
    services = {s.id: s for s in db.scalars(select(Service)).all()}
    existing = _existing(db)
    found: dict = {}

    for dependent, provider, support, ratio in correlate(_failure_onsets(db)):
        if dependent in services and provider in services:
            a, b = services[dependent], services[provider]
            _upsert(db, found, a, b, "failure_correlation", min(0.85, 0.45 + 0.1 * support + 0.2 * ratio),
                    f"{a.name} failed within {WINDOW_S // 60} minutes after {b.name} {support} time(s) in the last "
                    f"14 days ({ratio:.0%} of its failures).", existing)

    by_server: dict[int, list[Service]] = defaultdict(list)
    for s in services.values():
        if s.server_id:
            by_server[s.server_id].append(s)
    for group in by_server.values():
        consumers = [s for s in group if s.kind in CONSUMER_KINDS]
        providers = [s for s in group if s.kind in PROVIDER_KINDS or "redis" in _norm(s.name)
                     or "cache" in _norm(s.name)]
        for c in consumers:
            for p in providers:
                if c.id != p.id:
                    _upsert(db, found, c, p, "same_server", 0.35,
                            f"{c.name} ({c.kind}) runs on the same server as {p.name} ({p.kind}).", existing)

    new = _store(db, found)
    # a suggestion whose dependency now exists (added by hand) is settled
    for sug in db.scalars(select(DependencySuggestion).where(DependencySuggestion.status == "pending")).all():
        if (sug.source_id, sug.target_id) in existing:
            sug.status = "accepted"
    db.commit()
    pending = db.query(DependencySuggestion).filter(DependencySuggestion.status == "pending").count()
    return {"new": new, "pending": pending}


def _store(db: Session, found: dict) -> int:
    new = 0
    now = utcnow()
    for (src, tgt), info in found.items():
        row = db.scalar(select(DependencySuggestion).where(DependencySuggestion.source_id == src,
                                                           DependencySuggestion.target_id == tgt))
        if row is None:
            db.add(DependencySuggestion(source_id=src, target_id=tgt, first_seen=now, last_seen=now, **info))
            new += 1
        else:
            row.last_seen = now
            if row.status == "pending" and info["confidence"] >= row.confidence:
                row.method, row.confidence, row.evidence = info["method"], info["confidence"], info["evidence"]
    db.flush()
    return new


def accept(db: Session, sug: DependencySuggestion, actor: str) -> ServiceDependency:
    _, depends_on, _ = graph.load(db)
    if sug.source_id in graph._all_upstream(sug.target_id, depends_on):
        raise ValueError("Accepting this would create a cycle in the dependency graph")
    dep = db.scalar(select(ServiceDependency).where(ServiceDependency.source_id == sug.source_id,
                                                    ServiceDependency.target_id == sug.target_id))
    if dep is None:
        dep = ServiceDependency(source_id=sug.source_id, target_id=sug.target_id,
                                description=f"Discovered ({sug.method.replace('_', ' ')})")
        db.add(dep)
    sug.status, sug.decided_by = "accepted", actor
    db.flush()
    return dep
