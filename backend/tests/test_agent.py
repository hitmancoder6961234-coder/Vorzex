"""Push agent: registration, per-server tokens, reports, offline detection, versioned API."""
import time

from fastapi.testclient import TestClient

from app.main import app
from app.services import agent as agent_svc

AGENT_FILE = "app/agent_files/vorzex_agent.py"


def _register(client, name, **extra):
    r = client.post("/api/servers", json={"name": name, "source": "agent", "distro": "ubuntu", **extra})
    assert r.status_code == 201, r.text
    return r.json()


def _h(server_id, token):
    return {"X-Vorzex-Server": str(server_id), "Authorization": f"Bearer {token}"}


def _report(ts=None, **metrics):
    return {"collected_at": ts or time.time(), "agent_version": "1.0.0",
            "metrics": {"cpu_pct": 12.5, "mem_pct": 40.0, "disk_pct": 55.0, "load1": 0.3, "mem_total": 4e9,
                        "iowait_pct": 0.4, **metrics},
            "processes": {"total": 120, "top_cpu": [{"pid": 812, "ppid": 1, "name": "python3", "state": "R",
                                                     "cpu_pct": 78.0, "mem_pct": 12.0, "rss": 5e8,
                                                     "started_at": time.time() - 300}], "top_mem": []}}


def test_register_agent_server_shows_token_once(client):
    out = _register(client, "agent-01")
    assert out["agent_token"].startswith("vzx_") and out["agent_status"] == "pending_setup"
    assert "agent_token_hash" not in out
    assert out["setup"]["steps"][2]["command"] == f"sudo bash vorzex-install.sh --server-id {out['id']}"
    assert out["setup"]["family"] == "debian"
    again = client.get(f"/api/servers/{out['id']}").json()
    assert "agent_token" not in again and "agent_token_hash" not in again
    assert again["agent_token_hint"] == out["agent_token"][:8] + "…"
    client.delete(f"/api/servers/{out['id']}")


def test_heartbeat_report_and_isolation(client):
    a, b = _register(client, "agent-a"), _register(client, "agent-b")
    with TestClient(app) as anon:
        # no session cookie is needed, only the server's own token
        r = anon.post("/api/v1/agent/heartbeat", headers=_h(a["id"], a["agent_token"]),
                      json={"agent_version": "1.0.0", "system": {"hostname": "a.local", "os_name": "Ubuntu 24.04 LTS",
                                                                 "kernel": "6.8.0", "arch": "x86_64", "cpu_cores": 4}})
        assert r.status_code == 200, r.text
        assert r.json()["config"]["interval_s"] == 300
        # server B's token cannot write for server A, and an unknown token gets the same answer
        assert anon.post("/api/v1/agent/metrics", headers=_h(a["id"], b["agent_token"]), json=_report()).status_code == 401
        assert anon.post("/api/v1/agent/metrics", headers=_h(a["id"], "vzx_wrongwrongwrongwrongwrong"), json=_report()).status_code == 401
        assert anon.post("/api/v1/agent/metrics", headers={"X-Vorzex-Server": str(a["id"])}, json=_report()).status_code == 401
        # the agent API never exposes monitoring data
        assert anon.get(f"/api/servers/{a['id']}", headers=_h(a["id"], a["agent_token"])).status_code == 401
        r = anon.post("/api/v1/agent/metrics", headers=_h(a["id"], a["agent_token"]), json=_report())
        assert r.status_code == 200 and r.json()["status"] == "stored", r.text
    s = client.get(f"/api/servers/{a['id']}").json()
    assert s["agent_status"] == "connected" and s["os_name"] == "Ubuntu 24.04 LTS" and s["cpu_cores"] == 4
    assert s["latest"]["cpu_pct"] == 12.5 and s["latest"]["iowait_pct"] == 0.4 and s["status"] == "healthy"
    procs = client.get(f"/api/servers/{a['id']}/processes").json()
    assert procs["snapshot"]["top_cpu"][0]["name"] == "python3"
    assert client.get(f"/api/servers/{b['id']}").json()["agent_status"] == "pending_setup"
    client.delete(f"/api/servers/{a['id']}")
    client.delete(f"/api/servers/{b['id']}")


