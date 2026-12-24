from fastapi import Depends, HTTPException, Request, status
from jwt import PyJWTError
from sqlalchemy.orm import Session

from ..models import User
from .db import get_db
from .security import COOKIE_NAME, decode_token


def _token_from(request: Request) -> str | None:
    token = request.cookies.get(COOKIE_NAME)
    if token:
        return token
    auth = request.headers.get("authorization", "")
    if auth.lower().startswith("bearer "):
        return auth[7:]
    return None


def current_user(request: Request, db: Session = Depends(get_db)) -> User:
    token = _token_from(request)
    if not token:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Not authenticated")
    try:
        payload = decode_token(token)
    except PyJWTError:
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session expired or invalid")
    user = db.get(User, int(payload["sub"]))
    if not user or not user.is_active or user.token_version != payload.get("tv"):
        raise HTTPException(status.HTTP_401_UNAUTHORIZED, "Session no longer valid")
    return user


ADMIN_ROLES = ("owner", "admin")


def require_admin(user: User = Depends(current_user)) -> User:
    if user.role not in ADMIN_ROLES:
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Administrator role required")
    return user


# What the owner can grant to each administrator. The owner always has every permission;
# viewers have none (read-only).
PERMISSIONS = {
    "servers": "Add, edit and delete servers, services and dependencies",
    "incidents": "Acknowledge and resolve alerts and incidents; review anomalies, predictions and recommendations",
    "settings": "Change monitoring interval, thresholds and notification settings",
    "ml": "Connect and configure the AI model API; manage experiments",
    "data": "Load or remove demo data, retention, cleanup and exports",
    "users": "Add and manage viewer accounts",
    "audit": "View audit logs",
}


def has_perm(user: User, perm: str) -> bool:
    return user.role == "owner" or (user.role == "admin" and perm in (user.permissions or []))


def require_perm(perm: str):
    def dep(user: User = Depends(current_user)) -> User:
        if not has_perm(user, perm):
            raise HTTPException(status.HTTP_403_FORBIDDEN, "You do not have permission for this. Ask the owner to grant it.")
        return user
    dep.__name__ = f"require_perm_{perm}"
    return dep


def require_owner(user: User = Depends(current_user)) -> User:
    if user.role != "owner":
        raise HTTPException(status.HTTP_403_FORBIDDEN, "Only the owner can do this")
    return user


def client_ip(request: Request) -> str:
    fwd = request.headers.get("cf-connecting-ip") or request.headers.get("x-forwarded-for", "")
    if fwd:
        return fwd.split(",")[0].strip()
    return request.client.host if request.client else ""
