import hashlib
import secrets
import time
from collections import defaultdict
from datetime import timedelta

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import func, select
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..core.db import get_db
from ..core.deps import PERMISSIONS, client_ip, current_user
from ..core.security import COOKIE_NAME, create_token, hash_password, verify_password
from ..models import AuditLog, PasswordReset, User, utcnow
from ..schemas import ChangePasswordIn, ForgotPasswordIn, LoginIn, ProfileIn, ResetPasswordIn
from ..services import audit, notifier

router = APIRouter(prefix="/api/auth", tags=["auth"])
_attempts: dict[str, list[float]] = defaultdict(list)
MAX_ATTEMPTS, WINDOW = 8, 300


PROFILE_FIELDS = ("full_name", "email", "phone", "job_title", "organization", "location", "bio")


def user_out(u: User) -> dict:
    perms = list(PERMISSIONS) if u.role == "owner" else (u.permissions or []) if u.role == "admin" else []
    return {"id": u.id, "username": u.username, "role": u.role, "is_active": u.is_active, "permissions": perms,
            **{f: getattr(u, f) or "" for f in PROFILE_FIELDS},
            "must_change_password": u.must_change_password,
            "created_at": u.created_at.isoformat() if u.created_at else None,
            "last_login": u.last_login.isoformat() if u.last_login else None}


@router.post("/login")
def login(body: LoginIn, request: Request, response: Response, db: Session = Depends(get_db)):
    ip = client_ip(request)
    now = time.time()
    _attempts[ip] = [t for t in _attempts[ip] if now - t < WINDOW]
    if len(_attempts[ip]) >= MAX_ATTEMPTS:
        raise HTTPException(429, "Too many login attempts. Try again in a few minutes.")
    user = db.scalar(select(User).where(User.username == body.username))
    if not user or not user.is_active or not verify_password(body.password, user.password_hash):
        _attempts[ip].append(now)
        audit.record(db, "login_failed", body.username, ip=ip)
        raise HTTPException(401, "Invalid username or password")
    _attempts.pop(ip, None)
    user.last_login = utcnow()
    token = create_token(user.id, user.role, user.token_version)
    s = get_settings()
    response.set_cookie(COOKIE_NAME, token, httponly=True, samesite="strict", secure=s.cookie_secure,
                        max_age=s.access_token_minutes * 60, path="/")
    audit.record(db, "login", user.username, user=user, ip=ip)
    return user_out(user)


