"""Daily backups.

The backend owns the schedule and writes a structured, human-readable PDF report of the database. It then drops a
request file into the shared backup folder; the small `vorzex-backup` container picks it up, takes a restorable
`pg_dump`, and uploads both files to Google Drive with rclone. That container writes `status.json` back.

Shared folder layout (BACKUP_DIR):
    pdf/<stem>.pdf          report written here
    db/<stem>.sql.gz        database dump (backup container)
    queue/<stem>.request    "please dump + upload <stem>"
    status.json             result of every run (backup container)
    heartbeat.json          backup container is alive / Drive connected
"""
from __future__ import annotations

import json
import logging
import os
import re
import threading
from datetime import datetime, timedelta, timezone

from sqlalchemy import func, select
from sqlalchemy.orm import Session

from .. import __version__
from ..core.config import get_settings
from ..models import (Alert, Anomaly, ApiConfig, AuditLog, DependencySuggestion, Incident, Investigation, Prediction,
                      Recommendation, Server, Service, ServiceDependency, User, utcnow)
from . import settings_store

log = logging.getLogger("vorzex.backup")
STEM_RE = re.compile(r"^vorzex-\d{4}-\d{2}-\d{2}_\d{4}(?:\d{2})?$")
_lock = threading.Lock()


# ---------------------------------------------------------------- folders & status
def _dir(*parts: str) -> str:
    path = os.path.join(get_settings().backup_dir, *parts)
    os.makedirs(path if not os.path.splitext(path)[1] else os.path.dirname(path), exist_ok=True)
    return path


def _read_json(name: str) -> dict:
    try:
        with open(os.path.join(get_settings().backup_dir, name), encoding="utf-8") as f:
            return json.load(f)
    except (OSError, ValueError):
        return {}


def agent_state() -> dict:
    """What the backup container last told us."""
    hb = _read_json("heartbeat.json")
    alive = False
    if hb.get("ts"):
        try:
            alive = datetime.now(timezone.utc) - datetime.fromisoformat(hb["ts"].replace("Z", "+00:00")) \
                < timedelta(minutes=3)
        except ValueError:
            alive = False
    return {"online": alive, "drive_configured": bool(hb.get("drive_configured")) and alive,
            "drive_folder": hb.get("drive_folder", "Vorzex Backups"), "last_heartbeat": hb.get("ts")}


def history() -> list[dict]:
    return list(_read_json("status.json").get("history", []))


def pending() -> list[str]:
    q = _dir("queue")
    return sorted(f[:-8] for f in os.listdir(q) if f.endswith(".request"))


def list_files() -> list[dict]:
    out = []
    for kind, sub, ext in (("pdf", "pdf", ".pdf"), ("database", "db", ".sql.gz")):
        folder = _dir(sub)
        for f in os.listdir(folder):
            if f.endswith(ext) and STEM_RE.match(f[: -len(ext)]):
                st = os.stat(os.path.join(folder, f))
                out.append({"name": f, "kind": kind, "bytes": st.st_size,
                            "created_at": datetime.fromtimestamp(st.st_mtime, timezone.utc).isoformat()})
    return sorted(out, key=lambda x: x["name"], reverse=True)


def file_path(name: str) -> str | None:
    for sub, ext in (("pdf", ".pdf"), ("db", ".sql.gz")):
        if name.endswith(ext) and STEM_RE.match(name[: -len(ext)]):
            p = os.path.join(_dir(sub), name)
            return p if os.path.isfile(p) else None
    return None


def prune_local() -> int:
    keep = timedelta(days=max(1, get_settings().backup_keep_days))
    removed = 0
    for f in list_files():
        if datetime.now(timezone.utc) - datetime.fromisoformat(f["created_at"]) > keep:
            p = file_path(f["name"])
            if p:
                os.remove(p)
                removed += 1
    return removed


