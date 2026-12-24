"""Client for the independent ML service on the separate laptop.

The API key never leaves the backend: it is stored encrypted in the DB and only
sent as a header from here. Every call is written to api_request_logs (without
credentials). If the laptop is offline, callers get MLUnavailable and must not
fabricate results.
"""
from __future__ import annotations

import logging
import time
from datetime import timedelta

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..core.security import decrypt_secret, encrypt_secret
from ..models import ApiConfig, ApiRequestLog, MlModel, utcnow

log = logging.getLogger("vorzex.ml")

ENDPOINTS = {
    "/health": "GET",
    "/detect-anomaly": "POST",
    "/predict-failure": "POST",
    "/analyse-infrastructure": "POST",
    "/classify-issue": "POST",
    "/get-recommendations": "POST",
    "/evaluation": "GET",
}


class MLUnavailable(Exception):
    pass


def get_config(db: Session) -> ApiConfig:
    cfg = db.scalar(select(ApiConfig).limit(1))
    if cfg is None:
        s = get_settings()
        cfg = ApiConfig(base_url=s.ml_api_url.rstrip("/"), api_key_enc=encrypt_secret(s.ml_api_key),
                        connected=bool(s.ml_api_url))
        db.add(cfg)
        db.commit()
    return cfg


def is_available(db: Session) -> bool:
    cfg = get_config(db)
    return cfg.connected and cfg.status == "online"


def call(db: Session, endpoint: str, payload: dict | None = None, source: str = "system",
         require_connected: bool = True) -> tuple[int, dict, float]:
    """Returns (status_code, json_body, duration_ms). Raises MLUnavailable on transport errors."""
    if endpoint not in ENDPOINTS:
        raise ValueError(f"Unknown ML endpoint {endpoint}")
    cfg = get_config(db)
    if not cfg.base_url:
        raise MLUnavailable("ML API base URL is not configured")
    if require_connected and not cfg.connected:
        raise MLUnavailable("ML API is disconnected by an administrator")
    method = ENDPOINTS[endpoint]
    headers = {"X-API-Key": decrypt_secret(cfg.api_key_enc)} if cfg.api_key_enc else {}
    started = time.perf_counter()
    entry = ApiRequestLog(endpoint=endpoint, method=method, source=source)
    try:
        with httpx.Client(base_url=cfg.base_url, timeout=get_settings().ml_timeout_seconds, headers=headers) as c:
            r = c.request(method, endpoint, json=payload if method == "POST" else None)
        duration = (time.perf_counter() - started) * 1000
        entry.status_code, entry.duration_ms, entry.ok = r.status_code, duration, r.status_code < 400
        try:
            body = r.json()
        except ValueError:
            body = {"raw": r.text[:2000]}
        if r.status_code >= 400:
            detail = body.get("detail") if isinstance(body, dict) else None
            entry.error = str(detail or body)[:500]
        db.add(entry)
        db.commit()
        return r.status_code, body, duration
    except httpx.HTTPError as exc:
        duration = (time.perf_counter() - started) * 1000
        entry.duration_ms, entry.ok, entry.error = duration, False, f"{type(exc).__name__}: {exc}"[:500]
        db.add(entry)
        db.commit()
        raise MLUnavailable(entry.error) from exc


def check_health(db: Session) -> ApiConfig:
    """Lightweight health probe; also refreshes the model registry from /health."""
    cfg = get_config(db)
    cfg.last_check_at = utcnow()
    if not cfg.connected or not cfg.base_url:
        cfg.status = "disconnected"
        db.commit()
        return cfg
    try:
        code, body, ms = call(db, "/health")
        cfg.last_latency_ms = round(ms, 1)
        if code == 200:
            cfg.status, cfg.last_error, cfg.last_ok_at, cfg.health = "online", "", utcnow(), body
            _sync_models(db, body)
        else:
            cfg.status, cfg.last_error = "error", f"HTTP {code}: {str(body)[:200]}"
    except MLUnavailable as exc:
        prev = cfg.status
        cfg.status, cfg.last_error = "offline", str(exc)[:500]
        if prev == "online":
            for m in db.scalars(select(MlModel)).all():
                m.available = False
    db.commit()
    return cfg


def _sync_models(db: Session, health: dict) -> None:
    seen = set()
    for m in health.get("models", []) or []:
        name, version = str(m.get("name", "unknown")), str(m.get("version", "unknown"))
        row = db.scalar(select(MlModel).where(MlModel.name == name, MlModel.version == version))
        if row is None:
            row = MlModel(name=name, version=version, kind=str(m.get("kind", "")))
            db.add(row)
        row.kind = str(m.get("kind", row.kind))
        row.algorithm = str(m.get("algorithm", ""))
        row.loaded = bool(m.get("loaded", False))
        row.available = row.loaded
        row.calibrated = bool(m.get("calibrated", False))
        row.trained_at = str(m.get("trained_at", ""))
        row.metrics = m.get("metrics") or {}
        row.details = {k: v for k, v in m.items() if k not in {"metrics"}}
        row.last_seen = utcnow()
        seen.add((name, version))
    for row in db.scalars(select(MlModel)).all():
        if (row.name, row.version) not in seen:
            row.available = False
            row.loaded = False


def model_version(db: Session, kind: str) -> tuple[str, str]:
    row = db.scalar(select(MlModel).where(MlModel.kind == kind, MlModel.available.is_(True))
                    .order_by(MlModel.last_seen.desc()))
    return (row.name, row.version) if row else ("", "")


def recent_success_rate(db: Session, hours: int = 24) -> dict:
    since = utcnow() - timedelta(hours=hours)
    rows = db.scalars(select(ApiRequestLog).where(ApiRequestLog.ts >= since)).all()
    if not rows:
        return {"requests": 0, "success_rate": None, "avg_ms": None, "p95_ms": None}
    durations = sorted(r.duration_ms for r in rows if r.duration_ms is not None)
    return {
        "requests": len(rows),
        "success_rate": round(100 * sum(1 for r in rows if r.ok) / len(rows), 2),
        "avg_ms": round(sum(durations) / len(durations), 1) if durations else None,
        "p95_ms": round(durations[int(0.95 * (len(durations) - 1))], 1) if durations else None,
    }
