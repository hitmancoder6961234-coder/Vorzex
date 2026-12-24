from fastapi import APIRouter, Depends, HTTPException, Request
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.db import get_db
from ..core.deps import client_ip, current_user, require_perm
from ..models import DependencySuggestion, Server, Service, ServiceCheck, ServiceDependency, User
from ..schemas import DependencyIn, ServiceIn, ServicePatch
from ..services import audit, discovery, graph
from .util import to_dict

router = APIRouter(prefix="/api", tags=["services"])


def _svc(db: Session, s: Service) -> dict:
    srv = db.get(Server, s.server_id) if s.server_id else None
    return to_dict(s, {"server_name": srv.name if srv else None})


@router.get("/services")
def list_services(db: Session = Depends(get_db), _: User = Depends(current_user)):
    return [_svc(db, s) for s in db.scalars(select(Service).order_by(Service.name)).all()]


@router.post("/services", status_code=201)
def create_service(body: ServiceIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("servers"))):
    if body.server_id and not db.get(Server, body.server_id):
        raise HTTPException(404, "Server not found")
    s = Service(**body.model_dump())
    db.add(s)
    db.flush()
    audit.record(db, "service_created", s.name, body.model_dump(), user=admin, ip=client_ip(request))
    return _svc(db, s)


@router.patch("/services/{service_id}")
def update_service(service_id: int, body: ServicePatch, request: Request, db: Session = Depends(get_db),
                   admin: User = Depends(require_perm("servers"))):
    s = db.get(Service, service_id)
    if not s:
        raise HTTPException(404, "Service not found")
    changes = body.model_dump(exclude_unset=True)
    for k, v in changes.items():
        setattr(s, k, v)
    audit.record(db, "service_updated", s.name, changes, user=admin, ip=client_ip(request))
    return _svc(db, s)


@router.delete("/services/{service_id}")
def delete_service(service_id: int, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("servers"))):
    s = db.get(Service, service_id)
    if not s:
        raise HTTPException(404, "Service not found")
    db.delete(s)
    audit.record(db, "service_deleted", s.name, user=admin, ip=client_ip(request))
    return {"ok": True}


@router.get("/services/{service_id}/checks")
def service_checks(service_id: int, db: Session = Depends(get_db), _: User = Depends(current_user)):
    rows = db.scalars(select(ServiceCheck).where(ServiceCheck.service_id == service_id)
                      .order_by(ServiceCheck.ts.desc()).limit(100)).all()
    return [to_dict(r) for r in rows]


@router.get("/dependencies")
def dependency_graph(db: Session = Depends(get_db), _: User = Depends(current_user)):
    services, depends_on, dependents = graph.load(db)
    servers = {s.id: s.name for s in db.scalars(select(Server)).all()}
    nodes = []
    for s in services.values():
        nodes.append({"id": s.id, "name": s.name, "kind": s.kind, "status": s.status, "server_id": s.server_id,
                      "server_name": servers.get(s.server_id), "is_demo": s.is_demo,
                      "dependents": len(graph.downstream_impact(s.id, dependents)),
                      "last_latency_ms": s.last_latency_ms, "last_error": s.last_error})
    edges = [to_dict(d) for d in db.scalars(select(ServiceDependency)).all()]
    return {"nodes": nodes, "edges": edges, "analysis": graph.analyse(db)}


@router.post("/dependencies", status_code=201)
def add_dependency(body: DependencyIn, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("servers"))):
    if body.source_id == body.target_id:
        raise HTTPException(422, "A service cannot depend on itself")
    src, tgt = db.get(Service, body.source_id), db.get(Service, body.target_id)
    if not src or not tgt:
        raise HTTPException(404, "Service not found")
    if db.scalar(select(ServiceDependency).where(ServiceDependency.source_id == body.source_id,
                                                 ServiceDependency.target_id == body.target_id)):
        raise HTTPException(409, "Dependency already exists")
    _, depends_on, _ = graph.load(db)
    if body.source_id in graph._all_upstream(body.target_id, depends_on):
        raise HTTPException(422, f"This would create a cycle: {tgt.name} already depends on {src.name}")
    d = ServiceDependency(**body.model_dump())
    db.add(d)
    db.flush()
    audit.record(db, "dependency_added", f"{src.name} -> {tgt.name}", user=admin, ip=client_ip(request))
    return to_dict(d)


@router.delete("/dependencies/{dep_id}")
def delete_dependency(dep_id: int, request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("servers"))):
    d = db.get(ServiceDependency, dep_id)
    if not d:
        raise HTTPException(404, "Dependency not found")
    db.delete(d)
    audit.record(db, "dependency_removed", str(dep_id), user=admin, ip=client_ip(request))
    return {"ok": True}


# ---------------------------------------------------------------- automatic discovery
@router.get("/dependencies/suggestions")
def list_suggestions(status: str = "pending", db: Session = Depends(get_db), _: User = Depends(current_user)):
    services = {s.id: s for s in db.scalars(select(Service)).all()}
    rows = db.scalars(select(DependencySuggestion).where(DependencySuggestion.status == status)
                      .order_by(DependencySuggestion.confidence.desc(), DependencySuggestion.id)).all()
    out = []
    for r in rows:
        a, b = services.get(r.source_id), services.get(r.target_id)
        if a and b:
            out.append(to_dict(r, {"source_name": a.name, "target_name": b.name, "source_kind": a.kind,
                                   "target_kind": b.kind, "is_demo": a.is_demo and b.is_demo}))
    return out


@router.post("/dependencies/discover")
def run_discovery(request: Request, db: Session = Depends(get_db), admin: User = Depends(require_perm("servers"))):
    res = discovery.discover(db)
    audit.record(db, "dependency_discovery_run", "", res, user=admin, ip=client_ip(request))
    return res


def _suggestion(db: Session, sid: int) -> DependencySuggestion:
    sug = db.get(DependencySuggestion, sid)
    if not sug:
        raise HTTPException(404, "Suggestion not found")
    if sug.status != "pending":
        raise HTTPException(409, f"This suggestion was already {sug.status}")
    return sug


@router.post("/dependencies/suggestions/{sid}/accept")
def accept_suggestion(sid: int, request: Request, db: Session = Depends(get_db),
                      admin: User = Depends(require_perm("servers"))):
    sug = _suggestion(db, sid)
    try:
        dep = discovery.accept(db, sug, admin.username)
    except ValueError as exc:
        raise HTTPException(422, str(exc)) from exc
    src, tgt = db.get(Service, sug.source_id), db.get(Service, sug.target_id)
    audit.record(db, "dependency_accepted", f"{src.name} -> {tgt.name}", {"method": sug.method},
                 user=admin, ip=client_ip(request))
    return to_dict(dep)


@router.post("/dependencies/suggestions/{sid}/dismiss")
def dismiss_suggestion(sid: int, request: Request, db: Session = Depends(get_db),
                       admin: User = Depends(require_perm("servers"))):
    sug = _suggestion(db, sid)
    sug.status, sug.decided_by = "dismissed", admin.username
    audit.record(db, "dependency_dismissed", str(sid), {"method": sug.method}, user=admin, ip=client_ip(request))
    return {"ok": True}