# ---------------------------------------------------------------- run
def run(db: Session, trigger: str = "schedule", actor: str = "system") -> dict:
    """Write the PDF and queue the dump + upload. Returns {stem, pdf, queued}."""
    if not _lock.acquire(blocking=False):
        raise RuntimeError("A backup is already being prepared")
    try:
        now = utcnow()
        stem = f"vorzex-{now:%Y-%m-%d_%H%M%S}"
        pdf = os.path.join(_dir("pdf"), f"{stem}.pdf")
        tmp = pdf + ".part"
        build_pdf(db, tmp, stem=stem, generated_at=now, trigger=trigger, actor=actor)
        os.replace(tmp, pdf)
        req = os.path.join(_dir("queue"), f"{stem}.request")
        with open(req + ".part", "w", encoding="utf-8") as f:
            json.dump({"stem": stem, "trigger": trigger, "actor": actor, "requested_at": now.isoformat()}, f)
        os.replace(req + ".part", req)
        prune_local()
        log.info("backup %s: report written, dump queued", stem)
        return {"stem": stem, "pdf": os.path.basename(pdf), "queued": True}
    finally:
        _lock.release()


def check_results(db: Session) -> None:
    """Raise a notification for every finished run that failed (once)."""
    from . import notifier
    seen_file = os.path.join(_dir(), ".notified")
    try:
        with open(seen_file, encoding="utf-8") as f:
            seen = set(json.load(f))
    except (OSError, ValueError):
        seen = set()
    changed = False
    for h in history():
        stem = h.get("stem")
        if not stem or stem in seen:
            continue
        seen.add(stem)
        changed = True
        if not h.get("ok") or h.get("drive") == "failed":
            notifier.notify(db, "critical", f"Backup {stem} did not complete",
                            h.get("error") or "Google Drive upload failed - the copy is kept on the server.",
                            link="/data")
    if changed:
        with open(seen_file, "w", encoding="utf-8") as f:
            json.dump(sorted(seen)[-200:], f)
        db.commit()


# ---------------------------------------------------------------- PDF report
def _txt(v) -> str:
    """Built-in PDF fonts only cover Latin-1: replace the few symbols we use, drop the rest."""
    if v is None:
        return "-"
    if isinstance(v, bool):
        return "Yes" if v else "No"
    if isinstance(v, datetime):
        return v.astimezone(timezone.utc).strftime("%Y-%m-%d %H:%M UTC")
    if isinstance(v, float):
        return f"{v:,.2f}".rstrip("0").rstrip(".")
    s = str(v)
    for a, b in (("→", "->"), ("—", "-"), ("–", "-"), ("…", "..."), ("’", "'"), ("‘", "'"), ("“", '"'),
                 ("”", '"'), ("•", "-"), ("≥", ">="), ("≤", "<="), ("×", "x"), ("·", "-")):
        s = s.replace(a, b)
    return s.encode("latin-1", "replace").decode("latin-1")


def _esc(v) -> str:
    return _txt(v).replace("&", "&amp;").replace("<", "&lt;").replace(">", "&gt;")


