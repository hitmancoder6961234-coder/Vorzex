"""Per-server report for any period: uptime, resource use, outages, incidents, alerts, busiest processes and a
comparison with the period before. `build()` returns plain JSON for the web page; `pdf()` renders the same data."""
from __future__ import annotations

import io
import os
from collections import defaultdict
from datetime import datetime, timedelta, timezone

from sqlalchemy import or_, select
from sqlalchemy.orm import Session

from .. import __version__
from ..models import Alert, Incident, Investigation, MetricSample, ProcessSnapshot, Server, utcnow
from . import settings_store

SEVERITIES = ["critical", "high", "medium", "low", "info"]

# key, label, unit, threshold keys (warning, critical) or None, higher-is-worse
METRICS = [
    ("cpu_pct", "CPU", "%", ("cpu_warning", "cpu_critical")),
    ("mem_pct", "Memory", "%", ("mem_warning", "mem_critical")),
    ("disk_pct", "Disk", "%", ("disk_warning", "disk_critical")),
    ("swap_pct", "Swap", "%", None),
    ("load1", "Load (1 min)", "", None),
    ("iowait_pct", "I/O wait", "%", None),
    ("net_in_bps", "Network in", "B/s", None),
    ("net_out_bps", "Network out", "B/s", None),
    ("resp_ms", "Response time", "ms", ("resp_ms_warning", None)),
    ("err_rate", "Error rate", "%", ("err_rate_warning", None)),
    ("temp_c", "Temperature", "°C", None),
]
SERIES = ["cpu_pct", "mem_pct", "disk_pct", "load1", "net_in_bps", "net_out_bps", "resp_ms"]
COMPARE = ["cpu_pct", "mem_pct", "disk_pct", "resp_ms", "err_rate"]


def _aware(d: datetime | None) -> datetime | None:
    if d is None:
        return None
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def _iso(d: datetime | None) -> str | None:
    return _aware(d).isoformat() if d else None


def _merge(spans: list[tuple[datetime, datetime]]) -> list[tuple[datetime, datetime]]:
    out: list[list[datetime]] = []
    for s, e in sorted(spans):
        if out and s <= out[-1][1]:
            out[-1][1] = max(out[-1][1], e)
        else:
            out.append([s, e])
    return [(s, e) for s, e in out]


def _samples(db: Session, sid: int, start: datetime, end: datetime, end_inclusive: bool = True) -> list[MetricSample]:
    upto = MetricSample.ts <= end if end_inclusive else MetricSample.ts < end
    return db.scalars(select(MetricSample).where(MetricSample.server_id == sid, MetricSample.ts >= start, upto)
                      .order_by(MetricSample.ts)).all()


def _outages(db: Session, s: Server, start: datetime, end: datetime, now: datetime) -> list[tuple[datetime, datetime]]:
    """Periods the server was down, from its server_down alerts, clipped to the window."""
    rows = db.scalars(select(Alert).where(
        Alert.server_id == s.id, Alert.rule == "server_down", Alert.first_seen <= end,
        or_(Alert.cleared_at.is_(None), Alert.cleared_at >= start))).all()
    spans = []
    for a in rows:
        a_start = _aware(a.first_seen)
        if a.cleared_at:
            a_end = _aware(a.cleared_at)
        elif a.status == "open":
            a_end = now
        else:  # acknowledged/resolved by hand without a recovery: last time it was seen down
            a_end = _aware(a.last_seen)
        a_start, a_end = max(a_start, start), min(a_end, end)
        if a_end > a_start:
            spans.append((a_start, a_end))
    return _merge(spans)


def _gaps(samples: list[MetricSample], start: datetime, end: datetime, interval_s: int) -> list[tuple[datetime, datetime]]:
    """Stretches with no data at all (longer than three collection intervals, at least 10 minutes)."""
    limit = timedelta(seconds=max(3 * interval_s, 600))
    out = []
    prev = start
    for r in samples:
        ts = _aware(r.ts)
        if ts - prev > limit:
            out.append((prev, ts))
        prev = ts
    if samples and end - prev > limit:
        out.append((prev, end))
    return out


def _stats(samples: list[MetricSample], key: str) -> dict | None:
    pts = [(getattr(r, key), r.ts) for r in samples if getattr(r, key) is not None]
    if not pts:
        return None
    vals = sorted(v for v, _ in pts)
    peak_v, peak_t = max(pts, key=lambda p: p[0])
    return {"avg": round(sum(vals) / len(vals), 2), "p95": round(vals[int(0.95 * (len(vals) - 1))], 2),
            "min": round(vals[0], 2), "max": round(peak_v, 2), "max_at": _iso(peak_t), "last": round(pts[-1][0], 2),
            "samples": len(vals)}


def _level(value: float | None, warn: float | None, crit: float | None) -> str:
    if value is None:
        return "unknown"
    if crit is not None and value >= crit:
        return "critical"
    if warn is not None and value >= warn:
        return "warning"
    return "healthy"


