"""The real agent on a real Linux machine (GitHub's Ubuntu runner in CI) against a running backend.

Covers: collection from /proc, process list, resource use, first connection, interval change, network outage
with buffering and recovery, and a revoked token. Skipped on Windows / macOS.
"""
import importlib.util
import os

import socket
import sys
import threading
import time

import pytest

pytestmark = pytest.mark.skipif(not sys.platform.startswith("linux"), reason="agent reads /proc (Linux only)")

AGENT_PATH = os.path.join(os.path.dirname(__file__), "..", "app", "agent_files", "vorzex_agent.py")


def _load_agent():
    spec = importlib.util.spec_from_file_location("vorzex_agent", AGENT_PATH)
    mod = importlib.util.module_from_spec(spec)
    spec.loader.exec_module(mod)
    return mod


@pytest.fixture(scope="module")
def live_url():
    import uvicorn
    from app.main import app
    sock = socket.socket()
    sock.bind(("127.0.0.1", 0))
    port = sock.getsockname()[1]
    sock.close()
    server = uvicorn.Server(uvicorn.Config(app, host="127.0.0.1", port=port, log_level="warning", lifespan="off"))
    t = threading.Thread(target=server.run, daemon=True)
    t.start()
    for _ in range(100):
        if server.started:
            break
        time.sleep(0.05)
    yield f"http://127.0.0.1:{port}"
    server.should_exit = True
    t.join(5)


def test_collector_reads_this_machine():
    ag = _load_agent()
    col = ag.Collector()
    info = col.system_info()
    assert info["kernel"] and info["arch"] and info["cpu_cores"] >= 1 and info["mem_total"] > 0
    assert info["interfaces"], "at least one network interface"
    m = col.metrics()
    for key in ("cpu_pct", "mem_pct", "disk_pct", "load1", "uptime_s", "procs", "swap_pct"):
        assert key in m, key
    assert 0 <= m["cpu_pct"] <= 100 and 0 < m["mem_pct"] < 100 and 0 < m["disk_pct"] <= 100
    assert len(m["per_core"]) == info["cpu_cores"]
    # burn some CPU in this process so it shows up as the busiest one
    end = time.time() + 0.6
    while time.time() < end:
        pass
    procs = col.processes()
    assert procs["total"] > 5 and len(procs["top_cpu"]) == 5 and len(procs["top_mem"]) == 5
    assert os.getpid() in [p["pid"] for p in procs["top_cpu"]]
    assert not col.errors, col.errors


def test_agent_is_lightweight():
    import resource
    ag = _load_agent()
    col = ag.Collector()
    col.metrics()                       # first run includes a 1 s baseline sleep
    before = resource.getrusage(resource.RUSAGE_SELF)
    t0 = time.perf_counter()
    for _ in range(5):
        col.metrics()
        col.processes()
    after = resource.getrusage(resource.RUSAGE_SELF)
    cpu_per_collection = ((after.ru_utime + after.ru_stime) - (before.ru_utime + before.ru_stime)) / 5
    wall = (time.perf_counter() - t0) / 5
    print(f"\nagent cost per collection: {cpu_per_collection * 1000:.1f} ms CPU, {wall * 1000:.1f} ms wall")
    assert cpu_per_collection < 0.25, "a collection must stay well under a quarter second of CPU"
    payload = {"metrics": col.metrics(), "processes": col.processes()}
    import json
    size = len(json.dumps(payload))
    print(f"report size: {size} bytes")
    assert size < 8000, "a report should be a few kilobytes"


def test_end_to_end_connect_interval_outage_and_revoke(client, live_url, tmp_path):
    ag = _load_agent()
    srv = client.post("/api/servers", json={"name": "ci-ubuntu", "source": "agent", "distro": "ubuntu",
                                            "monitoring_interval_s": 300}).json()
    cfg = {"VORZEX_URL": live_url, "VORZEX_SERVER_ID": str(srv["id"]), "VORZEX_TOKEN": srv["agent_token"],
           "VORZEX_STATE_DIR": str(tmp_path)}
    a = ag.Agent(cfg)

    # 1. first contact -> Connected, system info stored
    assert a.heartbeat() is True
    s = client.get(f"/api/servers/{srv['id']}").json()
    assert s["agent_status"] == "connected" and s["kernel"] == os.uname().release

    # 2. first report -> metrics and processes visible in Vorzex
    assert a.send(a.report()) is True
    s = client.get(f"/api/servers/{srv['id']}").json()
    assert s["latest"]["cpu_pct"] is not None and s["status"] in ("healthy", "warning", "critical")
    assert client.get(f"/api/servers/{srv['id']}/processes").json()["snapshot"]["total"] > 5

    # 3. interval changed in the dashboard reaches the running agent without reinstalling
    client.patch(f"/api/servers/{srv['id']}", json={"monitoring_interval_s": 60})
    a.heartbeat()
    assert a.interval == 60

    # 4. central API unreachable -> reports are buffered on disk, then delivered once it is back
    a.client.base = "http://127.0.0.1:9/api/v1/agent"           # nothing listens on port 9
    time.sleep(1.1)                                              # reports less than 1 s apart count as duplicates
    a.send(a.report())
    time.sleep(1.1)
    a.send(a.report())
    assert len(a.buffer.items) == 2 and os.path.exists(tmp_path / "buffer.jsonl")
    reloaded = ag.Buffer(str(tmp_path))                          # survives an agent restart
    assert len(reloaded.items) == 2
    a.client.base = live_url + "/api/v1/agent"
    assert a.heartbeat() is True
    a.flush_buffer()
    assert len(a.buffer.items) == 0
    raw = client.get(f"/api/servers/{srv['id']}/metrics", params={"range": "1h"}).json()["raw_count"]
    assert raw == 3

    # 5. revoked token -> refused, the agent backs off instead of hammering the API
    client.delete(f"/api/servers/{srv['id']}/agent-token")
    assert a.heartbeat() is False and a.backoff_until > time.time()
    client.delete(f"/api/servers/{srv['id']}")