@router.post("/logout")
def logout(response: Response, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    response.delete_cookie(COOKIE_NAME, path="/")
    audit.record(db, "logout", user.username, user=user, ip=client_ip(request))
    return {"ok": True}


@router.post("/logout-all")
def logout_all(response: Response, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    user.token_version += 1
    response.delete_cookie(COOKIE_NAME, path="/")
    audit.record(db, "logout_all_sessions", user.username, user=user, ip=client_ip(request))
    return {"ok": True}


@router.get("/permissions")
def permission_catalogue(_: User = Depends(current_user)):
    """What the owner can grant to an administrator (key -> description)."""
    return [{"key": k, "description": v} for k, v in PERMISSIONS.items()]


@router.get("/me")
def me(user: User = Depends(current_user)):
    return user_out(user)


@router.patch("/profile")
def update_profile(body: ProfileIn, request: Request, db: Session = Depends(get_db), user: User = Depends(current_user)):
    changes = {k: v.strip() for k, v in body.model_dump(exclude_unset=True).items() if v is not None}
    for k, v in changes.items():
        setattr(user, k, v)
    if changes:
        audit.record(db, "profile_updated", user.username, {"fields": sorted(changes)}, user=user, ip=client_ip(request))
    return user_out(user)


@router.get("/activity")
def my_activity(limit: int = 15, db: Session = Depends(get_db), user: User = Depends(current_user)):
    rows = db.scalars(select(AuditLog).where(AuditLog.user_id == user.id)
                      .order_by(AuditLog.ts.desc()).limit(max(1, min(limit, 50)))).all()
    return [{"id": r.id, "ts": r.ts.isoformat(), "action": r.action, "target": r.target, "ip": r.ip} for r in rows]


@router.post("/change-password")
def change_password(body: ChangePasswordIn, request: Request, response: Response, db: Session = Depends(get_db),
                    user: User = Depends(current_user)):
    if not verify_password(body.current_password, user.password_hash):
        raise HTTPException(400, "Current password is incorrect")
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    user.token_version += 1  # invalidates other sessions
    s = get_settings()
    response.set_cookie(COOKIE_NAME, create_token(user.id, user.role, user.token_version), httponly=True,
                        samesite="strict", secure=s.cookie_secure, max_age=s.access_token_minutes * 60, path="/")
    audit.record(db, "password_changed", user.username, user=user, ip=client_ip(request))
    return {"ok": True}


# ---------------------------------------------------------------- forgotten password (e-mailed one-time link)
RESET_MINUTES = 30
_reset_attempts: dict[str, list[float]] = defaultdict(list)
GENERIC_RESET_REPLY = {"ok": True, "message": "If that account exists and has an e-mail address, a reset link "
                                              "has been sent. It works once and expires in 30 minutes."}


def _token_hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def _reset_recipient(user: User) -> str:
    """The user's own profile e-mail; the owner falls back to the alert inbox (SMTP_TO)."""
    if user.email:
        return user.email
    return get_settings().smtp_to if user.role == "owner" else ""


@router.get("/reset-available")
def reset_available():
    """Lets the login page say whether e-mailed reset links can work at all."""
    return {"email": notifier.email_configured()}


@router.post("/forgot-password")
def forgot_password(body: ForgotPasswordIn, request: Request, db: Session = Depends(get_db)):
    if not notifier.email_configured():
        raise HTTPException(503, "Password reset by e-mail is not set up on this server. Ask the owner to reset "
                                 "your password.")
    ip = client_ip(request)
    now = time.time()
    _reset_attempts[ip] = [t for t in _reset_attempts[ip] if now - t < 900]
    if len(_reset_attempts[ip]) >= 5:
        raise HTTPException(429, "Too many requests. Try again in 15 minutes.")
    _reset_attempts[ip].append(now)
    login = body.login.strip()
    user = db.scalar(select(User).where(User.username == login)) or \
        db.scalar(select(User).where(func.lower(User.email) == login.lower(), User.email != ""))
    to = _reset_recipient(user) if user and user.is_active else ""
    if not to:
        audit.record(db, "password_reset_requested", login[:64], {"sent": False}, ip=ip)
        return GENERIC_RESET_REPLY
    recent = db.scalar(select(func.count()).select_from(PasswordReset).where(
        PasswordReset.user_id == user.id, PasswordReset.created_at > utcnow() - timedelta(hours=1))) or 0
    if recent >= 3:
        audit.record(db, "password_reset_requested", user.username, {"sent": False, "reason": "limit"}, ip=ip)
        return GENERIC_RESET_REPLY
    # only the newest link works
    for old in db.scalars(select(PasswordReset).where(PasswordReset.user_id == user.id,
                                                      PasswordReset.used_at.is_(None))).all():
        old.used_at = utcnow()
    token = secrets.token_urlsafe(32)
    db.add(PasswordReset(user_id=user.id, token_hash=_token_hash(token), ip=ip,
                         expires_at=utcnow() + timedelta(minutes=RESET_MINUTES)))
    db.flush()
    sent = notifier.send_email(
        "Reset your Vorzex password",
        f"Someone (hopefully you) asked to reset the password of the Vorzex account \"{user.username}\".\n"
        f"Use the button below within {RESET_MINUTES} minutes. The link works only once.\n"
        f"If you did not ask for this, ignore this e-mail - your password stays the same.\n"
        f"Request came from IP address {ip or 'unknown'}.",
        to=to, level="info", link=f"/reset-password?token={token}", button="Choose a new password")
    audit.record(db, "password_reset_requested", user.username, {"sent": sent}, user=user, ip=ip)
    if not sent:
        raise HTTPException(502, "The e-mail could not be sent. Try again later or ask the owner.")
    return GENERIC_RESET_REPLY


def _valid_reset(db: Session, token: str) -> tuple[PasswordReset, User] | None:
    row = db.scalar(select(PasswordReset).where(PasswordReset.token_hash == _token_hash(token)))
    if not row or row.used_at or row.expires_at < utcnow():
        return None
    user = db.get(User, row.user_id)
    return (row, user) if user and user.is_active else None


@router.get("/reset-password/check")
def check_reset(token: str, db: Session = Depends(get_db)):
    found = _valid_reset(db, token)
    return {"valid": bool(found), "username": found[1].username if found else None}


@router.post("/reset-password")
def reset_password(body: ResetPasswordIn, request: Request, db: Session = Depends(get_db)):
    found = _valid_reset(db, body.token)
    if not found:
        raise HTTPException(400, "This reset link is invalid, already used or expired. Ask for a new one.")
    row, user = found
    user.password_hash = hash_password(body.new_password)
    user.must_change_password = False
    user.token_version += 1  # signs out every existing session
    row.used_at = utcnow()
    _attempts.pop(client_ip(request), None)
    audit.record(db, "password_reset_completed", user.username, user=user, ip=client_ip(request))
    return {"ok": True, "username": user.username}
