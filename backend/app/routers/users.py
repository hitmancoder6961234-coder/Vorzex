from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_admin
from ..core.security import hash_password
from ..models import User
from ..schemas import UserIn, UserPatch
from ..services import audit
from .util import to_dict

router = APIRouter(prefix="/api/users", tags=["users"])


def _out(u: User) -> dict:
    return to_dict(u, exclude={"password_hash", "token_version"})


@router.get("")
def list_users(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return [_out(u) for u in db.scalars(select(User).order_by(User.id)).all()]


@router.post("", status_code=201)
def create_user(body: UserIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    if db.scalar(select(User).where(User.username == body.username)):
        raise HTTPException(409, "Username already exists")
    u = User(username=body.username, full_name=body.full_name, role=body.role,
             password_hash=hash_password(body.password), must_change_password=True)
    db.add(u)
    db.flush()
    audit.record(db, "user_created", u.username, {"role": u.role}, user=admin, ip=client_ip(request))
    return _out(u)


@router.patch("/{user_id}")
def update_user(user_id: int, body: UserPatch, request: Request, db: Session = Depends(get_db),
                admin: User = Depends(require_admin)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "User not found")
    changes = body.model_dump(exclude_unset=True, exclude={"password"})
    if u.id == admin.id and (changes.get("is_active") is False or changes.get("role") == "viewer"):
        raise HTTPException(400, "You cannot deactivate or demote your own account")
    if (changes.get("is_active") is False or changes.get("role") == "viewer") and u.role == "admin":
        admins = db.scalars(select(User).where(User.role == "admin", User.is_active.is_(True))).all()
        if len(admins) <= 1:
            raise HTTPException(400, "At least one active administrator is required")
    for k, v in changes.items():
        setattr(u, k, v)
    if body.password:
        u.password_hash = hash_password(body.password)
        u.must_change_password = True
        u.token_version += 1
        changes["password"] = "reset"
    if "is_active" in changes or "role" in changes:
        u.token_version += 1
    audit.record(db, "user_updated", u.username, changes, user=admin, ip=client_ip(request))
    return _out(u)


@router.delete("/{user_id}")
def delete_user(user_id: int, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_admin)):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "User not found")
    if u.id == admin.id:
        raise HTTPException(400, "You cannot delete your own account")
    if u.role == "admin" and len(db.scalars(select(User).where(User.role == "admin")).all()) <= 1:
        raise HTTPException(400, "At least one administrator is required")
    db.delete(u)
    audit.record(db, "user_deleted", u.username, user=admin, ip=client_ip(request))
    return {"ok": True}
