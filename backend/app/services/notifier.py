"""In-app notifications + optional SMTP e-mail (no paid service required)."""
import logging
import smtplib
from email.message import EmailMessage

from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..models import Notification
from . import settings_store

log = logging.getLogger("vorzex.notify")
LEVEL_RANK = {"info": 0, "warning": 1, "critical": 2}


def notify(db: Session, level: str, title: str, body: str = "", link: str = "") -> Notification | None:
    min_level = settings_store.get(db, "notify_min_level")
    if LEVEL_RANK.get(level, 0) < LEVEL_RANK.get(min_level, 1):
        return None
    n = Notification(level=level, title=title, body=body, link=link)
    db.add(n)
    db.flush()
    if settings_store.get(db, "notify_email_enabled") and \
            LEVEL_RANK.get(level, 0) >= LEVEL_RANK.get(settings_store.get(db, "notify_email_min_level"), 2):
        n.emailed = send_email(f"[Vorzex {level.upper()}] {title}", body)
    return n


def email_configured() -> bool:
    s = get_settings()
    return bool(s.smtp_host and s.smtp_from and s.smtp_to)


def send_email(subject: str, body: str) -> bool:
    s = get_settings()
    if not email_configured():
        return False
    msg = EmailMessage()
    msg["Subject"], msg["From"], msg["To"] = subject, s.smtp_from, s.smtp_to
    msg.set_content(body or subject)
    try:
        with smtplib.SMTP(s.smtp_host, s.smtp_port, timeout=10) as smtp:
            smtp.starttls()
            if s.smtp_user:
                smtp.login(s.smtp_user, s.smtp_password)
            smtp.send_message(msg)
        return True
    except Exception as exc:  # noqa: BLE001 - e-mail must never break monitoring
        log.warning("email send failed: %s", exc)
        return False