def _processes(db: Session, sid: int, start: datetime, end: datetime) -> dict:
    snaps = db.scalars(select(ProcessSnapshot).where(ProcessSnapshot.server_id == sid,
                                                     ProcessSnapshot.ts.between(start, end))).all()
    if not snaps:
        return {"snapshots": 0, "top_cpu": [], "top_mem": []}

    def agg(field: str, value: str) -> list[dict]:
        acc: dict[str, list[float]] = defaultdict(list)
        for sn in snaps:
            seen: dict[str, float] = {}
            for p in getattr(sn, field) or []:
                name = str(p.get("name") or "?")[:64]
                seen[name] = seen.get(name, 0.0) + float(p.get(value) or 0)  # several PIDs, same program
            for name, v in seen.items():
                acc[name].append(v)
        rows = [{"name": n, "avg": round(sum(v) / len(snaps), 2), "max": round(max(v), 2),
                 "seen_pct": round(100 * len(v) / len(snaps), 1)} for n, v in acc.items()]
        return sorted(rows, key=lambda r: -r["avg"])[:8]

    return {"snapshots": len(snaps), "top_cpu": agg("top_cpu", "cpu_pct"), "top_mem": agg("top_mem", "mem_pct")}


def _alerts(db: Session, sid: int, start: datetime, end: datetime):
    return db.scalars(select(Alert).where(
        Alert.server_id == sid, Alert.first_seen <= end,
        or_(Alert.first_seen >= start, Alert.cleared_at.is_(None), Alert.cleared_at >= start))
        .order_by(Alert.first_seen.desc())).all()


def _incidents(db: Session, sid: int, start: datetime, end: datetime):
    return db.scalars(select(Incident).where(
        Incident.server_id == sid, Incident.opened_at <= end,
        or_(Incident.opened_at >= start, Incident.resolved_at.is_(None), Incident.resolved_at >= start))
        .order_by(Incident.opened_at.desc())).all()


def _uptime(db: Session, s: Server, start: datetime, end: datetime, now: datetime):
    watched_from = max(start, _aware(s.created_at) or start)
    watched = max((end - watched_from).total_seconds(), 0)
    outages = _outages(db, s, watched_from, end, now) if watched else []
    down = sum((e - b).total_seconds() for b, e in outages)
    pct = round(100 * (1 - down / watched), 3) if watched else None
    return watched_from, watched, outages, down, pct


def _fmt_dur(sec: float) -> str:
    sec = int(round(sec))
    if sec < 60:
        return f"{sec} s"
    m, _ = divmod(sec, 60)
    h, m = divmod(m, 60)
    d, h = divmod(h, 24)
    parts = [f"{d} d" if d else "", f"{h} h" if h else "", f"{m} min" if m and not d else ""]
    return " ".join(p for p in parts if p) or "0 min"


def _fmt_val(v: float | None, unit: str) -> str:
    if v is None:
        return "-"
    if unit == "B/s":
        for u in ("B/s", "KB/s", "MB/s", "GB/s"):
            if abs(v) < 1024 or u == "GB/s":
                return f"{v:,.1f} {u}"
            v /= 1024
    if unit == "%":
        return f"{v:.1f}%"
    if unit == "ms":
        return f"{v:,.0f} ms"
    return f"{v:,.2f}{(' ' + unit) if unit else ''}"


