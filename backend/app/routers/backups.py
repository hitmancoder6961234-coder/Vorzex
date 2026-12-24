"""Backups: status, manual run, download (permission "data")."""
from fastapi import APIRouter, Depends, HTTPException, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..core.db import SessionLocal, get_db
from ..core.deps import client_ip, require_perm
from ..models import User
from ..services import audit, backup

router = APIRouter(prefix="/api/backups", tags=["backups"])


@router.get("")
def backups_overview(_: User = Depends(require_perm("data"))):
    s = get_settings()
    hist = backup.history()
    return {"agent": backup.agent_state(), "files": backup.list_files(), "pending": backup.pending(),
            "history": hist[:20], "last": hist[0] if hist else None, "schedule_utc": s.backup_time,
            "keep_days": s.backup_keep_days}


def _run(trigger: str, actor: str) -> dict:
    db = SessionLocal()
    try:
        return backup.run(db, trigger, actor)
    finally:
        db.close()


@router.post("/run", status_code=202)
async def run_backup(request: Request, db: Session = Depends(get_db), user: User = Depends(require_perm("data"))):
    try:
        res = await run_in_threadpool(_run, "manual", user.username)
    except RuntimeError as exc:
        raise HTTPException(409, str(exc)) from exc
    audit.record(db, "backup_started", res["stem"], user=user, ip=client_ip(request))
    return res


@router.get("/files/{name}")
def download(name: str, request: Request, db: Session = Depends(get_db), user: User = Depends(require_perm("data"))):
    path = backup.file_path(name)
    if not path:
        raise HTTPException(404, "Backup file not found")
    audit.record(db, "backup_downloaded", name, user=user, ip=client_ip(request))
    media = "application/pdf" if name.endswith(".pdf") else "application/gzip"
    return FileResponse(path, media_type=media, filename=name)
