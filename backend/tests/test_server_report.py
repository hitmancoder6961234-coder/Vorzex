"""Per-server report: uptime from outages, resource statistics, incidents, programs, comparison, PDF."""
from datetime import timedelta

from app.core.db import SessionLocal
from app.models import Alert, Incident, Investigation, MetricSample, ProcessSnapshot, Server, utcnow


def _seed():
    now = utcnow().replace(second=0, microsecond=0)
    start = now - timedelta(hours=4)
    with SessionLocal() as db:
        s = Server(name="report-01", hostname="r1.example", source="agent", os_name="Ubuntu 24.04", cpu_cores=2,
                   created_at=now - timedelta(days=3), status="healthy")
        db.add(s)
        db.flush()
        # previous 4 hours: quiet; this period: CPU 20% except a 30-minute stretch at 96%
        for i in range(0, 8 * 60, 5):
            ts = now - timedelta(hours=8) + timedelta(minutes=i)
            in_period = ts >= start
            cpu = 96.0 if in_period and 60 <= (ts - start).total_seconds() / 60 < 90 else (20.0 if in_period else 10.0)
            if in_period and 150 <= (ts - start).total_seconds() / 60 < 180:
                continue  # 30-minute gap without data
            db.add(MetricSample(server_id=s.id, ts=ts, cpu_pct=cpu, mem_pct=50.0, disk_pct=40.0, load1=0.5,
                                net_in_bps=2048.0, net_out_bps=1024.0))
        db.add(Alert(server_id=s.id, fingerprint="report-01:down", rule="server_down", title="report-01 stopped reporting",
                     severity="critical", first_seen=start + timedelta(minutes=150), last_seen=start + timedelta(minutes=170),
                     cleared_at=start + timedelta(minutes=170), status="resolved"))
        db.add(Alert(server_id=s.id, fingerprint="report-01:cpu", rule="cpu_critical", title="CPU critical",
                     severity="critical", first_seen=start + timedelta(minutes=65), last_seen=start + timedelta(minutes=90),
                     cleared_at=start + timedelta(minutes=90), status="resolved", occurrences=5))
        inc = Incident(title="CPU saturation on report-01", severity="critical", status="resolved", server_id=s.id,
                       opened_at=start + timedelta(minutes=66), resolved_at=start + timedelta(minutes=95))
        db.add(inc)
        db.flush()
        db.add(Investigation(incident_id=inc.id, status="completed", root_cause_label="A runaway process",
                             confidence="probable"))
        for k in range(3):
            db.add(ProcessSnapshot(server_id=s.id, ts=start + timedelta(minutes=70 + k * 5), total=100,
                                   top_cpu=[{"name": "python3", "cpu_pct": 80.0 + k}, {"name": "nginx", "cpu_pct": 5.0},
                                            {"name": "python3", "cpu_pct": 4.0}],
                                   top_mem=[{"name": "postgres", "mem_pct": 20.0}]))
        db.commit()
        return s.id, start, now


def test_server_report_numbers(client):
    sid, start, end = _seed()
    q = {"start": start.isoformat(), "end": end.isoformat()}
    r = client.get(f"/api/servers/{sid}/report", params=q)
    assert r.status_code == 200, r.text
    d = r.json()
    up = d["uptime"]
    assert len(up["outages"]) == 1 and up["down_s"] == 20 * 60
    assert abs(up["pct"] - 100 * (1 - 20 / 240)) < 0.01
    assert len(up["gaps"]) == 1 and up["gaps"][0]["seconds"] >= 30 * 60

    cpu = next(m for m in d["metrics"] if m["key"] == "cpu_pct")
    assert cpu["max"] == 96.0 and cpu["level"] == "critical"   # 30 of ~210 minutes high: above the 95th percentile
    assert cpu["warning"] == 85 and cpu["critical"] == 95
    assert d["overall"] == "critical"
    assert any("outage" in h for h in d["highlights"])

    assert d["alerts"]["by_severity"]["critical"] == 2
    assert d["incidents"][0]["cause"] == "A runaway process" and d["incidents"][0]["duration_s"] == 29 * 60

    procs = d["processes"]
    assert procs["snapshots"] == 3
    top = procs["top_cpu"][0]
    assert top["name"] == "python3" and top["avg"] == 85.0 and top["max"] == 86.0  # two PIDs of one program add up
    assert procs["top_mem"][0]["name"] == "postgres"

    cmp_cpu = next(c for c in d["previous"]["compare"] if c["key"] == "cpu_pct")
    assert cmp_cpu["previous"] == 10.0 and cmp_cpu["delta"] > 0
    assert d["series"] and "cpu_pct" in d["series"][0]


def test_server_report_pdf_and_errors(client):
    sid = client.get("/api/servers").json()
    sid = next(s["id"] for s in sid if s["name"] == "report-01")
    r = client.get(f"/api/servers/{sid}/report.pdf", params={"range": "24h", "tz": "Asia/Kolkata"})
    assert r.status_code == 200, r.text[:300]
    assert r.headers["content-type"] == "application/pdf"
    assert r.content[:5] == b"%PDF-" and len(r.content) > 5000
    assert 'filename="vorzex-report-01-' in r.headers["content-disposition"]
    # an unknown time zone falls back to UTC instead of failing
    assert client.get(f"/api/servers/{sid}/report.pdf", params={"range": "1h", "tz": "Mars/Base"}).status_code == 200
    assert client.get("/api/servers/999999/report").status_code == 404
    assert client.get(f"/api/servers/{sid}/report", params={"range": "2y"}).status_code == 422


def test_server_report_without_data(client):
    r = client.post("/api/servers", json={"name": "empty-01", "source": "agent"})
    sid = r.json()["id"]
    d = client.get(f"/api/servers/{sid}/report", params={"range": "24h"}).json()
    assert d["overall"] == "unknown" and d["metrics"] == [] and d["uptime"]["samples"] == 0
    assert client.get(f"/api/servers/{sid}/report.pdf", params={"range": "24h"}).status_code == 200
    client.delete(f"/api/servers/{sid}")


def test_alert_markers_come_with_chart_data(client):
    sid = next(s["id"] for s in client.get("/api/servers").json() if s["name"] == "report-01")
    m = client.get(f"/api/servers/{sid}/metrics", params={"range": "24h"}).json()
    rules = {e["rule"] for e in m["events"]}
    assert {"server_down", "cpu_critical"} <= rules
    assert all(e["ts"].endswith("+00:00") for e in m["events"])
    d = client.get("/api/dashboard", params={"range": "24h"}).json()
    assert any(e["title"] == "CPU critical" and e["server_name"] == "report-01" for e in d["events"])
