import json
import os

from fastapi.testclient import TestClient

from app.main import app


def test_health_public():
    with TestClient(app) as c:
        assert c.get("/api/health").json()["status"] == "ok"


def test_requires_auth():
    with TestClient(app) as c:
        assert c.get("/api/servers").status_code == 401


def test_login_rejects_bad_password():
    with TestClient(app) as c:
        r = c.post("/api/auth/login", json={"username": "admin", "password": "wrong"})
        assert r.status_code == 401


def test_me(client):
    me = client.get("/api/auth/me").json()
    assert me["username"] == "admin" and me["role"] == "owner"


def test_server_crud_and_targets(client, tmpdir_path):
    r = client.post("/api/servers", json={"name": "web-01", "exporter_target": "10.0.0.5:9100"})
    assert r.status_code == 201, r.text
    sid = r.json()["id"]
    assert r.json()["effective_interval_s"] == 300  # default 5 minutes
    targets = json.load(open(os.path.join(tmpdir_path, "targets", "targets.json")))
    assert targets[0]["targets"] == ["10.0.0.5:9100"]
    # only predefined intervals
    assert client.patch(f"/api/servers/{sid}", json={"monitoring_interval_s": 123}).status_code == 422
    r = client.patch(f"/api/servers/{sid}", json={"monitoring_interval_s": 900})
    assert r.json()["effective_interval_s"] == 900
    assert client.post("/api/servers", json={"name": "web-01"}).status_code == 409
    assert client.delete(f"/api/servers/{sid}").status_code == 200
    actions = client.get("/api/audit").json()["actions"]
    assert "server_registered" in actions and "monitoring_interval_changed" in actions


def test_global_interval_validation(client):
    assert client.put("/api/settings/monitoring", json={"monitoring_interval_s": 61}).status_code == 422
    assert client.put("/api/settings/monitoring", json={"monitoring_interval_s": 600}).status_code == 200
    assert client.get("/api/settings").json()["monitoring_interval_s"] == 600
    client.put("/api/settings/monitoring", json={"monitoring_interval_s": 300})


def test_dependency_cycle_rejected(client):
    a = client.post("/api/services", json={"name": "svc-a", "kind": "backend"}).json()["id"]
    b = client.post("/api/services", json={"name": "svc-b", "kind": "database"}).json()["id"]
    assert client.post("/api/dependencies", json={"source_id": a, "target_id": b}).status_code == 201
    assert client.post("/api/dependencies", json={"source_id": b, "target_id": a}).status_code == 422


def test_ml_unavailable_no_fabrication(client):
    r = client.post("/api/ml/test", json={"endpoint": "/health"})
    assert r.status_code == 200
    assert r.json()["ok"] is False and r.json()["response"] is None
    client.put("/api/ml/config", json={"base_url": "http://127.0.0.1:9", "api_key": "k-123456789"})
    cfg = client.post("/api/ml/connect").json()
    assert cfg["status"] == "offline"
    assert "api_key_enc" not in cfg and cfg["api_key_set"] is True
    preds = client.get("/api/predictions", params={"method": "ml", "status": "all"}).json()
    assert preds["total"] == 0
    client.post("/api/ml/disconnect")


def test_demo_pipeline_end_to_end(client, tmpdir_path):
    r = client.post("/api/data/demo")
    assert r.status_code == 200, r.text
    assert r.json()["created"] is True
    dash = client.get("/api/dashboard", params={"range": "24h"}).json()
    assert dash["cards"]["total_servers"] >= 3 and dash["cards"]["demo_present"]
    anomalies = client.get("/api/anomalies", params={"range": "24h"}).json()
    assert anomalies["total"] > 0
    assert all(a["is_demo"] for a in anomalies["items"])
    incidents = client.get("/api/incidents", params={"status": "open"}).json()
    assert incidents["total"] >= 1
    # Investigation of the DB story should land on a probable cause backed by evidence
    invs = client.get("/api/investigations", params={"range": "24h", "size": 50}).json()["items"]
    assert invs
    causes = {i["root_cause"] for i in invs}
    assert "db_connection_saturation" in causes or "memory_exhaustion" in causes
    for inv in invs:
        assert inv["confidence"] in ("probable", "suspected", "unknown")  # never auto-confirmed
        detail = client.get(f"/api/investigations/{inv['id']}").json()
        if inv["root_cause"]:
            ids = {e["id"] for e in detail["evidence"]}
            top = detail["candidates"][0]
            assert set(top["evidence_ids"]) <= ids  # every cause references stored evidence
    # reports persisted to disk
    inc = client.get(f"/api/incidents/{incidents['items'][0]['id']}").json()
    assert inc["persist_status"] == "ok"
    assert os.path.exists(os.path.join(inc["report_path"], "evidence.json"))
    # trend forecast for disk growth on demo-web-01
    preds = client.get("/api/predictions", params={"range": "24h"}).json()["items"]
    assert any(p["category"] == "disk_capacity" and p["method"] == "trend" and p["probability"] is None for p in preds)
    # admin confirmation path
    probable = next((i for i in invs if i["root_cause"]), None)
    if probable:
        r = client.post(f"/api/incidents/{probable['incident_id']}/confirm")
        assert r.status_code == 200 and r.json()["status"] == "confirmed"
    # remove demo data
    assert client.delete("/api/data/demo").status_code == 200
    assert client.get("/api/dashboard").json()["cards"]["demo_present"] is False


