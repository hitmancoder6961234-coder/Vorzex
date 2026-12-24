import logging
import os
import time
from contextlib import asynccontextmanager

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import JSONResponse
from sqlalchemy import select

from . import __version__
from .core.config import get_settings
from .core.db import SessionLocal
from .core.logging import setup_logging
from .core.security import hash_password
from .models import InfraEvent, Server, User
from .routers import (agent, analysis, analytics, auth, backups, dashboard, intelligence, ml, operations, search, servers, services, system,
                      users)
from .services import prometheus, scheduler

log = logging.getLogger("vorzex")


def run_migrations() -> None:
    from alembic import command
    from alembic.config import Config
    here = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
    cfg = Config(os.path.join(here, "alembic.ini"))
    cfg.set_main_option("script_location", os.path.join(here, "alembic"))
    cfg.set_main_option("sqlalchemy.url", get_settings().database_url)
    command.upgrade(cfg, "head")


def bootstrap() -> None:
    s = get_settings()
    db = SessionLocal()
    try:
        if not db.scalar(select(User).limit(1)):
            db.add(User(username=s.admin_username, full_name="Owner", role="owner",
                        password_hash=hash_password(s.admin_password),
                        must_change_password=s.admin_password in ("change-me-now", "admin")))
            log.info("created owner account '%s'", s.admin_username)
        if s.self_server_target and not db.scalar(select(Server).where(Server.exporter_target == s.self_server_target)):
            srv = Server(name=s.self_server_name or "docker-host", hostname=s.self_server_name or "docker-host",
                         kind="docker", exporter_target=s.self_server_target,
                         description="The Docker host running Vorzex (auto-registered)")
            db.add(srv)
            db.flush()
            db.add(InfraEvent(server_id=srv.id, kind="server_registered", message="Auto-registered on first start"))
        db.commit()
        prometheus.write_targets(db)
        os.makedirs(s.reports_dir, exist_ok=True)
    finally:
        db.close()


@asynccontextmanager
async def lifespan(_: FastAPI):
    s = get_settings()
    setup_logging(s.log_level)
    if s.environment == "production" and s.secret_key.startswith("dev-only"):
        log.error("SECRET_KEY is the development default - set a long random SECRET_KEY in docker-compose.yml")
    run_migrations()
    bootstrap()
    scheduler.start()
    yield
    scheduler.shutdown()


app = FastAPI(title="Vorzex API", version=__version__, lifespan=lifespan,
              description="Predictive Cloud Infrastructure Intelligence and Automated Root Cause Analysis System",
              docs_url="/api/docs", redoc_url=None, openapi_url="/api/openapi.json")

if get_settings().cors_origins:
    app.add_middleware(CORSMiddleware, allow_origins=[o.strip() for o in get_settings().cors_origins.split(",")],
                       allow_credentials=True, allow_methods=["*"], allow_headers=["*"])


@app.middleware("http")
async def headers_and_logging(request: Request, call_next):
    started = time.perf_counter()
    # versioned API: /api/v1/<x> is the same as /api/<x> (the agent API lives natively under /api/v1/agent)
    path = request.scope["path"]
    if path.startswith("/api/v1/") and not path.startswith("/api/v1/agent"):
        request.scope["path"] = "/api/" + path[len("/api/v1/"):]
        request.scope["raw_path"] = request.scope["path"].encode()
    response = await call_next(request)
    response.headers.setdefault("X-Content-Type-Options", "nosniff")
    response.headers.setdefault("X-Frame-Options", "DENY")
    response.headers.setdefault("Referrer-Policy", "same-origin")
    response.headers.setdefault("Cache-Control", "no-store")
    ms = (time.perf_counter() - started) * 1000
    if request.url.path.startswith("/api") and request.url.path != "/api/health":
        log.info("%s %s %s", request.method, request.url.path, response.status_code,
                 extra={"event": "http", "status": response.status_code, "duration_ms": round(ms, 1)})
    return response


@app.exception_handler(RequestValidationError)
async def validation_handler(_: Request, exc: RequestValidationError):
    errors = [{"field": ".".join(str(p) for p in e["loc"][1:]), "message": e["msg"]} for e in exc.errors()]
    msg = "; ".join(f"{e['field']}: {e['message']}" for e in errors[:3])
    return JSONResponse(status_code=422, content={"detail": msg or "Invalid request", "errors": errors})


@app.exception_handler(Exception)
async def unhandled(_: Request, exc: Exception):
    log.exception("unhandled error")
    return JSONResponse(status_code=500, content={"detail": "Internal server error. The event was logged."})


for r in (auth, users, servers, services, dashboard, intelligence, operations, ml, analytics, system, search, backups,
          agent, analysis):
    app.include_router(r.router)
