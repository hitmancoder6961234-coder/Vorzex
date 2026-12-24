"""Push agents: per-server tokens, heartbeats and metric reports.

Security model
  * every server has its own random token; only its SHA-256 is stored, the token is shown once
  * a request must name the server (X-Vorzex-Server) AND carry that server's token: a token can never write
    data for another server, and nothing an agent sends can read data back
  * tokens can be rotated (old one stops working at once) or revoked
"""
from __future__ import annotations

import hashlib
import hmac
import secrets
import threading
import time
from collections import defaultdict, deque
from datetime import datetime, timedelta, timezone

from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..models import InfraEvent, LogEntry, MetricSample, ProcessSnapshot, Server, utcnow
from ..schemas import AgentHeartbeatIn, AgentMetricsIn
from . import detector, incidents, settings_store

AGENT_VERSION = "1.0.0"          # latest agent shipped with this backend
RATE_PER_MIN = 30                # requests per server per minute (heartbeat 1/min + reports + buffer flush)
FUTURE_SKEW = timedelta(minutes=5)
MAX_AGE = timedelta(days=7)
EVENT_ALERTS = {                 # agent event kind -> (alert rule, severity, title)
    "oom": ("oom_kill", "high", "Out-of-memory kill"),
    "service_failed": ("service_failed", "medium", "Service failure"),
    "segfault": ("process_crash", "medium", "Process crashed"),
    "disk_error": ("disk_error", "high", "Disk / filesystem error"),
}
_rate: dict[int, deque] = defaultdict(deque)
_rate_lock = threading.Lock()


class AgentAuthError(Exception):
    def __init__(self, status: int, detail: str):
        super().__init__(detail)
        self.status, self.detail = status, detail


def _hash(token: str) -> str:
    return hashlib.sha256(token.encode()).hexdigest()


def issue_token(server: Server) -> str:
    token = "vzx_" + secrets.token_urlsafe(32)
    server.agent_token_hash = _hash(token)
    server.agent_token_hint = token[:8] + "…"
    server.agent_token_created_at = utcnow()
    return token


def rate_limited(server_id: int) -> bool:
    now = time.monotonic()
    with _rate_lock:
        q = _rate[server_id]
        while q and now - q[0] > 60:
            q.popleft()
        if len(q) >= RATE_PER_MIN:
            return True
        q.append(now)
        return False


def authenticate(db: Session, server_header: str | None, authorization: str | None) -> Server:
    if not server_header or not server_header.strip().isdigit():
        raise AgentAuthError(401, "Missing or invalid X-Vorzex-Server header")
    token = (authorization or "").removeprefix("Bearer ").strip()
    if not token.startswith("vzx_"):
        raise AgentAuthError(401, "Missing agent token")
    server = db.get(Server, int(server_header))
    if not server or server.source != "agent" or server.is_demo:
        raise AgentAuthError(401, "Unknown server or wrong token")
    if server.agent_status == "revoked" or not server.agent_token_hash:
        raise AgentAuthError(401, "This server's agent token was revoked")
    if not hmac.compare_digest(server.agent_token_hash, _hash(token)):
        server.last_auth_failure_at = utcnow()
        contacts = [t for t in (server.last_heartbeat, server.last_report_at) if t]
        if not contacts:
            server.agent_status, server.agent_error = "auth_failed", "An agent tried to connect with a wrong token"
        db.commit()
        raise AgentAuthError(401, "Unknown server or wrong token")
    if rate_limited(server.id):
        raise AgentAuthError(429, "Too many requests from this agent")
    return server


def config_for(db: Session, server: Server) -> dict:
    interval = server.monitoring_interval_s or int(settings_store.get(db, "monitoring_interval_s"))
    return {"server_id": server.id, "server_name": server.name, "interval_s": interval,
            "collect": {"processes": True, "events": True}, "latest_agent_version": AGENT_VERSION}