def test_ingest_requires_token(client):
    assert client.post("/api/ingest/logs", json={"entries": []}).status_code == 401
    r = client.post("/api/ingest/logs", json={"entries": []}, headers={"X-Ingest-Token": "ingest-token"})
    assert r.status_code == 200


def test_system_health_distinguishes_monitoring(client):
    comps = {c["name"]: c for c in client.get("/api/system/health").json()["components"]}
    assert comps["Database"]["status"] == "up"
    assert "Prometheus" in comps and "ML API (laptop)" in comps


def test_owner_role_and_admin_management(client):
    from fastapi.testclient import TestClient
    from app.main import app

    assert client.get("/api/auth/me").json()["role"] == "owner"
    # owner adds an administrator and a viewer (usernames may contain @)
    r = client.post("/api/users", json={"username": "ops@example.host", "password": "Admin-Pass-123", "role": "admin",
                                          "permissions": ["users"]})
    assert r.status_code == 201, r.text
    admin_id = r.json()["id"]
    viewer_id = client.post("/api/users", json={"username": "viewer1", "password": "Viewer-Pass-123", "role": "viewer"}).json()["id"]
    owner_id = client.get("/api/auth/me").json()["id"]

    with TestClient(app) as other:
        assert other.post("/api/auth/login", json={"username": "ops@example.host", "password": "Admin-Pass-123"}).status_code == 200
        # an admin can manage viewers ...
        assert other.patch(f"/api/users/{viewer_id}", json={"full_name": "View Er"}).status_code == 200
        # ... but not administrators or the owner
        assert other.post("/api/users", json={"username": "x-admin", "password": "Admin-Pass-123", "role": "admin"}).status_code == 403
        assert other.patch(f"/api/users/{viewer_id}", json={"role": "admin"}).status_code == 403
        assert other.patch(f"/api/users/{owner_id}", json={"is_active": False}).status_code == 403
        assert other.delete(f"/api/users/{owner_id}").status_code in (400, 403)

    # owner cannot demote or delete themself; owner can remove an admin
    assert client.patch(f"/api/users/{owner_id}", json={"role": "viewer"}).status_code == 400
    assert client.delete(f"/api/users/{admin_id}").status_code == 200
    client.delete(f"/api/users/{viewer_id}")


def test_profile_update_and_activity(client):
    r = client.patch("/api/auth/profile", json={"full_name": "Ham Owner", "email": "ham@example.com", "job_title": "SRE"})
    assert r.status_code == 200 and r.json()["email"] == "ham@example.com"
    assert client.patch("/api/auth/profile", json={"email": "not-an-email"}).status_code == 422
    assert client.get("/api/auth/me").json()["job_title"] == "SRE"
    acts = client.get("/api/auth/activity").json()
    assert any(a["action"] == "profile_updated" for a in acts)


def test_global_search(client):
    client.post("/api/servers", json={"name": "search-target-01", "exporter_target": "10.9.8.7:9100"})
    r = client.get("/api/search", params={"q": "search-target"})
    assert r.status_code == 200
    assert [s["title"] for s in r.json()["servers"]] == ["search-target-01"]
    assert client.get("/api/search", params={"q": "10.9.8"}).json()["servers"][0]["url"].startswith("/servers/")
    # code lookups never error, even for ids that do not exist
    assert client.get("/api/search", params={"q": "INC-999999"}).json()["incidents"] == []
    # LIKE wildcards are treated literally
    assert client.get("/api/search", params={"q": "%"}).json()["servers"] == []
    assert client.get("/api/search", params={"q": ""}).status_code == 422


def test_owner_controls_admin_permissions(client):
    from fastapi.testclient import TestClient
    from app.main import app

    r = client.post("/api/users", json={"username": "limited-admin", "password": "Admin-Pass-123", "role": "admin",
                                        "permissions": ["incidents"]})
    assert r.status_code == 201 and r.json()["permissions"] == ["incidents"]
    aid = r.json()["id"]
    assert len(client.get("/api/auth/permissions").json()) == 7
    with TestClient(app) as other:
        other.post("/api/auth/login", json={"username": "limited-admin", "password": "Admin-Pass-123"})
        me = other.get("/api/auth/me").json()
        assert me["role"] == "admin" and me["permissions"] == ["incidents"]
        # not granted -> refused by the server, not just hidden in the UI
        assert other.post("/api/servers", json={"name": "nope-01"}).status_code == 403
        assert other.put("/api/settings/thresholds", json={}).status_code == 403
        assert other.get("/api/audit").status_code == 403
        assert other.post("/api/users", json={"username": "v2", "password": "Viewer-Pass-123", "role": "viewer"}).status_code == 403
        # an administrator can never grant permissions, not even to themselves
        assert other.patch(f"/api/users/{aid}", json={"permissions": ["servers"]}).status_code == 403
        # owner grants "servers": now allowed (checked live, no re-login needed)
        assert client.patch(f"/api/users/{aid}", json={"permissions": ["incidents", "servers"]}).status_code == 200
        r = other.post("/api/servers", json={"name": "granted-01"})
        assert r.status_code == 201, r.text
        client.delete(f"/api/servers/{r.json()['id']}")
    # demoting to viewer clears permissions
    assert client.patch(f"/api/users/{aid}", json={"role": "viewer"}).json()["permissions"] == []
    client.delete(f"/api/users/{aid}")
