"""Model / system evaluation computed from recorded controlled experiments (ground truth).

Nothing is estimated: if there are no experiments, metrics are returned as None ("not measured").
"""
from __future__ import annotations

import os
from datetime import timedelta

import psutil
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..models import (Anomaly, Experiment, Incident, Investigation, MetricSample, Prediction, utcnow)
from . import ml_client, prometheus, retention


def _prf(tp, fp, fn, tn=None) -> dict:
    precision = tp / (tp + fp) if (tp + fp) else None
    recall = tp / (tp + fn) if (tp + fn) else None
    f1 = (2 * precision * recall / (precision + recall)) if precision and recall else (0.0 if precision == 0 or recall == 0 else None)
    out = {"tp": tp, "fp": fp, "fn": fn, "precision": _r(precision), "recall": _r(recall), "f1": _r(f1)}
    if tn is not None:
        out["tn"] = tn
        out["false_positive_rate"] = _r(fp / (fp + tn)) if (fp + tn) else None
    return out


def _r(v):
    return round(v, 4) if isinstance(v, float) else v


def anomaly_detection(db: Session) -> dict:
    exps = db.scalars(select(Experiment)).all()
    if not exps:
        return {"measured": False, "reason": "No controlled experiments recorded yet"}
    result = {}
    by_server: dict[int, list[Experiment]] = {}
    for e in exps:
        by_server.setdefault(e.server_id, []).append(e)
    groups: dict[str, list] = {"baseline": [0, 0, 0, 0], "ml": [0, 0, 0, 0]}
    for sid, ex in by_server.items():
        start = min(e.started_at for e in ex) - timedelta(hours=24)
        end = max(e.ended_at for e in ex) + timedelta(hours=24)
        samples = db.scalars(select(MetricSample).where(MetricSample.server_id == sid, MetricSample.ts.between(start, end))).all()
        anomalies = db.scalars(select(Anomaly).where(Anomaly.server_id == sid, Anomaly.detected_at.between(start, end))).all()
        for s in samples:
            positive = any(e.started_at <= s.ts <= e.ended_at for e in ex)
            for g in groups:
                flagged = any(abs((a.detected_at - s.ts).total_seconds()) <= 150 and
                              (a.method.startswith("ML") == (g == "ml")) for a in anomalies)
                c = groups[g]
                if positive and flagged: c[0] += 1
                elif not positive and flagged: c[1] += 1
                elif positive and not flagged: c[2] += 1
                else: c[3] += 1
    for g, (tp, fp, fn, tn) in groups.items():
        result[g] = _prf(tp, fp, fn, tn) if (tp + fp) else {"measured": False, "reason": "No detections from this method in the evaluation windows", "fn": fn}
    result["measured"] = True
    result["experiments"] = len(exps)
    return result


def failure_prediction(db: Session) -> dict:
    exps = db.scalars(select(Experiment)).all()
    if not exps:
        return {"measured": False, "reason": "No controlled experiments recorded yet"}
    hits, leads, matched_preds = 0, [], set()
    total_preds = 0
    for e in exps:
        preds = db.scalars(select(Prediction).where(
            Prediction.server_id == e.server_id, Prediction.risk_level.in_(["medium", "high"]),
            Prediction.created_at.between(e.started_at - timedelta(hours=6), e.ended_at))).all()
        if preds:
            hits += 1
            first = min(p.created_at for p in preds)
            leads.append(max(0.0, (e.started_at - first).total_seconds() / 60))
            matched_preds |= {p.id for p in preds}
    servers = {e.server_id for e in exps}
    lo = min(e.started_at for e in exps) - timedelta(hours=6)
    hi = max(e.ended_at for e in exps) + timedelta(hours=6)
    total_preds = len(db.scalars(select(Prediction.id).where(Prediction.server_id.in_(servers),
                                                             Prediction.risk_level.in_(["medium", "high"]),
                                                             Prediction.created_at.between(lo, hi))).all())
    tp, fp, fn = len(matched_preds), max(0, total_preds - len(matched_preds)), len(exps) - hits
    out = _prf(tp, fp, fn) if total_preds else {"measured": False, "reason": "No predictions in the evaluation windows", "fn": fn}
    out["experiments_with_prediction"] = hits
    out["avg_lead_time_minutes"] = round(sum(leads) / len(leads), 1) if leads else None
    return out


def root_cause(db: Session) -> dict:
    exps = [e for e in db.scalars(select(Experiment)).all() if e.expected_cause]
    if not exps:
        return {"measured": False, "reason": "No experiments with an expected root cause"}
    correct = total = complete = 0
    for e in exps:
        incs = db.scalars(select(Incident).where(Incident.server_id == e.server_id,
                                                 Incident.opened_at.between(e.started_at - timedelta(minutes=10), e.ended_at))).all()
        for inc in incs:
            inv = db.scalar(select(Investigation).where(Investigation.incident_id == inc.id).order_by(Investigation.id.desc()))
            if not inv:
                continue
            total += 1
            correct += int(inv.root_cause == e.expected_cause)
            top = (inv.candidates or [{}])[0]
            complete += int(len(set(top.get("evidence_kinds", [])) - {"ml"}) >= 2)
    if not total:
        return {"measured": False, "reason": "No investigations ran during the experiment windows"}
    return {"measured": True, "investigations": total, "root_cause_accuracy": round(correct / total, 4),
            "evidence_completeness": round(complete / total, 4)}


def api_performance(db: Session) -> dict:
    stats = ml_client.recent_success_rate(db, hours=24 * 7)
    cfg = ml_client.get_config(db)
    return stats | {"status": cfg.status, "last_ok_at": cfg.last_ok_at.isoformat() if cfg.last_ok_at else None,
                    "measured": stats["requests"] > 0}


def overhead(db: Session) -> dict:
    proc = psutil.Process(os.getpid())
    out = {"backend_cpu_pct": proc.cpu_percent(interval=0.2), "backend_rss_bytes": proc.memory_info().rss,
           "database_bytes": retention.database_size(db),
           "reports_bytes": retention.dir_size(get_settings().reports_dir)}
    day = db.query(MetricSample).filter(MetricSample.ts >= utcnow() - timedelta(days=1)).count()
    out["telemetry_rows_last_24h"] = day
    try:
        q = prometheus.query_by_instance("sum(prometheus_tsdb_storage_blocks_bytes) + 0")
        out["prometheus_tsdb_bytes"] = next(iter(q.values()), None)
        q = prometheus.query_by_instance("sum(scrape_samples_scraped)")
        out["samples_per_scrape"] = next(iter(q.values()), None)
    except Exception:  # noqa: BLE001
        out["prometheus_tsdb_bytes"] = None
        out["samples_per_scrape"] = None
    return out
