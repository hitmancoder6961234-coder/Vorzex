from sqlalchemy.orm import Session

from ..models import AuditLog, User


def record(db: Session, action: str, target: str = "", details: dict | None = None,
           user: User | None = None, ip: str = "", commit: bool = True) -> None:
    db.add(AuditLog(action=action, target=target, details=details or {}, ip=ip,
                    user_id=user.id if user else None, username=user.username if user else "system"))
    if commit:
        db.commit()
