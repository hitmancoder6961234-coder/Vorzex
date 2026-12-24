from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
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


def _guard(actor: User, target: User | None, new_role: str | None = None) -> None:
    """Owner > admin > viewer. Only the owner manages administrators; nobody else touches the owner."""
    if target is not None and target.role == "owner" and target.id != actor.id:
        raise HTTPException(403, "The owner account can only be changed by the owner")
    touches_admin = (target is not None and target.role == "admin") or new_role == "admin"
    if touches_admin and actor.role != "owner":
        raise HTTPException(403, "Only the owner can add, change or remove administrators")


@router.post("", status_code=201)
def create_user(body: UserIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("users"))):
    _guard(admin, None, body.role)
    if db.scalar(select(User).where(User.username == body.username)):
        raise HTTPException(409, "Username already exists")
    u = User(username=body.username, full_name=body.full_name, role=body.role,
             permissions=sorted(set(body.permissions)) if body.role == "admin" else [],
             password_hash=hash_password(body.password), must_change_password=True)
    db.add(u)
    db.flush()
    audit.record(db, "user_created", u.username, {"role": u.role, "permissions": u.permissions}, user=admin, ip=client_ip(request))
    return _out(u)


@router.patch("/{user_id}")
def update_user(user_id: int, body: UserPatch, request: Request, db: Session = Depends(get_db),
                admin: User = Depends(require_perm("users"))):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "User not found")
    changes = body.model_dump(exclude_unset=True, exclude={"password"})
    _guard(admin, u, changes.get("role"))
    if "permissions" in changes and admin.role != "owner":
        raise HTTPException(403, "Only the owner can change what an administrator may do")
    if "permissions" in changes:
        changes["permissions"] = sorted(set(changes["permissions"] or []))
    if u.id == admin.id and ("role" in changes or changes.get("is_active") is False):
        raise HTTPException(400, "You cannot change the role of, or deactivate, your own account")
    for k, v in changes.items():
        setattr(u, k, v)
    if u.role != "admin":
        u.permissions = []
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
def delete_user(user_id: int, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("users"))):
    u = db.get(User, user_id)
    if not u:
        raise HTTPException(404, "User not found")
    if u.id == admin.id:
        raise HTTPException(400, "You cannot delete your own account")
    if u.role == "owner":
        raise HTTPException(400, "The owner account cannot be deleted")
    _guard(admin, u)
    db.delete(u)
    audit.record(db, "user_deleted", u.username, user=admin, ip=client_ip(request))
    return {"ok": True}