def test_duplicates_late_reports_and_validation(client):
    a = _register(client, "agent-dup")
    h = _h(a["id"], a["agent_token"])
    with TestClient(app) as anon:
        ts = time.time()
        assert anon.post("/api/v1/agent/metrics", headers=h, json=_report(ts)).json()["status"] == "stored"
        assert anon.post("/api/v1/agent/metrics", headers=h, json=_report(ts)).json()["status"] == "duplicate"
        # buffered report from an hour ago: kept as history, no alerting
        old = _report(ts - 3600, cpu_pct=99.0)
        old["buffered"] = True
        assert anon.post("/api/v1/agent/metrics", headers=h, json=old).json()["status"] == "stored_history"
        assert anon.post("/api/v1/agent/metrics", headers=h, json=_report(ts + 3600)).status_code == 422  # clock ahead
        assert anon.post("/api/v1/agent/metrics", headers=h, json=_report(cpu_pct=250)).status_code == 422  # invalid
    alerts = client.get("/api/alerts", params={"size": 100}).json()["items"]
    assert not any(x["server_id"] == a["id"] and x["rule"] == "cpu_critical" for x in alerts)
    client.delete(f"/api/servers/{a['id']}")


def test_critical_values_and_events_raise_alerts(client):
    a = _register(client, "agent-hot")
    with TestClient(app) as anon:
        body = _report(cpu_pct=99.0)
        body["events"] = [{"ts": time.time(), "level": "error", "kind": "oom", "source": "kernel",
                           "message": "Out of memory: Killed process 4242 (java)"}]
        assert anon.post("/api/v1/agent/metrics", headers=_h(a["id"], a["agent_token"]), json=body).status_code == 200
    alerts = [x for x in client.get("/api/alerts", params={"size": 100}).json()["items"] if x["server_id"] == a["id"]]
    rules = {x["rule"]: x["severity"] for x in alerts}
    assert rules.get("cpu_critical") == "critical"
    assert rules.get("oom_kill:kernel") == "high"
    assert client.get(f"/api/servers/{a['id']}").json()["status"] == "critical"
    client.delete(f"/api/servers/{a['id']}")


def test_rotate_and_revoke_token(client):
    a = _register(client, "agent-rot")
    old = a["agent_token"]
    new = client.post(f"/api/servers/{a['id']}/agent-token").json()["agent_token"]
    assert new != old
    with TestClient(app) as anon:
        assert anon.get("/api/v1/agent/config", headers=_h(a["id"], old)).status_code == 401
        assert anon.get("/api/v1/agent/config", headers=_h(a["id"], new)).status_code == 200
        assert client.delete(f"/api/servers/{a['id']}/agent-token").json()["agent_status"] == "revoked"
        r = anon.get("/api/v1/agent/config", headers=_h(a["id"], new))
        assert r.status_code == 401 and "revoked" in r.json()["detail"]
    actions = client.get("/api/audit").json()["actions"]
    assert "agent_token_rotated" in actions and "agent_token_revoked" in actions
    client.delete(f"/api/servers/{a['id']}")


def test_offline_after_silence_and_recovery(client):
    from datetime import timedelta
    from app.core.db import SessionLocal
    from app.models import Server, utcnow
    from app.services import monitor
    a = _register(client, "agent-off")
    with TestClient(app) as anon:
        anon.post("/api/v1/agent/heartbeat", headers=_h(a["id"], a["agent_token"]), json={"agent_version": "1.0.0"})
    db = SessionLocal()
    s = db.get(Server, a["id"])
    s.last_heartbeat = utcnow() - timedelta(minutes=12)
    db.commit()
    monitor.agent_health(db, [])
    db.commit()
    db.close()
    srv = client.get(f"/api/servers/{a['id']}").json()
    assert srv["agent_status"] == "offline" and srv["status"] == "offline"
    alerts = [x for x in client.get("/api/alerts", params={"size": 100}).json()["items"] if x["server_id"] == a["id"]]
    assert any(x["rule"] == "server_down" and x["status"] != "resolved" for x in alerts)
    with TestClient(app) as anon:
        anon.post("/api/v1/agent/heartbeat", headers=_h(a["id"], a["agent_token"]), json={"agent_version": "1.0.0"})
    assert client.get(f"/api/servers/{a['id']}").json()["agent_status"] == "connected"
    client.delete(f"/api/servers/{a['id']}")


