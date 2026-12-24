"""Agent API (/api/v1/agent/*): authenticated by the per-server token, never by a user session."""
import os

from fastapi import APIRouter, Depends, Header, HTTPException, Request
from fastapi.responses import PlainTextResponse, Response
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..models import Server
from ..schemas import AgentHeartbeatIn, AgentMetricsIn
from ..services import agent

router = APIRouter(prefix="/api/v1/agent", tags=["agent"])
FILES = os.path.join(os.path.dirname(os.path.dirname(__file__)), "agent_files")


def agent_server(request: Request, db: Session = Depends(get_db),
                 x_vorzex_server: str | None = Header(default=None),
                 authorization: str | None = Header(default=None)) -> Server:
    try:
        return agent.authenticate(db, x_vorzex_server, authorization)
    except agent.AgentAuthError as exc:
        raise HTTPException(exc.status, exc.detail) from exc


@router.post("/heartbeat")
def heartbeat(body: AgentHeartbeatIn, server: Server = Depends(agent_server), db: Session = Depends(get_db)):
    return agent.heartbeat(db, server, body)


@router.post("/metrics")
def metrics(body: AgentMetricsIn, server: Server = Depends(agent_server), db: Session = Depends(get_db)):
    try:
        return agent.ingest(db, server, body)
    except agent.AgentAuthError as exc:
        raise HTTPException(exc.status, exc.detail) from exc


@router.get("/config")
def config(server: Server = Depends(agent_server), db: Session = Depends(get_db)):
    return agent.config_for(db, server)


# ---- public downloads (no secrets inside; the token is entered on the server)
@router.get("/install.sh", response_class=PlainTextResponse)
def install_script(request: Request):
    with open(os.path.join(FILES, "install.sh"), encoding="utf-8") as f:
        script = f.read().replace("__VORZEX_URL__", agent.public_url(str(request.base_url)))
    return Response(script, media_type="text/x-shellscript; charset=utf-8",
                    headers={"Cache-Control": "no-cache", "Content-Disposition": 'inline; filename="vorzex-install.sh"'})


@router.get("/vorzex-agent.py", response_class=PlainTextResponse)
def agent_code():
    with open(os.path.join(FILES, "vorzex_agent.py"), encoding="utf-8") as f:
        code = f.read()
    return Response(code, media_type="text/x-python; charset=utf-8", headers={"Cache-Control": "no-cache"})