def build(db: Session, s: Server, start: datetime, end: datetime) -> dict:
    from ..routers.servers import bucketize  # local import: routers import services

    now = utcnow()
    start, end = _aware(start), min(_aware(end), now)
    th = settings_store.get(db, "thresholds") or {}
    interval = s.monitoring_interval_s or settings_store.get(db, "monitoring_interval_s") or 300
    samples = _samples(db, s.id, start, end)

    watched_from, watched, outages, down, uptime_pct = _uptime(db, s, start, end, now)
    gaps = _gaps(samples, watched_from, end, interval)

    metrics = []
    worst = "healthy"
    rank = {"unknown": 0, "healthy": 1, "warning": 2, "critical": 3}
    for key, label, unit, tk in METRICS:
        st = _stats(samples, key)
        if not st:
            continue
        warn, crit = (th.get(tk[0]) if tk and tk[0] else None), (th.get(tk[1]) if tk and tk[1] else None)
        level = _level(st["p95"], warn, crit)         # typical high load decides the status ...
        peak_level = _level(st["max"], warn, crit)    # ... a single spike is reported separately
        if rank[level] > rank[worst]:
            worst = level
        metrics.append({"key": key, "label": label, "unit": unit, "warning": warn, "critical": crit,
                        "level": level, "peak_level": peak_level, **st})

    alerts = _alerts(db, s.id, start, end)
    by_sev = {k: 0 for k in SEVERITIES}
    for a in alerts:
        sev = "medium" if a.severity == "warning" else a.severity
        by_sev[sev] = by_sev.get(sev, 0) + 1
    incidents = _incidents(db, s.id, start, end)
    invs = {}
    if incidents:
        for inv in db.scalars(select(Investigation).where(Investigation.incident_id.in_([i.id for i in incidents]))
                              .order_by(Investigation.started_at)).all():
            invs[inv.incident_id] = inv

    # previous period of the same length
    length = end - start
    p_start, p_end = start - length, start
    prev_samples = _samples(db, s.id, p_start, p_end, end_inclusive=False)
    _, p_watched, _, p_down, p_uptime = _uptime(db, s, p_start, p_end, now)
    compare = []
    for key in COMPARE:
        cur = next((m for m in metrics if m["key"] == key), None)
        prev = _stats(prev_samples, key)
        if cur and prev:
            label, unit = next((m[1], m[2]) for m in METRICS if m[0] == key)
            delta = round(cur["avg"] - prev["avg"], 2)
            pct = round(100 * delta / prev["avg"], 1) if prev["avg"] else None
            compare.append({"key": key, "label": label, "unit": unit, "current": cur["avg"], "previous": prev["avg"],
                            "delta": delta, "delta_pct": pct})
    prev_alerts = len(_alerts(db, s.id, p_start, p_end))
    prev_incidents = len(_incidents(db, s.id, p_start, p_end))

    # overall verdict
    if outages or by_sev["critical"] or worst == "critical":
        overall = "critical"
    elif worst == "warning" or by_sev["high"] or any(i.resolved_at is None for i in incidents):
        overall = "warning"
    elif not samples:
        overall = "unknown"
    else:
        overall = "healthy"

    highlights = []
    if uptime_pct is not None and samples or outages:
        if outages:
            highlights.append(f"Online {uptime_pct:.2f}% of the time: {len(outages)} outage"
                              f"{'s' if len(outages) != 1 else ''}, {_fmt_dur(down)} down in total.")
        else:
            highlights.append("No outages: the server answered for the whole period.")
    for m in metrics:
        if m["key"] not in ("cpu_pct", "mem_pct", "disk_pct"):
            continue
        name = m["label"]
        if m["level"] in ("warning", "critical"):
            highlights.append(f"{name} was high most of the time: 95% of readings were at or below "
                              f"{_fmt_val(m['p95'], m['unit'])} (warning level {m['warning']}%).")
        elif m["peak_level"] in ("warning", "critical"):
            highlights.append(f"{name} averaged {_fmt_val(m['avg'], m['unit'])} but spiked to "
                              f"{_fmt_val(m['max'], m['unit'])}.")
        else:
            highlights.append(f"{name} stayed below the warning level (average {_fmt_val(m['avg'], m['unit'])}, "
                              f"peak {_fmt_val(m['max'], m['unit'])}).")
    others = [m["label"] for m in metrics if m["key"] not in ("cpu_pct", "mem_pct", "disk_pct")
              and m["level"] in ("warning", "critical")]
    if others:
        highlights.append(f"{' and '.join(others)} {'was' if len(others) == 1 else 'were'} above the warning level "
                          "most of the time.")
    if alerts:
        parts = [f"{n} {k}" for k, n in by_sev.items() if n]
        highlights.append(f"{len(alerts)} alert{'s' if len(alerts) != 1 else ''} raised ({', '.join(parts)}).")
    if incidents:
        open_n = sum(1 for i in incidents if i.resolved_at is None)
        highlights.append(f"{len(incidents)} incident{'s' if len(incidents) != 1 else ''} in this period"
                          f"{f', {open_n} still open' if open_n else ', all resolved'}.")
    if gaps:
        highlights.append(f"No data for {_fmt_dur(sum((e - b).total_seconds() for b, e in gaps))} "
                          f"({len(gaps)} gap{'s' if len(gaps) != 1 else ''}) - figures cover the time data arrived.")
    if not samples:
        highlights.append("No measurements were received in this period.")

    return {
        "server": {"id": s.id, "name": s.name, "hostname": s.hostname, "environment": s.environment,
                   "source": s.source, "os": s.os_name, "kernel": s.kernel, "arch": s.arch,
                   "cpu_cores": s.cpu_cores, "status": s.status, "location": s.location, "is_demo": s.is_demo,
                   "last_seen": _iso(s.last_seen)},
        "period": {"start": start.isoformat(), "end": end.isoformat(), "seconds": int(length.total_seconds()),
                   "previous_start": p_start.isoformat(), "previous_end": p_end.isoformat()},
        "generated_at": now.isoformat(),
        "overall": overall,
        "highlights": highlights,
        "uptime": {"pct": uptime_pct, "watched_s": int(watched), "down_s": int(down),
                   "outages": [{"start": b.isoformat(), "end": e.isoformat(), "seconds": int((e - b).total_seconds()),
                                "ongoing": e >= now - timedelta(seconds=5)} for b, e in outages],
                   "gaps": [{"start": b.isoformat(), "end": e.isoformat(), "seconds": int((e - b).total_seconds())}
                            for b, e in gaps],
                   "samples": len(samples), "interval_s": interval},
        "metrics": metrics,
        "series": bucketize(samples, SERIES, start, end, points=180),
        "alerts": {"total": len(alerts), "by_severity": by_sev,
                   "items": [{"id": a.id, "title": a.title, "severity": "medium" if a.severity == "warning" else a.severity,
                              "rule": a.rule, "first_seen": _iso(a.first_seen), "cleared_at": _iso(a.cleared_at),
                              "status": a.status, "occurrences": a.occurrences} for a in alerts[:50]]},
        "incidents": [{"id": i.id, "title": i.title, "severity": i.severity, "status": i.status,
                       "opened_at": _iso(i.opened_at), "resolved_at": _iso(i.resolved_at),
                       "duration_s": int(((_aware(i.resolved_at) or now) - _aware(i.opened_at)).total_seconds()),
                       "cause": invs[i.id].root_cause_label if i.id in invs else "",
                       "confidence": invs[i.id].confidence if i.id in invs else "",
                       "investigation_id": invs[i.id].id if i.id in invs else None} for i in incidents[:50]],
        "processes": _processes(db, s.id, start, end),
        "previous": {"uptime_pct": p_uptime if p_watched else None, "alerts": prev_alerts, "incidents": prev_incidents,
                     "has_data": bool(prev_samples), "compare": compare},
    }


