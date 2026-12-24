from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
from ..core.security import decrypt_secret, encrypt_secret
from ..models import ApiRequestLog, MlJob, MlModel, User
from ..schemas import MlConfigIn, MlTestIn
from ..services import audit, ml_client
from .util import paginate, to_dict

router = APIRouter(prefix="/api/ml", tags=["ml-api"])

SAMPLE_FEATURES = {"cpu_pct": 42.5, "load1": 1.2, "mem_pct": 63.1, "swap_pct": 1.0, "disk_pct": 57.0,
                   "disk_read_bps": 900000, "disk_write_bps": 1500000, "net_in_bps": 3200000,
                   "net_out_bps": 4100000, "net_err_ps": 0, "tcp_conns": 120, "resp_ms": 140, "err_rate": 0.4}
SAMPLES = {
    "/health": None,
    "/evaluation": None,
    "/detect-anomaly": {"samples": [{"server_id": 1, "ts": "2026-12-24T10:00:00Z", "features": SAMPLE_FEATURES}]},
    "/predict-failure": {"windows": [{"server_id": 1, "samples": [SAMPLE_FEATURES | {"ts": "2026-12-24T10:00:00Z"}]}],
                         "horizon_minutes": 60},
    "/analyse-infrastructure": {"server_id": 1, "samples": [SAMPLE_FEATURES | {"ts": "2026-12-24T10:00:00Z"}]},
    "/classify-issue": {"server_id": 1, "features": SAMPLE_FEATURES},
    "/get-recommendations": {"issue": "memory_exhaustion"},
}


def config_out(db: Session) -> dict:
    cfg = ml_client.get_config(db)
    key = decrypt_secret(cfg.api_key_enc)
    return to_dict(cfg, {"api_key_set": bool(key), "api_key_hint": f"••••{key[-4:]}" if len(key) >= 8 else ("set" if key else "")},
                   exclude={"api_key_enc"})


@router.get("/config")
def get_config(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return config_out(db)


@router.put("/config")
def put_config(body: MlConfigIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("ml"))):
    cfg = ml_client.get_config(db)
    cfg.base_url = body.base_url.rstrip("/")
    if body.api_key is not None:
        cfg.api_key_enc = encrypt_secret(body.api_key)
    db.commit()
    audit.record(db, "ml_api_config_changed", cfg.base_url, {"api_key_changed": body.api_key is not None},
                 user=admin, ip=client_ip(request))
    return config_out(db)


@router.post("/connect")
def connect(request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("ml"))):
    cfg = ml_client.get_config(db)
    if not cfg.base_url:
        raise HTTPException(400, "Set the API base URL first")
    cfg.connected = True
    db.commit()
    ml_client.check_health(db)
    audit.record(db, "ml_api_connected", cfg.base_url, {"status": cfg.status}, user=admin, ip=client_ip(request))
    return config_out(db)


@router.post("/disconnect")
def disconnect(request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("ml"))):
    cfg = ml_client.get_config(db)
    cfg.connected, cfg.status = False, "disconnected"
    for m in db.scalars(select(MlModel)).all():
        m.available = False
    db.commit()
    audit.record(db, "ml_api_disconnected", cfg.base_url, user=admin, ip=client_ip(request))
    return config_out(db)


@router.post("/check")
def check(db: Session = Depends(get_db), _: User = Depends(current_user)):
    ml_client.check_health(db)
    return config_out(db)


@router.get("/models")
def models(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return [to_dict(m) for m in db.scalars(select(MlModel).order_by(MlModel.last_seen.desc())).all()]


@router.get("/endpoints")
def endpoints(_: User = Depends(current_user)):
    return [{"path": p, "method": m, "sample": SAMPLES.get(p)} for p, m in ml_client.ENDPOINTS.items()]


@router.post("/test")
def test_endpoint(body: MlTestIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("ml"))):
    if body.endpoint not in ml_client.ENDPOINTS:
        raise HTTPException(422, "Unknown endpoint")
    method = ml_client.ENDPOINTS[body.endpoint]
    if method == "POST" and body.payload is None:
        raise HTTPException(422, "This endpoint needs a JSON payload")
    try:
        code, resp, ms = ml_client.call(db, body.endpoint, body.payload, source="test", require_connected=False)
        result = {"ok": code < 400, "status_code": code, "duration_ms": round(ms, 1), "response": resp, "error": None}
    except ml_client.MLUnavailable as exc:
        result = {"ok": False, "status_code": None, "duration_ms": None, "response": None, "error": str(exc)}
    audit.record(db, "ml_api_test", body.endpoint, {"ok": result["ok"], "status": result["status_code"]},
                 user=admin, ip=client_ip(request))
    cfg = ml_client.get_config(db)
    return result | {"request": {"method": method, "url": f"{cfg.base_url}{body.endpoint}", "payload": body.payload,
                                 "headers": {"X-API-Key": "•••• (added by the backend, never sent to the browser)"}}}


@router.get("/logs")
def logs(page: int = 1, size: int = 25, source: str | None = None, ok: bool | None = None,
         db: Session = Depends(get_db), _: User = Depends(current_user)):
    stmt = select(ApiRequestLog)
    if source:
        stmt = stmt.where(ApiRequestLog.source == source)
    if ok is not None:
        stmt = stmt.where(ApiRequestLog.ok.is_(ok))
    res = paginate(db, stmt.order_by(ApiRequestLog.ts.desc()), page, size, to_dict)
    res["stats_24h"] = ml_client.recent_success_rate(db, 24)
    return res


@router.get("/jobs")
def jobs(db: Session = Depends(get_db), _: User = Depends(current_user)):
    rows = db.scalars(select(MlJob).order_by(MlJob.created_at.desc()).limit(50)).all()
    return [to_dict(r, exclude={"payload"}) | {"samples": len(r.payload.get("sample_ids", []))} for r in rows]