def collect(db: Session) -> dict:
    """Everything the report shows, already reduced to plain values (no secrets)."""
    servers = {s.id: s for s in db.scalars(select(Server).order_by(Server.name)).all()}
    services = {s.id: s for s in db.scalars(select(Service).order_by(Service.name)).all()}
    incidents = {i.id: i for i in db.scalars(select(Incident).order_by(Incident.opened_at.desc()).limit(200)).all()}
    count = lambda model, *where: db.scalar(select(func.count()).select_from(model).where(*where)) or 0  # noqa: E731
    from ..core.deps import PERMISSIONS
    data = {
        "counts": {
            "servers": len(servers), "services": len(services),
            "open_incidents": count(Incident, Incident.status != "resolved"),
            "incidents": count(Incident),
            "active_alerts": count(Alert, Alert.status != "resolved"),
            "alerts": count(Alert),
            "investigations": count(Investigation),
            "users": count(User),
            "audit": count(AuditLog),
            "anomalies": count(Anomaly),
            "predictions": count(Prediction, Prediction.status == "active"),
        },
        "users": [], "servers": [], "services": [], "dependencies": [], "suggestions": [], "incidents": [],
        "alerts": [], "investigations": [], "recommendations": [], "anomalies": [], "predictions": [],
        "settings": [], "ml": None, "audit": [],
    }
    for u in db.scalars(select(User).order_by(User.id)).all():
        perms = "Everything (owner)" if u.role == "owner" else \
            (", ".join(PERMISSIONS.get(p, p).split(",")[0] for p in (u.permissions or [])) or "View only") \
            if u.role == "admin" else "View only"
        data["users"].append([u.username, u.full_name or "-", u.role.title(), perms, u.email or "-",
                              "Active" if u.is_active else "Disabled", u.last_login])
    for s in servers.values():
        data["servers"].append([s.name, s.hostname or "-", s.exporter_target or "-", s.kind, s.environment,
                                s.status, (f"{s.monitoring_interval_s // 60} min" if s.monitoring_interval_s
                                           else "Default"), s.last_collected, s.is_demo])
    for s in services.values():
        srv = servers.get(s.server_id)
        data["services"].append([s.name, s.kind, srv.name if srv else "-", s.status, s.health_url or "-",
                                 s.last_check, s.is_demo])
    for d in db.scalars(select(ServiceDependency)).all():
        a, b = services.get(d.source_id), services.get(d.target_id)
        if a and b:
            data["dependencies"].append([a.name, b.name, d.description or "-", d.created_at])
    for d in db.scalars(select(DependencySuggestion).where(DependencySuggestion.status == "pending")).all():
        a, b = services.get(d.source_id), services.get(d.target_id)
        if a and b:
            data["suggestions"].append([a.name, b.name, d.method.replace("_", " "), f"{d.confidence:.0%}",
                                        d.evidence])
    for i in incidents.values():
        srv = servers.get(i.server_id)
        data["incidents"].append([i.code, i.title, i.severity, i.status, srv.name if srv else "-", i.opened_at,
                                  i.resolved_at, i.is_demo])
    for a in db.scalars(select(Alert).order_by(Alert.last_seen.desc()).limit(200)).all():
        srv = servers.get(a.server_id)
        data["alerts"].append([a.code, a.title, a.severity, a.status, srv.name if srv else "-", a.occurrences,
                               a.last_seen])
    for v in db.scalars(select(Investigation).order_by(Investigation.started_at.desc()).limit(100)).all():
        inc = incidents.get(v.incident_id) or db.get(Incident, v.incident_id)
        data["investigations"].append([v.code, inc.code if inc else "-", v.root_cause_label or v.root_cause or "-",
                                       v.confidence, v.status, v.finished_at, v.summary])
    for r in db.scalars(select(Recommendation).order_by(Recommendation.created_at.desc()).limit(100)).all():
        data["recommendations"].append([r.issue, r.action, r.approval, r.decided_by or "-"])
    for a in db.scalars(select(Anomaly).order_by(Anomaly.detected_at.desc()).limit(100)).all():
        srv = servers.get(a.server_id)
        data["anomalies"].append([a.code, srv.name if srv else "-", a.metric, a.observed, a.severity, a.status,
                                  a.detected_at])
    for p in db.scalars(select(Prediction).where(Prediction.status == "active")
                        .order_by(Prediction.created_at.desc()).limit(100)).all():
        srv = servers.get(p.server_id)
        data["predictions"].append([srv.name if srv else "-", p.category, p.risk_level,
                                    f"{p.horizon_minutes} min", p.method,
                                    f"{p.probability:.0%}" if p.probability is not None else "-", p.created_at])
    for k, v in settings_store.all_settings(db).items():
        if isinstance(v, dict):
            v = ", ".join(f"{kk} = {vv}" for kk, vv in v.items())
        data["settings"].append([k.replace("_", " ").capitalize(), v])
    cfg = db.scalar(select(ApiConfig).limit(1))
    if cfg:
        data["ml"] = [["Address", cfg.base_url or "-"], ["Connected", cfg.connected], ["Status", cfg.status],
                      ["Last success", cfg.last_ok_at], ["API key", "stored encrypted (not included)"]]
    for a in db.scalars(select(AuditLog).order_by(AuditLog.ts.desc()).limit(150)).all():
        data["audit"].append([a.ts, a.username, a.action.replace("_", " "), a.target or "-", a.ip or "-"])
    return data


