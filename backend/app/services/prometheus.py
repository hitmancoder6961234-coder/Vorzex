"""Thin Prometheus HTTP API client + file_sd target management."""
import json
import logging
import os
import tempfile

import httpx
from sqlalchemy import select
from sqlalchemy.orm import Session

from ..core.config import get_settings
from ..models import Server

log = logging.getLogger("vorzex.prometheus")

NET_DEV = 'device!~"lo|veth.*|docker.*|br-.*|virbr.*|cni.*|flannel.*"'
FS = 'mountpoint="/",fstype!~"tmpfs|overlay|squashfs"'

# metric -> PromQL aggregated `by (instance)`
QUERIES: dict[str, str] = {
    "up": "max by (instance) (up)",
    "cpu_pct": '100 - avg by (instance) (rate(node_cpu_seconds_total{mode="idle"}[5m])) * 100',
    "cpu_cores": 'count by (instance) (node_cpu_seconds_total{mode="idle"})',
    "load1": "max by (instance) (node_load1)",
    "load5": "max by (instance) (node_load5)",
    "load15": "max by (instance) (node_load15)",
    "procs": "max by (instance) (node_procs_running)",
    "uptime_s": "max by (instance) (time() - node_boot_time_seconds)",
    "mem_total": "max by (instance) (node_memory_MemTotal_bytes)",
    "mem_avail": "max by (instance) (node_memory_MemAvailable_bytes)",
    "swap_total": "max by (instance) (node_memory_SwapTotal_bytes)",
    "swap_free": "max by (instance) (node_memory_SwapFree_bytes)",
    "disk_total": f"max by (instance) (node_filesystem_size_bytes{{{FS}}})",
    "disk_avail": f"max by (instance) (node_filesystem_avail_bytes{{{FS}}})",
    "disk_read_bps": "sum by (instance) (rate(node_disk_read_bytes_total[5m]))",
    "disk_write_bps": "sum by (instance) (rate(node_disk_written_bytes_total[5m]))",
    "net_in_bps": f"sum by (instance) (rate(node_network_receive_bytes_total{{{NET_DEV}}}[5m]))",
    "net_out_bps": f"sum by (instance) (rate(node_network_transmit_bytes_total{{{NET_DEV}}}[5m]))",
    "net_err_ps": f"sum by (instance) (rate(node_network_receive_errs_total{{{NET_DEV}}}[5m]) + rate(node_network_transmit_errs_total{{{NET_DEV}}}[5m]))",
    "tcp_conns": "max by (instance) (node_netstat_Tcp_CurrEstab)",
}


class PrometheusError(Exception):
    pass


def _client() -> httpx.Client:
    return httpx.Client(base_url=get_settings().prometheus_url, timeout=10)


def query_by_instance(promql: str) -> dict[str, float]:
    with _client() as c:
        r = c.get("/api/v1/query", params={"query": promql})
    if r.status_code != 200:
        raise PrometheusError(f"HTTP {r.status_code}: {r.text[:200]}")
    body = r.json()
    if body.get("status") != "success":
        raise PrometheusError(body.get("error", "query failed"))
    out: dict[str, float] = {}
    for item in body["data"]["result"]:
        inst = item["metric"].get("instance", "")
        try:
            out[inst] = float(item["value"][1])
        except (ValueError, KeyError, IndexError):
            continue
    return out


def ready() -> tuple[bool, str]:
    try:
        with _client() as c:
            r = c.get("/-/ready")
        return r.status_code == 200, "" if r.status_code == 200 else f"HTTP {r.status_code}"
    except httpx.HTTPError as exc:
        return False, str(exc)[:200]


def collect_all() -> dict[str, dict[str, float]]:
    """Run each query once for all instances. Returns {instance: {metric: value}}."""
    data: dict[str, dict[str, float]] = {}
    for name, q in QUERIES.items():
        for inst, val in query_by_instance(q).items():
            data.setdefault(inst, {})[name] = val
    return data


def write_targets(db: Session) -> None:
    """Prometheus discovers registered servers through file_sd (no restart needed)."""
    path = get_settings().prometheus_targets_file
    servers = db.scalars(select(Server).where(Server.is_demo.is_(False), Server.exporter_target != "")).all()
    content = [{"targets": [s.exporter_target], "labels": {"server_id": str(s.id), "server_name": s.name}}
               for s in servers]
    try:
        os.makedirs(os.path.dirname(path) or ".", exist_ok=True)
        fd, tmp = tempfile.mkstemp(dir=os.path.dirname(path) or ".", suffix=".tmp")
        with os.fdopen(fd, "w") as fh:
            json.dump(content, fh, indent=2)
        os.chmod(tmp, 0o644)
        os.replace(tmp, path)
    except OSError as exc:
        log.warning("could not write prometheus targets file %s: %s", path, exc)
