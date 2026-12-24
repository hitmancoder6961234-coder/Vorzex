"""In-app notifications + optional SMTP e-mail (e.g. Gmail with an app password; no paid service required)."""
import html
import logging
import smtplib
from email.message import EmailMessage
from email.utils import formataddr, make_msgid

from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..models import Notification
from . import settings_store

log = logging.getLogger("vorzex.notify")
LEVEL_RANK = {"info": 0, "warning": 1, "critical": 2}
LEVEL_COLOR = {"info": "#2563eb", "warning": "#d97706", "critical": "#dc2626", "success": "#16a34a"}


def notify(db: Session, level: str, title: str, body: str = "", link: str = "") -> Notification | None:
    min_level = settings_store.get(db, "notify_min_level")
    if LEVEL_RANK.get(level, 0) < LEVEL_RANK.get(min_level, 1):
        return None
    n = Notification(level=level, title=title, body=body, link=link)
    db.add(n)
    db.flush()
    if settings_store.get(db, "notify_email_enabled") and \
            LEVEL_RANK.get(level, 0) >= LEVEL_RANK.get(settings_store.get(db, "notify_email_min_level"), 2):
        n.emailed = send_email(f"[Vorzex {level.upper()}] {title}", body, level=level, link=link)
    return n


def email_configured() -> bool:
    s = get_settings()
    # Gmail and most providers need a login; a username without a password cannot send anything.
    return bool(s.smtp_host and s.smtp_from and s.smtp_to and (not s.smtp_user or s.smtp_password))


def _absolute(link: str) -> str:
    base = get_settings().public_url.rstrip("/")
    if not link or link.startswith("http"):
        return link
    return f"{base}{link}" if base else ""


def render_html(title: str, body: str, level: str = "info", link: str = "", button: str = "Open in Vorzex") -> str:
    """A simple boxed e-mail that looks right in Gmail on phone and desktop (inline styles only)."""
    color = LEVEL_COLOR.get(level, LEVEL_COLOR["info"])
    paragraphs = "".join(f'<p style="margin:0 0 12px;line-height:1.55">{html.escape(p)}</p>'
                         for p in (body or "").split("\n") if p.strip())
    url = _absolute(link)
    cta = (f'<p style="margin:20px 0 4px"><a href="{html.escape(url)}" style="background:{color};color:#fff;'
           f'text-decoration:none;padding:10px 18px;border-radius:8px;font-weight:600;display:inline-block">'
           f'{html.escape(button)}</a></p>') if url else ""
    return f"""<!doctype html><html><body style="margin:0;background:#f1f5f9;font-family:Segoe UI,Roboto,Arial,sans-serif;color:#0f172a">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="padding:24px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:560px;background:#ffffff;border:1px solid #e2e8f0;border-radius:12px;overflow:hidden">
<tr><td style="background:#0f172a;color:#fff;padding:16px 22px;font-weight:700;font-size:16px;letter-spacing:.3px">VORZEX
<span style="font-weight:400;color:#94a3b8;font-size:13px">&nbsp;·&nbsp;Infrastructure Intelligence</span></td></tr>
<tr><td style="border-left:4px solid {color};padding:20px 22px">
<div style="font-size:12px;font-weight:700;text-transform:uppercase;color:{color};letter-spacing:.6px;margin-bottom:6px">{html.escape(level)}</div>
<div style="font-size:18px;font-weight:700;margin-bottom:14px">{html.escape(title)}</div>
{paragraphs}{cta}</td></tr>
<tr><td style="background:#f8fafc;color:#64748b;font-size:12px;padding:12px 22px;border-top:1px solid #e2e8f0">
Sent automatically by Vorzex. Change what is e-mailed in Settings → Notifications.</td></tr>
</table></td></tr></table></body></html>"""


def send_email(subject: str, body: str, to: str | None = None, level: str = "info", link: str = "",
               button: str = "Open in Vorzex") -> bool:
    s = get_settings()
    if not email_configured():
        return False
    msg = EmailMessage()
    msg["Subject"] = subject
    msg["From"] = formataddr(("Vorzex", s.smtp_from))
    msg["To"] = to or s.smtp_to
    msg["Message-ID"] = make_msgid(domain="vorzex")
    url = _absolute(link)
    msg.set_content((body or subject) + (f"\n\n{url}" if url else ""))
    msg.add_alternative(render_html(subject, body, level, link, button), subtype="html")
    try:
        if s.smtp_port == 465:
            smtp_cls = smtplib.SMTP_SSL
        else:
            smtp_cls = smtplib.SMTP
        with smtp_cls(s.smtp_host, s.smtp_port, timeout=15) as smtp:
            if s.smtp_port != 465:
                smtp.starttls()
            if s.smtp_user:
                smtp.login(s.smtp_user, s.smtp_password)
            smtp.send_message(msg)
        return True
    except Exception as exc:  # noqa: BLE001 - e-mail must never break monitoring
        log.warning("email send failed: %s", exc)
        return False
