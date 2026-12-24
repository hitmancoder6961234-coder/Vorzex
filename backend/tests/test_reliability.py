"""Password reset by e-mail, backups, automatic dependency discovery."""
import json
import os
from datetime import timedelta

from fastapi.testclient import TestClient

from app.main import app
from app.models import utcnow
from app.services import discovery, notifier


# ---------------------------------------------------------------- password reset
def test_reset_unavailable_without_email(client):
    assert client.get("/api/auth/reset-available").json() == {"email": False}
    r = client.post("/api/auth/forgot-password", json={"login": "admin"})
    assert r.status_code == 503


def test_password_reset_flow(client, monkeypatch):
    sent = []
    monkeypatch.setattr(notifier, "email_configured", lambda: True)
    monkeypatch.setattr(notifier, "send_email", lambda subject, body, to=None, **kw: sent.append((to, kw)) or True)
    r = client.post("/api/users", json={"username": "forgetful", "password": "Old-Pass-12345", "role": "viewer"})
    assert r.status_code == 201, r.text
    uid = r.json()["id"]
    with TestClient(app) as anon:
        # no e-mail address on the account: same answer, nothing sent (does not reveal which accounts exist)
        r = anon.post("/api/auth/forgot-password", json={"login": "forgetful"})
        assert r.status_code == 200 and not sent
        assert anon.post("/api/auth/forgot-password", json={"login": "nobody-here"}).json()["ok"] is True
        with TestClient(app) as me:
            me.post("/api/auth/login", json={"username": "forgetful", "password": "Old-Pass-12345"})
            assert me.patch("/api/auth/profile", json={"email": "Forget@Example.com"}).status_code == 200
        r = anon.post("/api/auth/forgot-password", json={"login": "forget@example.com"})  # by e-mail, any case
        assert r.status_code == 200 and len(sent) == 1
        to, kw = sent[0]
        assert to == "Forget@Example.com" and kw["link"].startswith("/reset-password?token=")
        token = kw["link"].split("token=")[1]
        assert anon.get("/api/auth/reset-password/check", params={"token": token}).json() == \
            {"valid": True, "username": "forgetful"}
        assert anon.post("/api/auth/reset-password", json={"token": token, "new_password": "short"}).status_code == 422
        r = anon.post("/api/auth/reset-password", json={"token": token, "new_password": "Brand-New-Pass-1"})
        assert r.status_code == 200, r.text
        # one use only
        assert anon.post("/api/auth/reset-password",
                         json={"token": token, "new_password": "Another-Pass-12"}).status_code == 400
        assert anon.post("/api/auth/login", json={"username": "forgetful", "password": "Old-Pass-12345"}).status_code == 401
        assert anon.post("/api/auth/login", json={"username": "forgetful", "password": "Brand-New-Pass-1"}).status_code == 200
    actions = client.get("/api/audit").json()["actions"]
    assert "password_reset_completed" in actions
    client.delete(f"/api/users/{uid}")


def test_owner_reset_goes_to_alert_inbox(client, monkeypatch):
    from app.routers.auth import _reset_recipient
    from app.models import User
    monkeypatch.setattr(notifier, "get_settings", notifier.get_settings)
    owner = User(username="o", role="owner", email="", password_hash="x")
    viewer = User(username="v", role="viewer", email="", password_hash="x")
    from app.core.config import get_settings
    s = get_settings()
    monkeypatch.setattr(s, "smtp_to", "alerts@example.com")
    assert _reset_recipient(owner) == "alerts@example.com"
    assert _reset_recipient(viewer) == ""


def test_email_needs_password_when_user_set(monkeypatch):
    from app.core.config import get_settings
    s = get_settings()
    for k, v in {"smtp_host": "smtp.gmail.com", "smtp_from": "a@b.c", "smtp_to": "a@b.c", "smtp_user": "a@b.c",
                 "smtp_password": ""}.items():
        monkeypatch.setattr(s, k, v)
    assert notifier.email_configured() is False
    monkeypatch.setattr(s, "smtp_password", "app-password")
    assert notifier.email_configured() is True
    html = notifier.render_html("Disk <full>", "line one\nline two", "critical", "/incidents/1")
    assert "Disk &lt;full&gt;" in html and "https://vorzex.test/incidents/1" in html


