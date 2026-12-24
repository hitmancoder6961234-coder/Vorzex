import time
from collections import defaultdict

from fastapi import APIRouter, Depends, HTTPException, Request, Response
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..core.db import get_db
from ..core.deps import client_ip, current_user
from ..core.security import COOKIE_NAME, create_token, hash_password, verify_password
from ..models import User, utcnow
from ..schemas import ChangePasswordIn, LoginIn
from ..services import audit

router = APIRouter(prefix="/api/auth", tags=["auth"])
_attempts: dict[str, list[float]] = defaultdict(list)
MAX_ATTEMPTS, WINDOW = 8, 300


def user_out(u: User) -> dict:
    return {"id": u.id, "username": u.username, "full_name": u.full_name, "role": u.role,
            "must_change_password": u.must_change_password,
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


@router.get("/me")
def me(user: User = Depends(current_user)):
    return user_out(user)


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
