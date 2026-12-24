"""Service dependency graph helpers (manually configured dependencies)."""
from collections import defaultdict, deque

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..models import Service, ServiceDependency

UNHEALTHY = {"down", "degraded"}


def load(db: Session) -> tuple[dict[int, Service], dict[int, set[int]], dict[int, set[int]]]:
    services = {s.id: s for s in db.scalars(select(Service)).all()}
    depends_on: dict[int, set[int]] = defaultdict(set)   # source -> targets
    dependents: dict[int, set[int]] = defaultdict(set)   # target -> sources
    for d in db.scalars(select(ServiceDependency)).all():
        depends_on[d.source_id].add(d.target_id)
        dependents[d.target_id].add(d.source_id)
    return services, depends_on, dependents


def downstream_impact(start: int, dependents: dict[int, set[int]]) -> set[int]:
    """Every service that (transitively) depends on `start`."""
    seen, q = set(), deque([start])
    while q:
        cur = q.popleft()
        for nxt in dependents.get(cur, ()):
            if nxt not in seen:
                seen.add(nxt)
                q.append(nxt)
    return seen


def paths_from(start: int, dependents: dict[int, set[int]], services: dict[int, Service], limit: int = 20) -> list[list[str]]:
    """Propagation paths: root -> ... -> top-level dependent (names)."""
    out: list[list[str]] = []

    def walk(node: int, path: list[int]) -> None:
        if len(out) >= limit:
            return
        nxt = [n for n in dependents.get(node, ()) if n not in path]
        if not nxt:
            if len(path) > 1:
                out.append([services[i].name for i in path if i in services])
            return
        for n in nxt:
            walk(n, path + [n])

    walk(start, [start])
    return out


def analyse(db: Session, service_ids: set[int] | None = None) -> dict:
    """Find root components among unhealthy services and what they impact."""
    services, depends_on, dependents = load(db)
    unhealthy = {sid for sid, s in services.items() if s.status in UNHEALTHY}
    if service_ids is not None:
        unhealthy &= service_ids | {t for sid in service_ids for t in _all_upstream(sid, depends_on)}
    roots = [sid for sid in unhealthy if not (depends_on.get(sid, set()) & {u for u in services if services[u].status in UNHEALTHY})]
    affected: set[int] = set()
    paths: list[list[str]] = []
    for r in roots:
        affected |= downstream_impact(r, dependents)
        paths += paths_from(r, dependents, services)
    # investigate-first: roots ordered by number of affected dependents
    order = sorted(roots, key=lambda r: -len(downstream_impact(r, dependents)))
    return {
        "root_components": [_brief(services[r]) for r in order],
        "affected_services": [_brief(services[a]) for a in sorted(affected) if a in services],
        "propagation_paths": paths,
        "investigate_first": [services[r].name for r in order],
        "unhealthy": [_brief(services[u]) for u in sorted(unhealthy)],
    }


def _all_upstream(sid: int, depends_on: dict[int, set[int]]) -> set[int]:
    seen, q = set(), deque([sid])
    while q:
        cur = q.popleft()
        for n in depends_on.get(cur, ()):
            if n not in seen:
                seen.add(n)
                q.append(n)
    return seen


def _brief(s: Service) -> dict:
    return {"id": s.id, "name": s.name, "kind": s.kind, "status": s.status, "server_id": s.server_id}
