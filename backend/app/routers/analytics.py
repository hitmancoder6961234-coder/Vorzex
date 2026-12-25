import csv
import io
from collections import Counter
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException
from fastapi.responses import StreamingResponse
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import current_user
from ..models import Alert, Anomaly, Incident, MetricSample, Prediction, Server, User
from .servers import SERIES_FIELDS, bucketize
from .util import time_window

router = APIRouter(prefix="/api/analytics", tags=["analytics"])


def _day(dt):
    return dt.strftime("%Y-%m-%d")


@router.get("/history")
def history(metric: str = "cpu_pct", server_ids: str | None = None, window=Depends(time_window),
            db: Session = Depends(get_db), _: User = Depends(current_user)):
    if metric not in SERIES_FIELDS:
        raise HTTPException(422, "unknown metric")
    start, end = window
    servers = db.scalars(select(Server).order_by(Server.name)).all()
    if server_ids:
        wanted = {int(x) for x in server_ids.split(",") if x.strip().isdigit()}
        servers = [s for s in servers if s.id in wanted]
    out = []
    for s in servers[:8]:
        rows = db.scalars(select(MetricSample).where(MetricSample.server_id == s.id, MetricSample.ts.between(start, end))
                          .order_by(MetricSample.ts)).all()
        pts = bucketize(rows, [metric], start, end, points=200)
        vals = [getattr(r, metric) for r in rows if getattr(r, metric) is not None]
        out.append({"server_id": s.id, "server_name": s.name, "is_demo": s.is_demo, "points": pts,
                    "stats": {"min": min(vals) if vals else None, "max": max(vals) if vals else None,
                              "avg": sum(vals) / len(vals) if vals else None, "samples": len(vals),
                              "p95": sorted(vals)[int(0.95 * (len(vals) - 1))] if vals else None}})
    return {"metric": metric, "series": out}


@router.get("/frequency")
def frequency(window=Depends(time_window), server_id: int | None = None, severity: str | None = None,
              db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    def q(model, col, sev_col=None):
        stmt = select(model).where(col.between(start, end))
        if server_id:
            stmt = stmt.where(model.server_id == server_id)
        if severity and sev_col is not None:
            stmt = stmt.where(sev_col == severity)
        return db.scalars(stmt).all()
    alerts = q(Alert, Alert.first_seen, Alert.severity)
    anomalies = q(Anomaly, Anomaly.detected_at, Anomaly.severity)
    preds = q(Prediction, Prediction.created_at)
    incidents = q(Incident, Incident.opened_at, Incident.severity)
    days, d = [], start
    while d <= end:
        days.append(_day(d))
        d += timedelta(days=1)
    ca, cn, cp = Counter(_day(a.first_seen) for a in alerts), Counter(_day(a.detected_at) for a in anomalies), \
        Counter(_day(p.created_at) for p in preds)
    resolved = [i for i in incidents if i.resolved_at]
    mttr = [(i.resolved_at - i.opened_at).total_seconds() / 60 for i in resolved]
    return {
        "daily": [{"day": x, "alerts": ca.get(x, 0), "anomalies": cn.get(x, 0), "predictions": cp.get(x, 0)} for x in days],
        "alerts_by_severity": dict(Counter(a.severity for a in alerts)),
        "anomalies_by_metric": dict(Counter(a.metric for a in anomalies).most_common(10)),
        "predictions_by_category": dict(Counter(p.category for p in preds)),
        "incidents": {"total": len(incidents), "resolved": len(resolved),
                      "by_status": dict(Counter(i.status for i in incidents)),
                      "mttr_minutes": round(sum(mttr) / len(mttr), 1) if mttr else None,
                      "resolution_times": [{"code": i.code, "minutes": round((i.resolved_at - i.opened_at).total_seconds() / 60, 1)}
                                           for i in resolved][:50]},
    }


def _report_rows(db: Session, start, end) -> list[dict]:
    rows = []
    for s in db.scalars(select(Server).order_by(Server.name)).all():
        samples = db.scalars(select(MetricSample).where(MetricSample.server_id == s.id, MetricSample.ts.between(start, end))).all()
        def agg(f, fn):
            vals = [getattr(x, f) for x in samples if getattr(x, f) is not None]
            return round(fn(vals), 2) if vals else None
        avg = lambda v: sum(v) / len(v)  # noqa: E731
        p95 = lambda v: sorted(v)[int(0.95 * (len(v) - 1))]  # noqa: E731
        rows.append({
            "server_id": s.id, "server": s.name, "demo": s.is_demo, "status": s.status, "samples": len(samples),
            "cpu_avg": agg("cpu_pct", avg), "cpu_p95": agg("cpu_pct", p95), "cpu_max": agg("cpu_pct", max),
            "mem_avg": agg("mem_pct", avg), "mem_max": agg("mem_pct", max),
            "disk_last": round(samples[-1].disk_pct, 2) if samples and samples[-1].disk_pct is not None else None,
            "resp_ms_avg": agg("resp_ms", avg), "resp_ms_p95": agg("resp_ms", p95),
            "err_rate_avg": agg("err_rate", avg), "availability_avg": agg("availability", avg),
            "alerts": db.query(Alert).filter(Alert.server_id == s.id, Alert.first_seen.between(start, end)).count(),
            "anomalies": db.query(Anomaly).filter(Anomaly.server_id == s.id, Anomaly.detected_at.between(start, end)).count(),
            "incidents": db.query(Incident).filter(Incident.server_id == s.id, Incident.opened_at.between(start, end)).count(),
        })
    return rows


@router.get("/report")
def report(window=Depends(time_window), db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    return {"start": start.isoformat(), "end": end.isoformat(), "rows": _report_rows(db, start, end)}


@router.get("/report.csv")
def report_csv(window=Depends(time_window), db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    rows = _report_rows(db, start, end)
    buf = io.StringIO()
    if rows:
        w = csv.DictWriter(buf, fieldnames=list(rows[0]))
        w.writeheader()
        w.writerows(rows)
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="vorzex-performance-{start:%Y%m%d}-{end:%Y%m%d}.csv"'})


@router.get("/history.csv")
def history_csv(server_id: int, window=Depends(time_window), db: Session = Depends(get_db), _: User = Depends(current_user)):
    start, end = window
    s = db.get(Server, server_id)
    if not s:
        raise HTTPException(404, "Server not found")
    samples = db.scalars(select(MetricSample).where(MetricSample.server_id == s.id, MetricSample.ts.between(start, end))
                         .order_by(MetricSample.ts)).all()
    buf = io.StringIO()
    w = csv.writer(buf)
    w.writerow(["ts", "server", "demo"] + SERIES_FIELDS)
    for r in samples:
        w.writerow([r.ts.isoformat(), s.name, s.is_demo] + [getattr(r, f) for f in SERIES_FIELDS])
    return StreamingResponse(iter([buf.getvalue()]), media_type="text/csv",
                             headers={"Content-Disposition": f'attachment; filename="{s.name}-metrics.csv"'})
