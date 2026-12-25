from datetime import datetime, timedelta, timezone

from fastapi import HTTPException, Query
from sqlalchemy import func, select
from sqlalchemy.orm import Session

RANGES = {"15m": timedelta(minutes=15), "1h": timedelta(hours=1), "3h": timedelta(hours=3), "6h": timedelta(hours=6),
          "12h": timedelta(hours=12), "24h": timedelta(hours=24), "7d": timedelta(days=7), "30d": timedelta(days=30),
          "90d": timedelta(days=90)}


# never serialised, whatever the caller asks for
SECRET_COLUMNS = {"agent_token_hash", "password_hash", "api_key_enc", "token_hash"}


def to_dict(obj, extra: dict | None = None, exclude: set | None = None) -> dict:
    out = {}
    for col in obj.__table__.columns:
        if col.key in SECRET_COLUMNS or (exclude and col.key in exclude):
            continue
        v = getattr(obj, col.key)
        out[col.key] = v.isoformat() if isinstance(v, datetime) else v
    if hasattr(obj, "code"):
        out["code"] = obj.code
    if extra:
        out.update(extra)
    return out


def time_window(range_: str | None = Query(None, alias="range"), start: datetime | None = None,
                end: datetime | None = None) -> tuple[datetime, datetime]:
    now = datetime.now(timezone.utc)
    if start or end:
        s = _aware(start) if start else now - timedelta(hours=24)
        e = _aware(end) if end else now
        if s >= e:
            raise HTTPException(422, "start must be before end")
        if e - s > timedelta(days=366):
            raise HTTPException(422, "range too large (max 366 days)")
        return s, e
    if range_ and range_ not in RANGES:
        raise HTTPException(422, f"range must be one of {list(RANGES)}")
    return now - RANGES.get(range_ or "24h"), now


def _aware(d: datetime) -> datetime:
    return d if d.tzinfo else d.replace(tzinfo=timezone.utc)


def paginate(db: Session, stmt, page: int, size: int, serialize) -> dict:
    page, size = max(1, page), max(1, min(size, 200))
    total = db.scalar(select(func.count()).select_from(stmt.order_by(None).subquery()))
    items = db.scalars(stmt.offset((page - 1) * size).limit(size)).all()
    return {"items": [serialize(i) for i in items], "total": total, "page": page, "size": size,
            "pages": max(1, -(-total // size))}
