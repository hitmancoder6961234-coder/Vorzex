import { useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity, ArrowRight, BrainCircuit, CheckCircle2, Cpu, FlaskConical, GitBranch, HardDrive, Lightbulb, MemoryStick,
  Network, Plus, RefreshCw, ScanSearch, Server, ShieldAlert, Siren, Timer, TrendingUp, TriangleAlert,
} from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtMs, fmtPct, fmtRate, fmtTime, metricLabel, timeAgo, titleCase } from "../lib/format";
import { mergeSeries, TimeSeriesCard } from "../components/charts";
import TimeRange, { toParams } from "../components/TimeRange";
import {
  Badge, Button, Callout, Card, CardHeader, DemoBadge, EmptyState, ErrorState, LoadingBlock, Meter, PageHeader,
  SeverityBadge, StatCard, StatusBadge, StatusDot,
} from "../components/ui";

function ListCard({ title, icon, to, items, empty, render, loading }) {
  return (
    <Card className="flex flex-col">
      <CardHeader title={title} icon={icon} action={to && (
        <Link to={to} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">View all <ArrowRight className="size-3" /></Link>
      )} />
      <div className="mt-2 flex-1">
        {loading ? <LoadingBlock rows={3} /> : !items?.length ? <EmptyState title={empty} className="py-8" /> : (
          <ul className="divide-y divide-line">{items.map(render)}</ul>
        )}
      </div>
    </Card>
  );
}

