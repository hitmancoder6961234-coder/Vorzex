"""Statistical baseline anomaly detection that runs on the main server.

This is deliberately *not* ML: it is a cheap robust-statistics screen (median / MAD)
with workload context (time-of-day history) and minimum absolute deltas, so a
single high reading is not automatically an anomaly. ML detection (Isolation
Forest) runs on the separate ML laptop and is recorded with its own method name.
"""
from __future__ import annotations

import statistics
from dataclasses import dataclass
from datetime import timedelta

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Anomaly, MetricSample, Server, utcnow
from . import settings_store

# metric -> (minimum absolute deviation that matters, human label, unit)
DETECT: dict[str, tuple[float, str, str]] = {
    "cpu_pct": (15.0, "CPU utilisation", "%"),
    "mem_pct": (10.0, "Memory utilisation", "%"),
    "swap_pct": (10.0, "Swap usage", "%"),
    "disk_pct": (5.0, "Disk utilisation", "%"),
    "load1": (1.0, "Load average (1m)", ""),
    "disk_read_bps": (2_000_000.0, "Disk read throughput", "B/s"),
    "disk_write_bps": (2_000_000.0, "Disk write throughput", "B/s"),
    "net_in_bps": (1_000_000.0, "Inbound traffic", "B/s"),
    "net_out_bps": (1_000_000.0, "Outbound traffic", "B/s"),
    "net_err_ps": (1.0, "Packet errors", "/s"),
    "tcp_conns": (50.0, "TCP connections", ""),
    "resp_ms": (250.0, "Response time", "ms"),
    "err_rate": (2.0, "Error rate", "%"),
}
METHOD = "Robust baseline (median/MAD + time-of-day context)"


@dataclass
class Finding:
    metric: str
    observed: float
    baseline: dict
    z: float
    severity: str
    evidence: dict


def _severity(z: float, observed: float, metric: str, thresholds: dict) -> str:
    crit_key = {"cpu_pct": "cpu_critical", "mem_pct": "mem_critical", "disk_pct": "disk_critical"}.get(metric)
    if crit_key and observed >= thresholds.get(crit_key, 101):
        return "critical"
    if z >= 8:
        return "high"
    if z >= 5:
        return "medium"
    return "low"


def evaluate(history: list[MetricSample], current: MetricSample, cfg: dict, thresholds: dict) -> list[Finding]:
    """Pure function: compare `current` against `history` (older samples, oldest first)."""
    findings: list[Finding] = []
    z_thr = float(cfg.get("z_threshold", 3.0))
    min_n = int(cfg.get("min_samples", 12))
    for metric, (min_abs, label, unit) in DETECT.items():
        x = getattr(current, metric)
        if x is None:
            continue
        values = [getattr(s, metric) for s in history if getattr(s, metric) is not None]
        if len(values) < min_n:
            continue
        med = statistics.median(values)
        mad = statistics.median([abs(v - med) for v in values])
        deviation = x - med
        if deviation < min_abs:  # too small to matter, whatever the z-score says
            continue
        scale = 1.4826 * mad if mad > 0 else max(statistics.pstdev(values), min_abs / 3)
        z = deviation / scale if scale > 0 else float("inf")
        if z < z_thr:
            continue
        # Workload context: same hour of day on previous days
        same_hour = [getattr(s, metric) for s in history
                     if getattr(s, metric) is not None and s.ts.hour == current.ts.hour
                     and (current.ts - s.ts) > timedelta(hours=20)]
        if len(same_hour) >= 6 and x <= max(same_hour) * 1.05:
            continue  # within what this server normally does at this hour (e.g. nightly backup)
        p95 = sorted(values)[int(0.95 * (len(values) - 1))]
        baseline = {"median": round(med, 3), "mad": round(mad, 3), "p95": round(p95, 3),
                    "samples": len(values), "window_start": history[0].ts.isoformat(),
                    "same_hour_samples": len(same_hour)}
        sev = _severity(z, x, metric, thresholds)
        findings.append(Finding(
            metric=metric, observed=float(x), baseline=baseline, z=round(min(z, 999.0), 2), severity=sev,
            evidence={"label": label, "unit": unit, "deviation": round(deviation, 3),
                      "robust_z": round(min(z, 999.0), 2), "threshold_z": z_thr, "min_abs_delta": min_abs,
                      "explanation": f"{label} {x:,.1f}{unit} vs typical {med:,.1f}{unit} "
                                     f"(robust z={min(z, 999.0):.1f} over {len(values)} samples)"}))
    return findings


def detect_for_sample(db: Session, server: Server, sample: MetricSample) -> list[Anomaly]:
    cfg = settings_store.get(db, "anomaly")
    thresholds = settings_store.get(db, "thresholds")
    history = list(reversed(db.scalars(
        select(MetricSample).where(MetricSample.server_id == server.id, MetricSample.id != sample.id,
                                   MetricSample.ts < sample.ts)
        .order_by(MetricSample.ts.desc()).limit(int(cfg.get("window", 288)) + 300)).all()))
    created: list[Anomaly] = []
    for f in evaluate(history, sample, cfg, thresholds):
        recent = db.scalar(select(Anomaly).where(
            Anomaly.server_id == server.id, Anomaly.metric == f.metric, Anomaly.status == "open",
            Anomaly.method == METHOD, Anomaly.detected_at >= utcnow() - timedelta(minutes=60)))
        if recent:  # same ongoing anomaly: update instead of duplicating
            ev = dict(recent.evidence or {})
            ev["repeat_count"] = int(ev.get("repeat_count", 1)) + 1
            ev["last_observed"] = f.observed
            ev["last_seen"] = sample.ts.isoformat()
            recent.evidence = ev
            if f.observed > (recent.observed or 0):
                recent.observed = f.observed
            continue
        a = Anomaly(server_id=server.id, detected_at=sample.ts, metric=f.metric, observed=f.observed,
                    baseline=f.baseline, severity=f.severity, method=METHOD, score=f.z,
                    evidence=f.evidence, is_demo=server.is_demo)
        db.add(a)
        created.append(a)
    db.flush()
    return created