def _mark_contact(db: Session, server: Server, version: str) -> None:
    now = utcnow()
    was = server.agent_status
    if version:
        server.agent_version = version
    if not server.first_contact_at:
        server.first_contact_at = now
        db.add(InfraEvent(server_id=server.id, kind="agent_connected", message=f"Agent {version} connected for the first time"))
    elif was in ("offline", "auth_failed", "agent_error"):
        db.add(InfraEvent(server_id=server.id, kind="status_change", message=f"{was} -> connected (agent is reporting again)"))
        incidents.clear_alerts(db, server.id, {"server_down"})
    server.agent_status = "connected"
    server.last_seen = now


def heartbeat(db: Session, server: Server, body: AgentHeartbeatIn) -> dict:
    _mark_contact(db, server, body.agent_version)
    server.last_heartbeat = utcnow()
    if body.system:
        sysinfo = body.system
        server.os_name, server.kernel, server.arch = sysinfo.os_name, sysinfo.kernel, sysinfo.arch
        if sysinfo.cpu_cores:
            server.cpu_cores = sysinfo.cpu_cores
        if not server.hostname and sysinfo.hostname:
            server.hostname = sysinfo.hostname
        server.system_info = sysinfo.model_dump()
    if server.status == "unknown" and not server.last_report_at:
        server.status, server.status_reason = "unknown", "Agent connected - waiting for the first metric report"
    db.commit()
    return {"ok": True, "config": config_for(db, server), "server_time": utcnow().isoformat()}


def ingest(db: Session, server: Server, body: AgentMetricsIn) -> dict:
    """Store one report. Only fresh reports run alerting; buffered / late ones are stored as history."""
    now = utcnow()
    ts = datetime.fromtimestamp(body.collected_at, timezone.utc)
    if ts > now + FUTURE_SKEW:
        raise AgentAuthError(422, "collected_at is in the future - check the server clock (NTP)")
    if ts < now - MAX_AGE:
        raise AgentAuthError(422, "report is older than 7 days")
    dup = db.scalar(select(MetricSample.id).where(MetricSample.server_id == server.id,
                                                   MetricSample.ts.between(ts - timedelta(seconds=1), ts + timedelta(seconds=1))))
    _mark_contact(db, server, body.agent_version)
    if dup:
        db.commit()
        return {"ok": True, "status": "duplicate", "config": config_for(db, server)}

    m = body.metrics
    sample = MetricSample(server_id=server.id, ts=ts, **{k: getattr(m, k) for k in (
        "cpu_pct", "load1", "load5", "load15", "procs", "uptime_s", "mem_total", "mem_used", "mem_avail", "mem_pct",
        "swap_pct", "disk_total", "disk_used", "disk_pct", "disk_read_bps", "disk_write_bps", "net_in_bps",
        "net_out_bps", "net_err_ps", "tcp_conns", "iowait_pct", "temp_c", "net_drop_ps")})
    db.add(sample)
    if body.processes:
        db.add(ProcessSnapshot(server_id=server.id, ts=ts, total=body.processes.total,
                               top_cpu=[p.model_dump() for p in body.processes.top_cpu],
                               top_mem=[p.model_dump() for p in body.processes.top_mem]))
    for e in body.events:
        ets = datetime.fromtimestamp(e.ts, timezone.utc)
        db.add(LogEntry(server_id=server.id, ts=ets, level=e.level, source=f"agent:{e.source}"[:80], message=e.message))
    server.agent_error = "; ".join(body.errors)[:500]
    interval = server.monitoring_interval_s or int(settings_store.get(db, "monitoring_interval_s"))
    latest = server.last_report_at
    fresh = not body.buffered and (now - ts) <= timedelta(seconds=2 * interval + 120) and \
        (latest is None or ts >= latest)
    if latest is None or ts > latest:
        server.last_report_at = ts
        server.last_collected = ts
    db.flush()
    new_incidents: list[int] = []
    if fresh:
        _evaluate(db, server, sample, body, new_incidents)
    db.commit()
    if fresh:
        from . import monitor
        monitor._ml_batch(db, [(server, sample)])
        for iid in new_incidents:
            monitor.investigate_async(iid)
    return {"ok": True, "status": "stored" if fresh else "stored_history", "config": config_for(db, server)}