export default function Dashboard() {
  const [range, setRange] = useState({ range: "24h" });
  const nav = useNavigate();
  const { can } = useAuth();
  const isAdmin = can("servers"); // owner, or an administrator the owner granted "servers"
  const q = useApi(["dashboard", range], `/api/dashboard${qs(toParams(range))}`, { refetchInterval: 60000 });
  const health = useApi("system-health", "/api/system/health", { refetchInterval: 60000 });
  const loadDemo = useAction(() => api.post("/api/data/demo"), { success: "Demo data loaded (labelled DEMO DATA)", invalidate: ["dashboard"] });
  const d = q.data;
  const c = d?.cards;

  const charts = useMemo(() => {
    if (!d) return {};
    const series = d.series.map((s) => ({ key: `s${s.server_id}`, label: s.server_name, points: s.points }));
    const lines = series.map(({ key, label }) => ({ key, label }));
    const netRows = mergeSeries(series, "net_in_bps").map((r) => {
      const out = mergeSeries(series, "net_out_bps").find((x) => x.t === r.t) || {};
      const sum = (o) => Object.entries(o).filter(([k]) => k !== "t").reduce((a, [, v]) => a + (v || 0), 0);
      return { t: r.t, inbound: sum(r), outbound: sum(out) };
    });
    return {
      lines, cpu: mergeSeries(series, "cpu_pct"), mem: mergeSeries(series, "mem_pct"), disk: mergeSeries(series, "disk_pct"),
      resp: mergeSeries(series, "resp_ms"), err: mergeSeries(series, "err_rate"), net: netRows,
    };
  }, [d]);
  const demo = c?.demo_present;

  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;

  return (
    <>
      <PageHeader title="Dashboard" description="Infrastructure health, intelligence findings and operations at a glance."
        actions={<>
          <TimeRange value={range} onChange={setRange} />
          <Button size="icon" icon={RefreshCw} aria-label="Refresh" onClick={() => q.refetch()} loading={q.isFetching && !q.isLoading} />
        </>} />

      {d && c.total_servers === 0 && (
        <Callout tone="info" title="No servers are being monitored yet" className="mb-5"
          action={isAdmin && <div className="flex flex-col gap-2 sm:flex-row">
            <Button size="sm" variant="primary" icon={Plus} onClick={() => nav("/servers?new=1")}>Register server</Button>
            <Button size="sm" icon={FlaskConical} loading={loadDemo.isPending} onClick={() => loadDemo.mutate()}>Load demo data</Button>
          </div>}>
          Register a Linux server or Docker host running Node Exporter, or load clearly labelled demo data to explore the platform.
        </Callout>
      )}
      {demo && (
        <Callout tone="demo" title="Demonstration data is present" className="mb-5"
          action={<Link to="/data" className="text-xs font-medium text-demo hover:underline">Manage</Link>}>
          Items tagged <DemoBadge /> are generated for demonstration and are not real infrastructure.
        </Callout>
      )}

      <div className="grid grid-cols-2 gap-3 sm:gap-4 md:grid-cols-4 xl:grid-cols-7">
        <StatCard label="Total servers" value={c?.total_servers ?? "–"} icon={Server} loading={q.isLoading} onClick={() => nav("/infrastructure")}
          sub={c && `${c.offline} offline · ${c.unknown} unknown`} />
        <StatCard label="Healthy" value={c?.healthy ?? "–"} icon={CheckCircle2} tone="good" loading={q.isLoading} sub="within thresholds" />
        <StatCard label="Need attention" value={c?.attention ?? "–"} icon={TriangleAlert} tone={c?.attention ? "warn" : undefined}
          loading={q.isLoading} sub={c && `${c.warning} warning · ${c.critical} critical`} onClick={() => nav("/infrastructure")} />
        <StatCard label="Critical alerts" value={c?.critical_alerts ?? "–"} icon={ShieldAlert} tone={c?.critical_alerts ? "crit" : undefined}
          loading={q.isLoading} sub={c && `${c.active_alerts} active alerts`} onClick={() => nav("/incidents?tab=alerts")} />
        <StatCard label="Active incidents" value={c?.open_incidents ?? "–"} icon={Siren} tone={c?.open_incidents ? "crit" : undefined}
          loading={q.isLoading} sub="not yet resolved" onClick={() => nav("/incidents")} />
        <StatCard label="Predicted risks" value={c ? c.risk_high + c.risk_medium : "–"} icon={TrendingUp} tone={c?.risk_high ? "warn" : undefined}
          loading={q.isLoading} sub={c && `${c.risk_high} high · ${c.risk_medium} medium`} onClick={() => nav("/predictions")} />
        <StatCard label="ML API" icon={BrainCircuit} loading={q.isLoading} onClick={() => nav("/ml/api")}
          value={<span className="text-base"><StatusBadge status={c?.ml_status} label={c?.ml_status === "offline" ? "Unavailable" : undefined} /></span>}
          sub={c?.ml_status === "online" ? `${c.ml_latency_ms ?? "–"} ms` : c?.ml_last_ok ? `last OK ${timeAgo(c.ml_last_ok)}` : "monitoring continues"} />
      </div>

      <div className="mt-4 grid gap-4 sm:mt-5 lg:grid-cols-2">
        <TimeSeriesCard title="CPU utilisation" icon={Cpu} rows={charts.cpu || []} series={charts.lines || []} format={(v) => fmtPct(v, 0)}
          yMax={100} loading={q.isLoading} demo={demo} thresholds={[{ value: 85, label: "warning" }]} />
        <TimeSeriesCard title="Memory utilisation" icon={MemoryStick} rows={charts.mem || []} series={charts.lines || []} format={(v) => fmtPct(v, 0)}
          yMax={100} loading={q.isLoading} demo={demo} thresholds={[{ value: 85, label: "warning" }]} />
        <Card className="flex flex-col">
          <CardHeader title="Disk utilisation" icon={HardDrive} subtitle="Current usage per server and trend" />
          <div className="space-y-3 px-4 pt-3 sm:px-5">
            {q.isLoading ? <LoadingBlock rows={2} /> : d?.servers.map((s) => (
              <Meter key={s.id} label={<span className="flex items-center gap-1.5">{s.name} {s.is_demo && <DemoBadge />}</span>}
                value={s.latest?.disk_pct} sub={fmtPct(s.latest?.disk_pct)} />
            ))}
          </div>
          <TimeSeriesCard title="Trend" rows={charts.disk || []} series={charts.lines || []} format={(v) => fmtPct(v, 0)} height={150}
            className="mt-3 border-0 shadow-none" loading={q.isLoading} subtitle="" />
        </Card>
        <TimeSeriesCard title="Network traffic" icon={Network} subtitle="Inbound vs outbound, all servers" rows={charts.net || []}
          series={[{ key: "inbound", label: "Inbound" }, { key: "outbound", label: "Outbound" }]} format={fmtRate} area loading={q.isLoading} demo={demo} />
        <TimeSeriesCard title="Application response time" icon={Timer} rows={charts.resp || []} series={charts.lines || []} format={fmtMs}
          loading={q.isLoading} demo={demo} emptyText="No application health probes configured" />
        <TimeSeriesCard title="Error rate" icon={Activity} rows={charts.err || []} series={charts.lines || []} format={(v) => fmtPct(v, 1)}
          loading={q.isLoading} demo={demo} emptyText="No application health probes configured" />
      </div>

      <div className="mt-4 grid gap-4 sm:mt-5 lg:grid-cols-2 2xl:grid-cols-3">
        <ListCard title="Recent alerts" icon={Siren} to="/incidents?tab=alerts" loading={q.isLoading} items={d?.recent_alerts}
          empty="No alerts in this period" render={(a) => (
            <li key={a.id} className="flex items-start gap-3 px-4 py-2.5 sm:px-5">
              <SeverityBadge severity={a.severity} />
              <div className="min-w-0 flex-1">
                <p className="truncate text-sm text-fg">{a.title}</p>
                <p className="text-xs text-muted">{a.server_name} · {timeAgo(a.last_seen)}{a.occurrences > 1 && ` · ×${a.occurrences}`}</p>
              </div>
              {a.is_demo && <DemoBadge />}
            </li>
          )} />
        <ListCard title="Latest anomaly detections" icon={ScanSearch} to="/anomalies" loading={q.isLoading} items={d?.recent_anomalies}
          empty="No anomalies detected" render={(a) => (
            <li key={a.id} className="px-4 py-2.5 sm:px-5">
              <div className="flex items-center gap-2">
                <StatusBadge status={a.severity} />
                <span className="truncate text-sm font-medium text-fg">{metricLabel(a.metric)}</span>
                <span className="ml-auto shrink-0 text-xs text-muted">{timeAgo(a.detected_at)}</span>
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-muted">{a.server_name} — {a.evidence?.explanation || a.method}</p>
            </li>
          )} />
        <ListCard title="Failure prediction summary" icon={TrendingUp} to="/predictions" loading={q.isLoading} items={d?.predictions}
          empty="No active risk predictions" render={(p) => (
            <li key={p.id} className="px-4 py-2.5 sm:px-5">
              <div className="flex items-center gap-2">
                <StatusBadge status={p.risk_level} label={`${titleCase(p.risk_level)} risk`} />
                <span className="truncate text-sm font-medium text-fg">{titleCase(p.category)}</span>
                <Badge className="ml-auto">{p.method === "ml" ? "ML model" : "Trend"}</Badge>
              </div>
              <p className="mt-1 line-clamp-2 text-xs text-muted">{p.server_name} — {p.supporting?.explanation}</p>
            </li>
          )} />
        <ListCard title="Recent investigations" icon={GitBranch} to="/rca" loading={q.isLoading} items={d?.investigations}
          empty="No investigations yet" render={(i) => (
            <li key={i.id}>
              <Link to={`/rca/${i.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-2 sm:px-5">
                <StatusBadge status={i.confidence} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm text-fg">{i.root_cause_label || "Unknown"}</p>
                  <p className="text-xs text-muted">{i.code} · {i.incident_code} · {fmtTime(i.started_at)}</p>
                </div>
              </Link>
            </li>
          )} />
        <ListCard title="Pending recommendations" icon={Lightbulb} to="/recommendations" loading={q.isLoading} items={d?.recommendations}
          empty="Nothing awaiting review" render={(r) => (
            <li key={r.id} className="px-4 py-2.5 sm:px-5">
              <p className="text-sm font-medium text-fg">{r.issue}</p>
              <p className="mt-0.5 line-clamp-2 text-xs text-muted">{r.action}</p>
            </li>
          )} />
        <Card className="flex flex-col">
          <CardHeader title="Server health & platform" icon={Server} action={<Link to="/settings?tab=health" className="text-xs font-medium text-accent hover:underline">Details</Link>} />
          <ul className="mt-2 divide-y divide-line">
            {d?.servers.slice(0, 6).map((s) => (
              <li key={s.id}>
                <Link to={`/servers/${s.id}`} className="flex items-center gap-3 px-4 py-2.5 hover:bg-surface-2 sm:px-5">
                  <StatusDot status={s.status} pulse />
                  <span className="min-w-0 flex-1 truncate text-sm text-fg">{s.name}</span>
                  {s.is_demo && <DemoBadge />}
                  <StatusBadge status={s.status} />
                </Link>
              </li>
            ))}
            {health.data?.components.filter((x) => ["ML API (laptop)", "Monitoring collector", "Prometheus"].includes(x.name)).map((x) => (
              <li key={x.name} className="flex items-center gap-3 bg-surface-2/50 px-4 py-2.5 sm:px-5">
                <StatusDot status={x.status === "not_used" ? "unknown" : x.status} />
                <span className="min-w-0 flex-1 truncate text-sm text-muted">{x.name}</span>
                <StatusBadge status={x.status} label={x.name.startsWith("ML") && x.status === "down" ? "Unavailable" : undefined} />
              </li>
            ))}
          </ul>
        </Card>
      </div>
    </>
  );
}