# ---------------------------------------------------------------- PDF
LEVEL_COLORS = {"healthy": "#15803d", "warning": "#b45309", "critical": "#b91c1c", "unknown": "#64748b"}
SEV_COLORS = {"critical": "#b91c1c", "high": "#c2410c", "medium": "#b45309", "low": "#15803d", "info": "#475569"}
OVERALL_TEXT = {"healthy": "Healthy", "warning": "Needs attention", "critical": "Problems found", "unknown": "No data"}


def pdf(data: dict, tz_name: str = "UTC") -> bytes:
    from reportlab.graphics.charts.lineplots import LinePlot
    from reportlab.graphics.shapes import Drawing, Line, String
    from reportlab.lib import colors
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.pdfbase.pdfmetrics import stringWidth
    from reportlab.platypus import (BaseDocTemplate, CondPageBreak, Frame, KeepTogether, PageTemplate, Paragraph,
                                    Spacer, Table, TableStyle)

    from .backup import _esc, _txt

    try:
        from zoneinfo import ZoneInfo
        tz = ZoneInfo(tz_name)
    except Exception:  # noqa: BLE001
        tz, tz_name = timezone.utc, "UTC"

    def when(iso: str | None, fmt: str = "%d %b %Y, %H:%M") -> str:
        return datetime.fromisoformat(iso).astimezone(tz).strftime(fmt) if iso else "-"

    srv, per = data["server"], data["period"]
    NAVY, INK, MUTED, LINE, SOFT = (colors.HexColor(c) for c in ("#0b1220", "#0f172a", "#64748b", "#cbd5e1", "#f1f5f9"))
    BRAND = colors.HexColor("#2563eb")
    W, H = A4
    margin = 16 * mm
    width = W - 2 * margin
    base = ParagraphStyle("base", fontName="Helvetica", fontSize=8.8, leading=11.5, textColor=INK)
    small = ParagraphStyle("small", parent=base, fontSize=7.6, leading=9.6, textColor=MUTED)
    cell = ParagraphStyle("cell", parent=base, fontSize=7.9, leading=9.9)
    head_cell = ParagraphStyle("hcell", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    h1 = ParagraphStyle("h1", parent=base, fontName="Helvetica-Bold", fontSize=12.5, leading=16, textColor=colors.white)
    title = ParagraphStyle("title", parent=base, fontName="Helvetica-Bold", fontSize=21, leading=26, textColor=NAVY)
    logo = os.path.join(os.path.dirname(os.path.dirname(__file__)), "assets", "logo.png")
    period_text = f"{when(per['start'])}  to  {when(per['end'])}  ({tz_name})"

    def chrome(canv, doc):
        canv.saveState()
        canv.setFillColor(NAVY)
        canv.rect(0, H - 14 * mm, W, 14 * mm, stroke=0, fill=1)
        if os.path.exists(logo):
            canv.drawImage(logo, margin, H - 11.5 * mm, 9 * mm, 9 * mm, mask="auto")
        canv.setFillColor(colors.white)
        canv.setFont("Helvetica-Bold", 10.5)
        canv.drawString(margin + 11.5 * mm, H - 8.2 * mm, "VORZEX")
        canv.setFont("Helvetica", 8)
        canv.setFillColor(colors.HexColor("#94a3b8"))
        canv.drawString(margin + 30 * mm, H - 8.2 * mm, _txt(f"Server report - {srv['name']}"))
        canv.drawRightString(W - margin, H - 8.2 * mm, f"Generated {when(data['generated_at'])}")
        canv.setStrokeColor(LINE)
        canv.setLineWidth(0.5)
        canv.line(margin, 12 * mm, W - margin, 12 * mm)
        canv.setFont("Helvetica", 7.2)
        canv.setFillColor(MUTED)
        canv.drawString(margin, 8 * mm, _txt(f"Confidential - infrastructure details   |   {period_text}"))
        canv.drawRightString(W - margin, 8 * mm, f"Page {doc.page}")
        canv.restoreState()

    buf = io.BytesIO()
    doc = BaseDocTemplate(buf, pagesize=A4, leftMargin=margin, rightMargin=margin, topMargin=20 * mm,
                          bottomMargin=17 * mm, title=_txt(f"Vorzex server report - {srv['name']}"), author="Vorzex",
                          subject="Server report")
    frame = Frame(margin, 17 * mm, width, H - 37 * mm, leftPadding=0, rightPadding=0, topPadding=0, bottomPadding=0)
    doc.addPageTemplates([PageTemplate(id="page", frames=[frame], onPage=chrome)])
    story: list = []
    num = [0]

    def section(text: str):
        num[0] += 1
        band = Table([[Paragraph(_esc(f"{num[0]}.  {text}"), h1)]], colWidths=[width])
        band.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), NAVY), ("LEFTPADDING", (0, 0), (-1, -1), 9),
                                  ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                                  ("LINEBEFORE", (0, 0), (0, -1), 4, BRAND)]))
        story.extend([CondPageBreak(55 * mm), Spacer(1, 4), band, Spacer(1, 6)])

    def callout(text: str, tone: str = "info"):
        c = {"info": ("#eff6ff", "#2563eb"), "warn": ("#fffbeb", "#d97706"), "ok": ("#f0fdf4", "#16a34a"),
             "crit": ("#fef2f2", "#dc2626")}[tone]
        t = Table([[Paragraph(text, base)]], colWidths=[width])
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor(c[0])),
                               ("LINEBEFORE", (0, 0), (0, -1), 3, colors.HexColor(c[1])),
                               ("BOX", (0, 0), (-1, -1), 0.4, colors.HexColor(c[1])),
                               ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                               ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
        story.extend([t, Spacer(1, 6)])

    def colored(text: str, color: str) -> str:
        return f'<font color="{color}"><b>{_esc(text)}</b></font>'

    def table(headers, rows, widths, empty="Nothing recorded in this period."):
        if not rows:
            callout(_esc(empty), "ok")
            return
        scale = width / sum(widths)
        body = [[Paragraph(_esc(h), head_cell) for h in headers]] + \
               [[v if isinstance(v, Paragraph) else Paragraph(_esc(v), cell) for v in r] for r in rows]
        t = Table(body, colWidths=[w * scale for w in widths], repeatRows=1)
        st = [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
              ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#94a3b8")), ("INNERGRID", (0, 0), (-1, -1), 0.3, LINE),
              ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
              ("TOPPADDING", (0, 0), (-1, -1), 3.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
              ("LEFTPADDING", (0, 0), (-1, -1), 4.5), ("RIGHTPADDING", (0, 0), (-1, -1), 4.5)]
        st += [("BACKGROUND", (0, i), (-1, i), SOFT) for i in range(2, len(body), 2)]
        t.setStyle(TableStyle(st))
        story.extend([t, Spacer(1, 8)])

    def stat(label, value, sub_text, accent, w):
        inner = Table([[Paragraph(f'<font size="7.2" color="#64748b">{_esc(label.upper())}</font>', base)],
                       [Paragraph(f'<font size="16"><b>{_esc(value)}</b></font>', ParagraphStyle("v", parent=base, leading=20))],
                       [Paragraph(_esc(sub_text), small)]], colWidths=[w - 8])
        inner.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, LINE),
                                   ("LINEABOVE", (0, 0), (-1, 0), 3, colors.HexColor(accent)),
                                   ("LEFTPADDING", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 3)]))
        return inner

    def chart(title_text: str, keys: list[tuple[str, str, str]], unit: str, y_max: float | None = None,
              warn: float | None = None):
        rows = data["series"]
        t0 = datetime.fromisoformat(per["start"]).timestamp()
        t1 = datetime.fromisoformat(per["end"]).timestamp()
        lines = []
        for key, _, _ in keys:
            pts = [((datetime.fromisoformat(r["ts"]).timestamp() - t0) / 3600, r[key]) for r in rows if r.get(key) is not None]
            lines.append(pts)
        if not any(lines):
            return None
        scale_div, unit_label = 1, unit
        if unit == "B/s":
            peak = max((v for pts in lines for _, v in pts), default=0)
            scale_div, unit_label = next(((d, u) for d, u in ((1024 ** 3, "GB/s"), (1024 ** 2, "MB/s"), (1024, "KB/s"))
                                          if peak >= d), (1, "B/s"))
            lines = [[(x, v / scale_div) for x, v in pts] for pts in lines]
        cw, ch = width / 2 - 6, 52 * mm
        d = Drawing(cw, ch)
        d.add(String(0, ch - 10, _txt(title_text), fontName="Helvetica-Bold", fontSize=8.6, fillColor=INK))
        lx = cw
        for (key, label, col) in reversed(keys):
            tw = stringWidth(_txt(label), "Helvetica", 6.6) + 22
            lx -= tw
            d.add(Line(lx, ch - 7, lx + 8, ch - 7, strokeColor=colors.HexColor(col), strokeWidth=1.6))
            d.add(String(lx + 11, ch - 9.5, _txt(label), fontName="Helvetica", fontSize=6.6, fillColor=MUTED))
        lp = LinePlot()
        lp.x, lp.y, lp.width, lp.height = 30, 16, cw - 36, ch - 34
        lp.data = [pts if pts else [(0, 0)] for pts in lines]
        hours = (t1 - t0) / 3600
        lp.xValueAxis.valueMin, lp.xValueAxis.valueMax = 0, hours
        step = next((s for s in (0.25, 0.5, 1, 2, 3, 6, 12, 24, 48, 72, 168, 336, 720) if hours / s <= 6), 1440)
        lp.xValueAxis.valueSteps = [i * step for i in range(int(hours / step) + 1)]

        def xlabel(v):
            dt = datetime.fromtimestamp(t0 + v * 3600, tz)
            return dt.strftime("%H:%M") if hours <= 36 else dt.strftime("%d %b")
        lp.xValueAxis.labelTextFormat = xlabel
        lp.yValueAxis.valueMin = 0
        top = max((v for pts in lines for _, v in pts), default=1)
        lp.yValueAxis.valueMax = y_max if y_max else (top * 1.15 or 1)
        lp.yValueAxis.labelTextFormat = (lambda v: f"{v:.0f}") if lp.yValueAxis.valueMax >= 10 else (lambda v: f"{v:.1f}")
        for ax in (lp.xValueAxis, lp.yValueAxis):
            ax.labels.fontName, ax.labels.fontSize, ax.labels.fillColor = "Helvetica", 6.2, MUTED
            ax.strokeColor, ax.strokeWidth = LINE, 0.5
        lp.yValueAxis.visibleGrid, lp.yValueAxis.gridStrokeColor, lp.yValueAxis.gridStrokeWidth = 1, colors.HexColor("#e2e8f0"), 0.3
        lp.yValueAxis.visibleAxis = 0
        for i, (_, _, col) in enumerate(keys):
            lp.lines[i].strokeColor, lp.lines[i].strokeWidth = colors.HexColor(col), 1.2
            if not lines[i]:
                lp.lines[i].strokeColor = colors.transparent
        d.add(lp)
        if warn is not None and lp.yValueAxis.valueMax and warn < lp.yValueAxis.valueMax:
            y = lp.y + lp.height * warn / lp.yValueAxis.valueMax
            d.add(Line(lp.x, y, lp.x + lp.width, y, strokeColor=colors.HexColor("#d97706"), strokeWidth=0.6,
                       strokeDashArray=[2, 2]))
        d.add(String(0, 4, unit_label, fontName="Helvetica", fontSize=6.2, fillColor=MUTED))
        return d

    # ---- cover
    up = data["uptime"]
    overall = data["overall"]
    story += [Paragraph(_esc(srv["name"]), title),
              Paragraph(_esc(" - ".join(x for x in [srv.get("hostname"), srv.get("os"), srv.get("environment")] if x)
                             or "Server"), ParagraphStyle("sub", parent=base, fontSize=10, leading=13, textColor=MUTED)),
              Spacer(1, 4),
              Paragraph(f"<b>Report period:</b> {_esc(period_text)}", base), Spacer(1, 8)]
    if srv.get("is_demo"):
        callout("This server is <b>demonstration data</b>, not a real machine.", "warn")
    tone = {"healthy": "ok", "warning": "warn", "critical": "crit", "unknown": "info"}[overall]
    callout(f'<font size="11"><b>Overall: {_esc(OVERALL_TEXT[overall])}</b></font><br/>' +
            "<br/>".join(f"- {_esc(h)}" for h in data["highlights"]), tone)

    cpu = next((m for m in data["metrics"] if m["key"] == "cpu_pct"), None)
    mem = next((m for m in data["metrics"] if m["key"] == "mem_pct"), None)
    disk = next((m for m in data["metrics"] if m["key"] == "disk_pct"), None)
    cw = width / 4
    up_text = f"{up['pct']:.2f}%" if up["pct"] is not None else "-"
    stats = [
        stat("Uptime", up_text, f"{len(up['outages'])} outage(s), {_fmt_dur(up['down_s'])} down", "#16a34a" if not up["outages"] else "#dc2626", cw),
        stat("CPU average", _fmt_val(cpu and cpu["avg"], "%"), f"peak {_fmt_val(cpu and cpu['max'], '%')}", LEVEL_COLORS[cpu["level"]] if cpu else "#64748b", cw),
        stat("Memory average", _fmt_val(mem and mem["avg"], "%"), f"peak {_fmt_val(mem and mem['max'], '%')}", LEVEL_COLORS[mem["level"]] if mem else "#64748b", cw),
        stat("Disk used", _fmt_val(disk and disk["last"], "%"), f"peak {_fmt_val(disk and disk['max'], '%')}", LEVEL_COLORS[disk["level"]] if disk else "#64748b", cw),
    ]
    al, inc = data["alerts"], data["incidents"]
    stats2 = [
        stat("Incidents", str(len(inc)), f"{sum(1 for i in inc if not i['resolved_at'])} still open", "#dc2626" if inc else "#16a34a", cw),
        stat("Alerts", str(al["total"]), f"{al['by_severity'].get('critical', 0)} critical, {al['by_severity'].get('high', 0)} high", "#d97706" if al["total"] else "#16a34a", cw),
        stat("Measurements", f"{up['samples']:,}", f"every {_fmt_dur(up['interval_s'])}", "#2563eb", cw),
        stat("Data gaps", str(len(up["gaps"])), f"{_fmt_dur(sum(g['seconds'] for g in up['gaps']))} without data", "#d97706" if up["gaps"] else "#16a34a", cw),
    ]
    grid = Table([stats, stats2], colWidths=[cw] * 4)
    grid.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                              ("RIGHTPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
    story += [grid]

    info = [["Server", srv["name"]], ["Host name", srv.get("hostname") or "-"],
            ["Operating system", " ".join(x for x in [srv.get("os"), srv.get("kernel"), srv.get("arch")] if x) or "-"],
            ["CPU cores", srv.get("cpu_cores") or "-"],
            ["Monitoring", "Vorzex agent (push)" if srv.get("source") == "agent" else "Prometheus Node Exporter (pull)"],
            ["Location", srv.get("location") or "-"], ["Current status", (srv.get("status") or "unknown").capitalize()]]
    kv = Table([[Paragraph(f"<b>{_esc(k)}</b>", cell), Paragraph(_esc(v), cell)] for k, v in info], colWidths=[width * .3, width * .7])
    kv.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#94a3b8")), ("INNERGRID", (0, 0), (-1, -1), 0.3, LINE),
                            ("BACKGROUND", (0, 0), (0, -1), SOFT), ("TOPPADDING", (0, 0), (-1, -1), 3.5),
                            ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5)]))
    story += [Spacer(1, 2), kv]

    # ---- resource use
    section("Resource use")
    rows = []
    for m in data["metrics"]:
        thr = " / ".join(_fmt_val(v, m["unit"]) for v in (m["warning"], m["critical"]) if v is not None) or "-"
        rows.append([m["label"], _fmt_val(m["avg"], m["unit"]), _fmt_val(m["p95"], m["unit"]),
                     f"{_fmt_val(m['max'], m['unit'])}  ({when(m['max_at'], '%d %b %H:%M')})", thr,
                     Paragraph(colored(m["level"].capitalize(), LEVEL_COLORS[m["level"]]), cell)])
    table(["Metric", "Average", "95% of time below", "Peak (when)", "Warning / critical", "Status"], rows,
          [17, 13, 16, 26, 16, 12], "No measurements were received in this period.")
    story.append(Paragraph("Status is judged on the 95th percentile, so one short spike does not mark the whole "
                           "period red; the peak column shows the spikes.", small))
    story.append(Spacer(1, 8))
    th = {m["key"]: m for m in data["metrics"]}
    charts = [chart("CPU and memory (%)", [("cpu_pct", "CPU", "#2563eb"), ("mem_pct", "Memory", "#ea580c")], "%", 100,
                    th.get("cpu_pct", {}).get("warning")),
              chart("Disk used (%)", [("disk_pct", "Disk", "#0d9488")], "%", 100, th.get("disk_pct", {}).get("warning")),
              chart("Network traffic", [("net_in_bps", "In", "#2563eb"), ("net_out_bps", "Out", "#ea580c")], "B/s"),
              chart("Load average (1 min)", [("load1", "Load", "#7c3aed")], "")]
    charts = [c for c in charts if c]
    for i in range(0, len(charts), 2):
        pair = charts[i:i + 2] + ([""] if len(charts[i:i + 2]) == 1 else [])
        t = Table([pair], colWidths=[width / 2] * 2)
        t.setStyle(TableStyle([("LEFTPADDING", (0, 0), (-1, -1), 0), ("RIGHTPADDING", (0, 0), (-1, -1), 6),
                               ("BOX", (0, 0), (0, 0), 0.4, LINE), ("BOX", (1, 0), (1, 0), 0.4 if len(charts[i:i + 2]) == 2 else 0, LINE),
                               ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
        story += [KeepTogether([t]), Spacer(1, 6)]

    # ---- availability
    section("Availability and outages")
    if up["outages"]:
        table(["#", "Went down", "Came back", "Duration"],
              [[str(n + 1), when(o["start"]), "still down" if o["ongoing"] else when(o["end"]), _fmt_dur(o["seconds"])]
               for n, o in enumerate(up["outages"])], [6, 34, 34, 26])
    else:
        callout("No outages were recorded in this period.", "ok")
    if up["gaps"]:
        story.append(Paragraph("<b>Periods without data</b> (the server may have been up, but no measurements arrived):", base))
        story.append(Spacer(1, 4))
        table(["From", "To", "Length"], [[when(g["start"]), when(g["end"]), _fmt_dur(g["seconds"])] for g in up["gaps"][:30]],
              [38, 38, 24])

    # ---- incidents
    section("Incidents")
    table(["Incident", "Severity", "Opened", "Resolved", "Duration", "Likely cause"],
          [[f"INC-{i['id']:06d}  {i['title']}", Paragraph(colored(i["severity"].capitalize(), SEV_COLORS.get(i["severity"], "#475569")), cell),
            when(i["opened_at"]), when(i["resolved_at"]) if i["resolved_at"] else "open", _fmt_dur(i["duration_s"]),
            (f"{i['cause']} ({i['confidence']})" if i["cause"] else "-")] for i in inc],
          [30, 10, 15, 15, 10, 20], "No incidents in this period.")

    # ---- alerts
    section("Alerts")
    big = ParagraphStyle("big", parent=base, fontSize=14, leading=18)
    sev_cells = [[Paragraph(colored(k.capitalize(), SEV_COLORS[k]), cell),
                  Paragraph(f"<b>{al['by_severity'].get(k, 0)}</b>", big)] for k in SEVERITIES]
    t = Table([sev_cells], colWidths=[width / 5] * 5)
    t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, LINE), ("INNERGRID", (0, 0), (-1, -1), 0.3, LINE),
                           ("TOPPADDING", (0, 0), (-1, -1), 5), ("BOTTOMPADDING", (0, 0), (-1, -1), 6),
                           ("LEFTPADDING", (0, 0), (-1, -1), 8)]))
    story += [t, Spacer(1, 8)]
    table(["Alert", "Severity", "First seen", "Cleared", "Times"],
          [[a["title"], Paragraph(colored(a["severity"].capitalize(), SEV_COLORS.get(a["severity"], "#475569")), cell),
            when(a["first_seen"]), when(a["cleared_at"]) if a["cleared_at"] else a["status"], str(a["occurrences"])]
           for a in al["items"]], [42, 11, 18, 18, 8], "No alerts in this period.")
    if al["total"] > len(al["items"]):
        story.append(Paragraph(f"Showing the latest {len(al['items'])} of {al['total']} alerts.", small))

    # ---- processes
    pr = data["processes"]
    section("Busiest programs")
    if not pr["snapshots"]:
        callout("Program-level data comes from the Vorzex agent. "
                + ("No process snapshots were received in this period." if srv.get("source") == "agent"
                   else "This server is monitored through Prometheus, which does not report individual programs."))
    else:
        story.append(Paragraph(f"Averaged over {pr['snapshots']:,} snapshots. Only program names are collected, never "
                               "command lines.", small))
        story.append(Spacer(1, 4))
        table(["Program (CPU)", "Average CPU", "Peak CPU", "In top list"],
              [[p["name"], f"{p['avg']:.1f}%", f"{p['max']:.1f}%", f"{p['seen_pct']:.0f}% of the time"] for p in pr["top_cpu"]],
              [40, 20, 20, 20])
        table(["Program (memory)", "Average memory", "Peak memory", "In top list"],
              [[p["name"], f"{p['avg']:.1f}%", f"{p['max']:.1f}%", f"{p['seen_pct']:.0f}% of the time"] for p in pr["top_mem"]],
              [40, 20, 20, 20])

    # ---- comparison
    prev = data["previous"]
    section("Compared with the previous period")
    story.append(Paragraph(f"Previous period: {_esc(when(per['previous_start']))} to {_esc(when(per['previous_end']))}", small))
    story.append(Spacer(1, 4))
    if not prev["has_data"]:
        callout("There is no data for the previous period, so no comparison is possible yet.")
    else:
        def arrow(delta, good_when_lower=True):
            if delta is None or abs(delta) < 0.05:
                return Paragraph(colored("no change", "#64748b"), cell)
            worse = (delta > 0) == good_when_lower
            return Paragraph(colored(("up " if delta > 0 else "down ") + f"{abs(delta):.1f}%", "#b91c1c" if worse else "#15803d"), cell)
        rows = [[c["label"] + " (average)", _fmt_val(c["previous"], c["unit"]), _fmt_val(c["current"], c["unit"]),
                 arrow(c["delta_pct"])] for c in prev["compare"]]
        if up["pct"] is not None and prev["uptime_pct"] is not None:
            rows.insert(0, ["Uptime", f"{prev['uptime_pct']:.2f}%", f"{up['pct']:.2f}%",
                            arrow(up["pct"] - prev["uptime_pct"], good_when_lower=False)])
        def count_change(before, now_n):
            if before == now_n:
                return Paragraph(colored("no change", "#64748b"), cell)
            diff = now_n - before
            return Paragraph(colored(f"{'+' if diff > 0 else ''}{diff}", "#b91c1c" if diff > 0 else "#15803d"), cell)
        rows += [["Alerts", str(prev["alerts"]), str(al["total"]), count_change(prev["alerts"], al["total"])],
                 ["Incidents", str(prev["incidents"]), str(len(inc)), count_change(prev["incidents"], len(inc))]]
        table(["Measure", "Previous period", "This period", "Change"], rows, [34, 22, 22, 22])

    story += [Spacer(1, 10), Paragraph(f"Vorzex {__version__} - generated automatically from stored measurements. "
                                       "Times are shown in " + _esc(tz_name) + ".", small)]
    doc.build(story)
    return buf.getvalue()