def _evaluate(db: Session, server: Server, sample: MetricSample, body: AgentMetricsIn, new_incidents: list[int]):
    from . import monitor
    thresholds = settings_store.get(db, "thresholds")
    values = {"cpu_pct": sample.cpu_pct, "mem_pct": sample.mem_pct, "disk_pct": sample.disk_pct}
    monitor.evaluate_critical(db, server, values, thresholds, new_incidents)
    anomalies = detector.detect_for_sample(db, server, sample)
    monitor._alerts_for_sample(db, server, sample, anomalies)
    monitor._trend_forecasts(db, server)
    for e in body.events:
        rule = EVENT_ALERTS.get(e.kind)
        if not rule:
            continue
        key, severity, label = rule
        _, inc, new = incidents.raise_alert(
            db, server=server, rule=f"{key}:{e.source}"[:60], severity=severity, important=severity == "high",
            title=f"{server.name}: {label} ({e.source.removeprefix('agent:')})",
            description=e.message, metric={"event": e.kind})
        db.add(InfraEvent(server_id=server.id, ts=datetime.fromtimestamp(e.ts, timezone.utc), kind=f"agent_{e.kind}",
                          message=f"{e.source}: {e.message[:300]}"))
        if new and inc:
            new_incidents.append(inc.id)


def public_url(request_base: str) -> str:
    return (get_settings().public_url or request_base).rstrip("/")


DISTRO_FAMILY = {"ubuntu": "debian", "debian": "debian", "fedora": "rhel", "rhel": "rhel", "rocky": "rhel",
                 "alma": "rhel", "centos": "rhel", "opensuse": "suse"}
PREREQ = {
    "debian": "sudo apt-get update && sudo apt-get install -y curl python3",
    "rhel": "sudo dnf install -y curl python3",
    "suse": "sudo zypper install -y curl python3",
    "other": "# make sure curl (or wget), python3 (3.6+) and systemd are installed",
}


def setup_instructions(server: Server, base: str) -> dict:
    """Commands that match the real installer (backend/app/agent_files/install.sh)."""
    family = DISTRO_FAMILY.get(server.distro, "other")
    url = public_url(base)
    install_url = f"{url}/api/v1/agent/install.sh"
    return {
        "server_id": server.id, "api_url": url, "install_url": install_url, "distro": server.distro or "other",
        "family": family, "agent_version": AGENT_VERSION, "token_hint": server.agent_token_hint,
        "steps": [
            {"title": "Install the prerequisites", "command": PREREQ[family],
             "note": "Usually already installed on Ubuntu and Debian."},
            {"title": "Download the installer", "command": f"curl -fsSL {install_url} -o vorzex-install.sh"},
            {"title": "Install and start the agent", "command": f"sudo bash vorzex-install.sh --server-id {server.id}",
             "note": "It asks for the agent token (input hidden), creates a read-only service account, installs a "
                     "systemd service that starts on boot and restarts after a failure, and starts it."},
            {"title": "Check that it is running", "command": "systemctl status vorzex-agent --no-pager"},
            {"title": "Follow the agent log (optional)", "command": "journalctl -u vorzex-agent -f"},
        ],
        "uninstall": "sudo bash vorzex-install.sh --uninstall",
        "requirements": ["Linux with systemd (Ubuntu 18.04+, Debian 10+, Fedora, RHEL / Rocky / Alma 8+, openSUSE)",
                         "python3 3.6 or newer", "Outbound HTTPS (port 443) to " + url,
                         "No inbound port, public IP or tunnel is needed on this server"],
    }