STATUS_COLORS = {
    "healthy": "#15803d", "up": "#15803d", "active": "#15803d", "resolved": "#15803d", "done": "#15803d",
    "approved": "#15803d", "confirmed": "#15803d", "completed": "#15803d",
    "warning": "#b45309", "degraded": "#b45309", "acknowledged": "#b45309", "medium": "#b45309",
    "pending": "#b45309", "probable": "#b45309", "investigating": "#b45309",
    "critical": "#b91c1c", "down": "#b91c1c", "offline": "#b91c1c", "high": "#b91c1c", "open": "#b91c1c",
    "suspected": "#b45309", "low": "#15803d",
    "failed": "#b91c1c", "disabled": "#b91c1c", "rejected": "#b91c1c",
}


def build_pdf(db: Session, path: str, stem: str, generated_at: datetime, trigger: str = "schedule",
              actor: str = "system") -> None:
    from reportlab.lib import colors
    from reportlab.lib.enums import TA_RIGHT
    from reportlab.lib.pagesizes import A4
    from reportlab.lib.styles import ParagraphStyle
    from reportlab.lib.units import mm
    from reportlab.platypus import (BaseDocTemplate, CondPageBreak, Frame, PageBreak,
                                    PageTemplate, Paragraph, Spacer, Table, TableStyle)
    from reportlab.platypus.tableofcontents import TableOfContents

    d = collect(db)
    NAVY, INK, MUTED, LINE, SOFT = (colors.HexColor(c) for c in ("#0b1220", "#0f172a", "#64748b", "#cbd5e1",
                                                                 "#f1f5f9"))
    BRAND = colors.HexColor("#2563eb")
    W, H = A4
    margin = 16 * mm
    width = W - 2 * margin

    base = ParagraphStyle("base", fontName="Helvetica", fontSize=8.6, leading=11, textColor=INK)
    small = ParagraphStyle("small", parent=base, fontSize=7.6, leading=9.6, textColor=MUTED)
    cell = ParagraphStyle("cell", parent=base, fontSize=7.8, leading=9.8)
    head_cell = ParagraphStyle("hcell", parent=cell, fontName="Helvetica-Bold", textColor=colors.white)
    h1 = ParagraphStyle("h1", parent=base, fontName="Helvetica-Bold", fontSize=13.5, leading=17,
                        textColor=colors.white)
    h2 = ParagraphStyle("h2", parent=base, fontName="Helvetica-Bold", fontSize=10.5, leading=14, textColor=NAVY,
                        spaceBefore=8, spaceAfter=4)
    title = ParagraphStyle("title", parent=base, fontName="Helvetica-Bold", fontSize=22, leading=27, textColor=NAVY)
    toc_l1 = ParagraphStyle("toc1", parent=base, fontName="Helvetica-Bold", fontSize=9.2, leading=12.5, leftIndent=0)
    toc_l2 = ParagraphStyle("toc2", parent=base, fontSize=8.4, leading=11, leftIndent=14, textColor=MUTED)

    class Doc(BaseDocTemplate):
        def afterFlowable(self, flowable):
            level = getattr(flowable, "_toc_level", None)
            if level is not None:
                key = f"s{id(flowable)}"
                self.canv.bookmarkPage(key)
                self.canv.addOutlineEntry(flowable._toc_text, key, level=level)
                self.notify("TOCEntry", (level, flowable._toc_text, self.page, key))

    logo = os.path.join(os.path.dirname(os.path.dirname(__file__)), "assets", "logo.png")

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
        canv.drawString(margin + 30 * mm, H - 8.2 * mm, "Data backup report")
        canv.drawRightString(W - margin, H - 8.2 * mm, generated_at.strftime("%d %b %Y, %H:%M UTC"))
        canv.setStrokeColor(LINE)
        canv.setLineWidth(0.5)
        canv.line(margin, 12 * mm, W - margin, 12 * mm)
        canv.setFont("Helvetica", 7.2)
        canv.setFillColor(MUTED)
        canv.drawString(margin, 8 * mm, f"Confidential - contains infrastructure details   |   Backup ID {stem}")
        canv.drawRightString(W - margin, 8 * mm, f"Page {doc.page}")
        canv.restoreState()

    doc = Doc(path, pagesize=A4, leftMargin=margin, rightMargin=margin, topMargin=20 * mm, bottomMargin=17 * mm,
              title=f"Vorzex backup {stem}", author="Vorzex", subject="Database backup report")
    frame = Frame(margin, 17 * mm, width, H - 37 * mm, id="body", leftPadding=0, rightPadding=0, topPadding=0,
                  bottomPadding=0)
    doc.addPageTemplates([PageTemplate(id="page", frames=[frame], onPage=chrome)])

    story: list = []
    section_no = [0, 0]

    def section(text: str):
        section_no[0] += 1
        section_no[1] = 0
        label = f"{section_no[0]}.  {text}"
        p = Paragraph(_esc(label), h1)
        p._toc_level, p._toc_text = 0, label
        band = Table([[p]], colWidths=[width])
        band.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), NAVY), ("LEFTPADDING", (0, 0), (-1, -1), 9),
                                  ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 7),
                                  ("LINEBEFORE", (0, 0), (0, -1), 4, BRAND)]))
        band._toc_level, band._toc_text = 0, label
        p._toc_level = None
        story.extend([CondPageBreak(60 * mm), band, Spacer(1, 6)])

    def sub(text: str):
        section_no[1] += 1
        label = f"{section_no[0]}.{section_no[1]}  {text}"
        p = Paragraph(_esc(label), h2)
        p._toc_level, p._toc_text = 1, label
        story.extend([CondPageBreak(35 * mm), p])

    def callout(text: str, tone: str = "info"):
        c = {"info": ("#eff6ff", "#2563eb"), "warn": ("#fffbeb", "#d97706"), "ok": ("#f0fdf4", "#16a34a")}[tone]
        t = Table([[Paragraph(text, base)]], colWidths=[width])
        t.setStyle(TableStyle([("BACKGROUND", (0, 0), (-1, -1), colors.HexColor(c[0])),
                               ("LINEBEFORE", (0, 0), (0, -1), 3, colors.HexColor(c[1])),
                               ("BOX", (0, 0), (-1, -1), 0.4, colors.HexColor(c[1])),
                               ("LEFTPADDING", (0, 0), (-1, -1), 9), ("RIGHTPADDING", (0, 0), (-1, -1), 9),
                               ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
        story.extend([t, Spacer(1, 6)])

    def fmt(v, status: bool = False) -> Paragraph:
        text = _esc(v)
        if status and isinstance(v, str):
            label = _esc(v.replace("_", " ").capitalize())
            color = STATUS_COLORS.get(v.lower()) or next(
                (c for k, c in STATUS_COLORS.items() if v.lower().startswith(k)), "#334155")
            text = f'<font color="{color}"><b>{label}</b></font>'
        return Paragraph(text, cell)

    def table(headers: list[str], rows: list[list], widths: list[float], status_cols: tuple[int, ...] = (),
              empty: str = "Nothing recorded yet.", total: int | None = None):
        if not rows:
            callout(_esc(empty))
            return
        if total is not None and total > len(rows):
            callout(f"Showing the latest <b>{len(rows)}</b> of <b>{total}</b> records. The full history is in "
                    f"the database file of this backup.", "warn")
        scale = width / sum(widths)
        data = [[Paragraph(_esc(h), head_cell) for h in headers]] + \
               [[fmt(v, i in status_cols) for i, v in enumerate(r)] for r in rows]
        t = Table(data, colWidths=[w * scale for w in widths], repeatRows=1)
        style = [("BACKGROUND", (0, 0), (-1, 0), colors.HexColor("#1e293b")),
                 ("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#94a3b8")),
                 ("INNERGRID", (0, 0), (-1, -1), 0.3, LINE),
                 ("VALIGN", (0, 0), (-1, -1), "TOP"),
                 ("TOPPADDING", (0, 0), (-1, -1), 3.5), ("BOTTOMPADDING", (0, 0), (-1, -1), 3.5),
                 ("LEFTPADDING", (0, 0), (-1, -1), 4.5), ("RIGHTPADDING", (0, 0), (-1, -1), 4.5)]
        style += [("BACKGROUND", (0, i), (-1, i), SOFT) for i in range(2, len(data), 2)]
        t.setStyle(TableStyle(style))
        story.extend([t, Spacer(1, 8)])

    def key_values(rows: list[list], widths=(35, 65)):
        scale = width / sum(widths)
        t = Table([[Paragraph(f"<b>{_esc(k)}</b>", cell), fmt(v)] for k, v in rows],
                  colWidths=[w * scale for w in widths])
        t.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, colors.HexColor("#94a3b8")),
                               ("INNERGRID", (0, 0), (-1, -1), 0.3, LINE),
                               ("BACKGROUND", (0, 0), (0, -1), SOFT), ("VALIGN", (0, 0), (-1, -1), "TOP"),
                               ("TOPPADDING", (0, 0), (-1, -1), 4), ("BOTTOMPADDING", (0, 0), (-1, -1), 4)]))
        story.extend([t, Spacer(1, 8)])

    # ---- cover
    c = d["counts"]
    story += [Spacer(1, 4), Paragraph("Vorzex Data Backup", title),
              Paragraph(f"Structured copy of the Vorzex database - {_esc(generated_at.strftime('%A, %d %B %Y'))}",
                        ParagraphStyle("sub", parent=base, fontSize=10.5, leading=14, textColor=MUTED)),
              Spacer(1, 10)]
    key_values([["Backup ID", stem], ["Created", generated_at],
                ["Started by", "Daily schedule" if trigger == "schedule" else f"Manual - {actor}"],
                ["Restorable copy", f"{stem}.sql.gz (same folder in Google Drive: Vorzex Backups / Database)"],
                ["Application", f"Vorzex {__version__} - {get_settings().public_url or 'self-hosted'}"]])

    def stat(label, value, sub_text, accent):
        inner = Table([[Paragraph(f'<font size="7.5" color="#64748b">{_esc(label.upper())}</font>', base)],
                       [Paragraph(f'<font size="17"><b>{_esc(value)}</b></font>', ParagraphStyle(
                           "v", parent=base, leading=21))],
                       [Paragraph(_esc(sub_text), small)]], colWidths=[width / 3 - 8])
        inner.setStyle(TableStyle([("BOX", (0, 0), (-1, -1), 0.6, LINE), ("LINEABOVE", (0, 0), (-1, 0), 3,
                                                                          colors.HexColor(accent)),
                                   ("BACKGROUND", (0, 0), (-1, -1), colors.white),
                                   ("LEFTPADDING", (0, 0), (-1, -1), 8), ("TOPPADDING", (0, 0), (-1, -1), 3)]))
        return inner

    stats = [stat("Servers", c["servers"], f"{c['services']} services monitored", "#2563eb"),
             stat("Open incidents", c["open_incidents"], f"{c['incidents']} incidents in total", "#dc2626"),
             stat("Active alerts", c["active_alerts"], f"{c['alerts']} alerts in total", "#d97706"),
             stat("Root cause analyses", c["investigations"], "investigations stored", "#7c3aed"),
             stat("Predictions", c["predictions"], f"active - {c['anomalies']} anomalies recorded", "#0891b2"),
             stat("Accounts", c["users"], f"{c['audit']} audit log entries", "#16a34a")]
    grid = Table([stats[:3], stats[3:]], colWidths=[width / 3] * 3)
    grid.setStyle(TableStyle([("VALIGN", (0, 0), (-1, -1), "TOP"), ("LEFTPADDING", (0, 0), (-1, -1), 0),
                              ("RIGHTPADDING", (0, 0), (-1, -1), 8), ("BOTTOMPADDING", (0, 0), (-1, -1), 8)]))
    story += [Paragraph("At a glance", h2), grid, Spacer(1, 6)]
    toc = TableOfContents()
    toc.levelStyles = [toc_l1, toc_l2]
    toc.dotsMinLevel = 0
    story += [Paragraph("Contents", h2), toc, PageBreak()]

    # ---- sections
    section("Accounts & access")
    callout("Passwords are never included - only a one-way hash exists, and it is left out of this report.")
    table(["Username", "Name", "Role", "Allowed to", "E-mail", "State", "Last sign-in"], d["users"],
          [20, 14, 9, 26, 17, 8, 14], status_cols=(5,))

    section("Infrastructure")
    sub("Servers")
    table(["Name", "Hostname", "Exporter", "Type", "Env.", "Status", "Interval", "Last data", "Demo"], d["servers"],
          [13, 13, 15, 7, 10, 9, 9, 14, 7], status_cols=(5,))
    sub("Services")
    table(["Service", "Type", "Server", "Status", "Health check", "Last check", "Demo"], d["services"],
          [16, 10, 13, 9, 25, 14, 7], status_cols=(3,))
    sub("Dependencies")
    table(["Service", "Depends on", "Note", "Added"], d["dependencies"], [24, 24, 34, 18],
          empty="No dependencies are configured.")
    if d["suggestions"]:
        sub("Discovered, waiting for review")
        table(["Service", "Probably depends on", "Found by", "Confidence", "Evidence"], d["suggestions"],
              [18, 18, 14, 10, 40])

    section("Incidents & alerts")
    sub("Incidents")
    table(["Code", "Title", "Severity", "Status", "Server", "Opened", "Resolved", "Demo"], d["incidents"],
          [12, 27, 9, 12, 11, 13, 13, 7], status_cols=(2, 3), total=c["incidents"])
    sub("Alerts")
    table(["Code", "Title", "Severity", "Status", "Server", "Count", "Last seen"], d["alerts"],
          [12, 36, 9, 11, 12, 7, 14], status_cols=(2, 3), total=c["alerts"])

    section("Root cause analysis")
    sub("Investigations")
    table(["Code", "Incident", "Root cause", "Confidence", "Status", "Finished", "Summary"], d["investigations"],
          [11, 11, 17, 12, 11, 13, 25], status_cols=(3, 4), total=c["investigations"])
    sub("Recommendations")
    table(["Issue", "Recommended action", "Decision", "Decided by"], d["recommendations"], [30, 46, 11, 13],
          status_cols=(2,))

    section("Predictions & anomalies")
    sub("Active predictions")
    table(["Server", "Risk of", "Level", "Within", "Method", "Probability", "Created"], d["predictions"],
          [14, 22, 9, 10, 9, 11, 16], status_cols=(2,))
    sub("Detected anomalies")
    table(["Code", "Server", "Metric", "Observed", "Severity", "Status", "Detected"], d["anomalies"],
          [13, 14, 16, 11, 10, 12, 17], status_cols=(4, 5), total=c["anomalies"])

    section("Configuration")
    sub("Monitoring & notification settings")
    key_values(d["settings"])
    sub("AI model connection")
    if d["ml"]:
        key_values(d["ml"])
    else:
        callout("The AI model service has not been configured.")

    section("Audit trail")
    table(["Time", "User", "Action", "Target", "IP address"], d["audit"], [17, 20, 22, 27, 14],
          total=c["audit"])

    section("How to restore")
    steps = [
        ["1", "Download <b>%s.sql.gz</b> from Google Drive (Vorzex Backups / Database) and copy it to the server "
              "folder <b>~/vorzex/backups/</b>." % _esc(stem)],
        ["2", "Stop the application: <b>docker compose stop vorzex-backend</b>"],
        ["3", "Load the copy: <b>gunzip -c backups/%s.sql.gz | docker exec -i vorzex-db psql -U vorzex -d "
              "vorzex</b>. It replaces the current data with the backup." % _esc(stem)],
        ["4", "Start again: <b>docker compose start vorzex-backend</b> and sign in."],
    ]
    st = Table([[Paragraph(f"<b>{n}</b>", ParagraphStyle("n", parent=base, textColor=colors.white,
                                                         alignment=TA_RIGHT)), Paragraph(t, base)]
                for n, t in steps], colWidths=[9 * mm, width - 9 * mm])
    st.setStyle(TableStyle([("BACKGROUND", (0, 0), (0, -1), BRAND), ("BOX", (0, 0), (-1, -1), 0.6, LINE),
                            ("INNERGRID", (0, 0), (-1, -1), 0.3, LINE), ("VALIGN", (0, 0), (-1, -1), "MIDDLE"),
                            ("TOPPADDING", (0, 0), (-1, -1), 6), ("BOTTOMPADDING", (0, 0), (-1, -1), 6)]))
    story += [st, Spacer(1, 8)]
    callout("This PDF is for reading and record keeping. Only the <b>.sql.gz</b> database file can be loaded back "
            "into Vorzex. Metric history (graphs) lives in Prometheus and is not part of the backup.", "info")

    doc.multiBuild(story)