def test_interval_change_reaches_agent(client):
    a = _register(client, "agent-iv", monitoring_interval_s=60)
    h = _h(a["id"], a["agent_token"])
    with TestClient(app) as anon:
        assert anon.get("/api/v1/agent/config", headers=h).json()["interval_s"] == 60
        assert client.patch(f"/api/servers/{a['id']}", json={"monitoring_interval_s": 1800}).status_code == 200
        assert anon.get("/api/v1/agent/config", headers=h).json()["interval_s"] == 1800
    client.delete(f"/api/servers/{a['id']}")


def test_versioned_api_and_downloads(client):
    assert client.get("/api/v1/servers").status_code == 200
    assert client.get("/api/v1/servers").json() == client.get("/api/servers").json()
    with TestClient(app) as anon:
        sh = anon.get("/api/v1/agent/install.sh")
        assert sh.status_code == 200 and "https://vorzex.test" in sh.text and "__VORZEX_URL__" not in sh.text
        py = anon.get("/api/v1/agent/vorzex-agent.py")
        assert py.status_code == 200 and f'AGENT_VERSION = "{agent_svc.AGENT_VERSION}"' in py.text


def test_agent_file_has_no_secrets_and_matches_version():
    src = open(AGENT_FILE, encoding="utf-8").read()
    assert f'AGENT_VERSION = "{agent_svc.AGENT_VERSION}"' in src
    assert "cmdline" not in src  # only process names are sent, never command lines (may contain secrets)


def test_process_level_root_cause_and_diagnosis(client):
    """CPU spike on an agent server: the RCA names the process, the diagnosis separates facts from inferences."""
    from app.core.db import SessionLocal
    from app.services import rca
    a = _register(client, "agent-rca", monitoring_interval_s=60)
    h = _h(a["id"], a["agent_token"])
    now = time.time()
    with TestClient(app) as anon:
        anon.post("/api/v1/agent/heartbeat", headers=h, json={"agent_version": "1.0.0", "system": {"cpu_cores": 2}})
        for i, cpu in enumerate([10, 11, 9, 12]):           # normal before
            body = _report(now - 600 + i * 60, cpu_pct=cpu)
            body["processes"]["top_cpu"][0].update(pid=100, name="nginx", cpu_pct=5, started_at=now - 86400)
            anon.post("/api/v1/agent/metrics", headers=h, json=body)
        spike = _report(now, cpu_pct=97.0)
        spike["processes"]["top_cpu"][0].update(pid=812, name="python3", cpu_pct=180.0, started_at=now - 300)
        assert anon.post("/api/v1/agent/metrics", headers=h, json=spike).json()["status"] == "stored"
    inc = next(x for x in client.get("/api/incidents", params={"size": 100}).json()["items"] if x["server_id"] == a["id"])
    db = SessionLocal()
    inv = rca.run(db, inc["id"])
    inv_id = inv.id
    db.close()
    d = client.get(f"/api/analysis/{inv_id}").json()
    diag = d["diagnosis"]
    assert diag["most_likely_cause"]["cause"] == "process_cpu", diag["most_likely_cause"]
    assert any("python3 (PID 812)" in s for s in diag["most_likely_cause"]["supporting"])
    assert "python3" in diag["narrative"] and "not confirmed" in diag["narrative"]
    assert any(o["kind"] == "process" for o in diag["observations"])
    assert diag["explainer"]["name"] == "rules" and diag["read_only"] is True
    assert any(t["kind"] == "process" and "python3" in t["text"] for t in diag["timeline"])
    assert d["diagnosis_status"] in ("identified", "unconfirmed")
    listing = client.get("/api/v1/analysis").json()
    assert listing["summary"]["total"] >= 1 and any(i["id"] == inv_id for i in listing["items"])
    assert client.patch(f"/api/analysis/{inv_id}/status", json={"status": "monitoring"}).json()["diagnosis_status"] == "monitoring"
    assert client.patch(f"/api/analysis/{inv_id}/status", json={"status": "fixed"}).status_code == 422
    client.delete(f"/api/servers/{a['id']}")


def test_unknown_cause_lists_missing_evidence(client):
    from app.core.db import SessionLocal
    from app.models import Incident
    from app.services import rca
    db = SessionLocal()
    inc = Incident(title="Something odd", severity="low")
    db.add(inc)
    db.commit()
    inv = rca.run(db, inc.id)
    d = inv.diagnosis
    db.close()
    assert d["most_likely_cause"] is None and "could not yet determine" in d["narrative"]
    assert d["actions"][0]["for"] == "Gather more evidence"
