import { screen, within } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import Dashboard from "../pages/Dashboard";
import ServerReport from "../pages/ServerReport";
import { mockApi, renderApp } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); });

const now = new Date().toISOString();
const server = (id, name, status, extra = {}) => ({
  id, name, status, kind: "linux", source: "agent", os_name: "Ubuntu 24.04", is_demo: false, last_report_at: now,
  active_alerts: 0, latest: { cpu_pct: 20, mem_pct: 40, disk_pct: 50 }, ...extra,
});
const dashboard = (over = {}) => ({
  window: { start: now, end: now },
  cards: { total_servers: 2, healthy: 2, warning: 0, critical: 0, offline: 0, unknown: 0, attention: 0, active_alerts: 0,
    critical_alerts: 0, open_incidents: 0, risk_high: 0, risk_medium: 0, ml_status: "offline", demo_present: false },
  servers: [server(1, "web-01", "healthy"), server(2, "db-01", "healthy")],
  series: [], recent_alerts: [], recent_anomalies: [], predictions: [], investigations: [], recommendations: [],
  attention: [], attention_total: 0, ...over,
});

describe("dashboard status banner", () => {
  it("says all systems are healthy when nothing needs attention", async () => {
    mockApi({ "GET /api/dashboard": dashboard() });
    renderApp(<Dashboard />);
    expect(await screen.findByRole("heading", { name: "All systems healthy" })).toBeInTheDocument();
    expect(screen.getByText(/2 servers within thresholds/)).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "web-01" })).toHaveAttribute("href", "/servers/1");
    expect(screen.getAllByRole("link", { name: /Report/ })[0]).toHaveAttribute("href", "/servers/1/report?range=24h");
  });

  it("lists the problems, most severe first", async () => {
    mockApi({ "GET /api/dashboard": dashboard({
      cards: { ...dashboard().cards, healthy: 1, open_incidents: 1, active_alerts: 2, critical_alerts: 1 },
      servers: [server(1, "web-01", "healthy"), server(2, "db-01", "critical", { active_alerts: 2 })],
      attention: [
        { kind: "incident", id: 7, code: "INC-000007", title: "Database down", severity: "critical", server_name: "db-01", since: now, url: "/incidents/7" },
        { kind: "server", id: 1, title: "web-01 is warning", severity: "medium", server_name: "web-01", since: now, url: "/servers/1" },
      ],
      attention_total: 2,
    }) });
    renderApp(<Dashboard />);
    const hero = await screen.findByRole("region", { name: "Overall status" });
    expect(within(hero).getByRole("heading", { name: "2 problems need attention" })).toBeInTheDocument();
    const links = within(hero).getAllByRole("link").filter((a) => a.textContent.includes("since"));
    expect(links[0]).toHaveAttribute("href", "/incidents/7");
    expect(links[0]).toHaveTextContent("Database down");
    expect(within(hero).getByText("1/2")).toBeInTheDocument();
    expect(screen.getByText("2 active alerts")).toBeInTheDocument();
  });
});

describe("server report page", () => {
  const report = {
    server: { id: 3, name: "db-01", source: "prometheus", is_demo: false, status: "healthy" },
    period: { start: now, end: now, seconds: 86400, previous_start: now, previous_end: now },
    generated_at: now, overall: "warning",
    highlights: ["No outages: the server answered for the whole period.", "Response time was above the warning level most of the time."],
    uptime: { pct: 100, watched_s: 86400, down_s: 0, outages: [], gaps: [], samples: 288, interval_s: 300 },
    metrics: [{ key: "cpu_pct", label: "CPU", unit: "%", warning: 85, critical: 95, level: "healthy", peak_level: "healthy",
      avg: 30, p95: 50, min: 5, max: 70, max_at: now, last: 25, samples: 288 }],
    series: [], alerts: { total: 0, by_severity: { critical: 0, high: 0, medium: 0, low: 0, info: 0 }, items: [] },
    incidents: [], processes: { snapshots: 0, top_cpu: [], top_mem: [] },
    previous: { uptime_pct: 99.5, alerts: 2, incidents: 0, has_data: true,
      compare: [{ key: "cpu_pct", label: "CPU", unit: "%", current: 30, previous: 40, delta: -10, delta_pct: -25 }] },
  };

  it("shows the summary, the numbers and a PDF link for the same period", async () => {
    const api = mockApi({ "GET /api/servers/3/report": report });
    renderApp(<ServerReport />, { path: "/servers/3/report?range=30d", route: "/servers/:id/report" });
    expect(await screen.findByRole("heading", { name: "Overall: Needs attention" })).toBeInTheDocument();
    expect(screen.getByText(/Response time was above/)).toBeInTheDocument();
    expect(screen.getAllByText("100.00%").length).toBe(2);   // uptime card + comparison table
    expect(api.mock.calls.some(([u]) => String(u).startsWith("/api/servers/3/report?range=30d"))).toBe(true);
    const pdf = screen.getByRole("link", { name: /Download PDF/ });
    expect(pdf.getAttribute("href")).toMatch(/^\/api\/servers\/3\/report\.pdf\?range=30d&tz=/);
    expect(screen.getByText(/needs the Vorzex agent/)).toBeInTheDocument();
    expect(screen.getByText("▼ 25.0%")).toBeInTheDocument();   // CPU went down: shown as an improvement
    expect(screen.getByText("-2")).toBeInTheDocument();        // two fewer alerts
  });
});