# ---------------------------------------------------------------- backups
def test_backup_run_list_and_download(client, tmpdir_path):
    r = client.post("/api/backups/run")
    assert r.status_code == 202, r.text
    stem = r.json()["stem"]
    info = client.get("/api/backups").json()
    assert stem in info["pending"]
    assert any(f["name"] == f"{stem}.pdf" for f in info["files"])
    assert info["agent"]["online"] is False  # no backup container in tests
    pdf = client.get(f"/api/backups/files/{stem}.pdf")
    assert pdf.status_code == 200 and pdf.content.startswith(b"%PDF") and len(pdf.content) > 5000
    assert client.get("/api/backups/files/..%2F..%2Fetc%2Fpasswd").status_code == 404
    assert client.get("/api/backups/files/evil.pdf").status_code == 404
    req = json.load(open(os.path.join(tmpdir_path, "backups", "queue", f"{stem}.request")))
    assert req["trigger"] == "manual" and req["actor"] == "admin"


def test_backup_failure_is_notified_once(client, tmpdir_path):
    status = {"history": [{"stem": "vorzex-2026-01-01_000000", "ok": False, "error": "pg_dump: connection refused"}]}
    with open(os.path.join(tmpdir_path, "backups", "status.json"), "w") as f:
        json.dump(status, f)
    from app.core.db import SessionLocal
    from app.services import backup
    db = SessionLocal()
    try:
        backup.check_results(db)
        backup.check_results(db)
    finally:
        db.close()
    items = client.get("/api/notifications", params={"size": 100}).json()["items"]
    assert sum(1 for n in items if "vorzex-2026-01-01_000000" in n["title"]) == 1


def test_viewer_cannot_touch_backups(client):
    client.post("/api/users", json={"username": "bk-viewer", "password": "Viewer-Pass-123", "role": "viewer"})
    with TestClient(app) as v:
        v.post("/api/auth/login", json={"username": "bk-viewer", "password": "Viewer-Pass-123"})
        assert v.get("/api/backups").status_code == 403
        assert v.post("/api/backups/run").status_code == 403


# ---------------------------------------------------------------- dependency discovery
class _Svc:
    def __init__(self, id, name):
        self.id, self.name = id, name


def test_health_payload_mentions():
    me, pg, redis, web = _Svc(1, "Orders API"), _Svc(2, "PostgreSQL"), _Svc(3, "Redis Cache"), _Svc(4, "Web")
    body = json.dumps({"status": "ok", "checks": {"postgres": {"status": "up"}, "redis": "up"}})
    hits = {o.name for o, _ in discovery.from_health_payload(body, me, [me, pg, redis, web])}
    assert hits == {"PostgreSQL", "Redis Cache"}
    assert discovery.from_health_payload("not json", me, [pg]) == []


def test_failure_correlation_direction():
    t0 = utcnow() - timedelta(days=1)
    onsets = {1: [t0, t0 + timedelta(hours=5), t0 + timedelta(hours=9)],                          # database
              2: [t0 + timedelta(seconds=60), t0 + timedelta(hours=5, seconds=90)],             # api, after db
              3: [t0 + timedelta(hours=2)]}                                                       # unrelated
    found = discovery.correlate(onsets)
    assert [(b, a, s) for b, a, s, _ in found] == [(2, 1, 2)]


def test_discovery_suggest_accept_dismiss(client):
    sid = client.post("/api/servers", json={"name": "disc-01"}).json()["id"]
    app_id = client.post("/api/services", json={"name": "Shop App", "kind": "application", "server_id": sid}).json()["id"]
    db_id = client.post("/api/services", json={"name": "Shop DB", "kind": "database", "server_id": sid}).json()["id"]
    st_id = client.post("/api/services", json={"name": "Shop Files", "kind": "storage", "server_id": sid}).json()["id"]
    r = client.post("/api/dependencies/discover")
    assert r.status_code == 200 and r.json()["new"] >= 2
    mine = [s for s in client.get("/api/dependencies/suggestions").json() if s["source_id"] == app_id]
    assert {s["target_id"] for s in mine} == {db_id, st_id}
    assert all(s["method"] == "same_server" for s in mine)
    to_db = next(s for s in mine if s["target_id"] == db_id)
    to_st = next(s for s in mine if s["target_id"] == st_id)
    assert client.post(f"/api/dependencies/suggestions/{to_db['id']}/accept").status_code == 200
    assert client.post(f"/api/dependencies/suggestions/{to_db['id']}/accept").status_code == 409
    assert client.post(f"/api/dependencies/suggestions/{to_st['id']}/dismiss").status_code == 200
    edges = client.get("/api/dependencies").json()["edges"]
    assert any(e["source_id"] == app_id and e["target_id"] == db_id for e in edges)
    # running again does not bring back accepted or dismissed suggestions
    client.post("/api/dependencies/discover")
    again = [s for s in client.get("/api/dependencies/suggestions").json() if s["source_id"] == app_id]
    assert again == []
    client.delete(f"/api/servers/{sid}")
