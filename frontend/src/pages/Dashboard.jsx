import { useEffect, useMemo, useState } from "react";
import { Link, useNavigate } from "react-router-dom";
import {
  Activity, ArrowRight, CheckCircle2, Cpu, FlaskConical, GitBranch, HardDrive, Lightbulb, MemoryStick,
  FileText, Network, Plus, RefreshCw, ScanSearch, Server, ShieldAlert, Siren, Timer, TrendingUp, TriangleAlert,
} from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtMs, fmtPct, fmtRate, fmtTime, metricLabel, timeAgo, titleCase } from "../lib/format";
import { ChartGroup, mergeSeries, Sparkline, TimeSeriesCard } from "../components/charts";
import TimeRange, { alertEvents, toParams, useTimeRange, useZoom } from "../components/TimeRange";
import {
  Badge, Button, Callout, Card, CardHeader, cx, DemoBadge, EmptyState, ErrorState, LoadingBlock, Meter, PageHeader,
  SeverityBadge, StatusBadge, StatusDot,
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

const RANK = { critical: 0, high: 1, medium: 2, warning: 2, low: 3, info: 4 };
const KIND_LABEL = { incident: "Incident", alert: "Alert", server: "Server" };

function Live({ updatedAt }) {
  const [, tick] = useState(0);
  useEffect(() => { const t = setInterval(() => tick((x) => x + 1), 15000); return () => clearInterval(t); }, []);
  if (!updatedAt) return null;
  return (
    <span className="inline-flex items-center gap-1.5 text-xs text-muted" title={new Date(updatedAt).toLocaleString()}>
      <span className="relative flex size-1.5"><span className="absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60" /><span className="relative inline-flex size-1.5 rounded-full bg-good" /></span>
      Updated {timeAgo(new Date(updatedAt).toISOString())}
    </span>
  );
}

/** One line answer to "is everything OK?", with the problems listed when it is not. */
function StatusHero({ d, loading, updatedAt }) {
  if (loading || !d) return <Card className="p-5"><LoadingBlock rows={3} /></Card>;
  const c = d.cards;
  const items = d.attention || [];
  const total = d.attention_total ?? items.length;
  const worst = items.reduce((w, x) => Math.min(w, RANK[x.severity] ?? 5), 5);
  const tone = !c.total_servers ? "neutral" : total === 0 ? "good" : worst <= 1 ? "crit" : "warn";
  const cls = {
    good: "border-good/35 from-good-soft", warn: "border-warn/40 from-warn-soft", crit: "border-crit/40 from-crit-soft", neutral: "border-line from-surface-2",
  }[tone];
  const Icon = { good: CheckCircle2, warn: TriangleAlert, crit: ShieldAlert, neutral: Server }[tone];
  const iconCls = { good: "bg-good text-white", warn: "bg-warn text-black", crit: "bg-crit text-white", neutral: "bg-surface-3 text-muted" }[tone];
  const headline = !c.total_servers ? "No servers yet"
    : total === 0 ? "All systems healthy"
      : `${total} ${total === 1 ? "problem needs" : "problems need"} attention`;
  const sub = !c.total_servers ? "Add a server to start monitoring."
    : total === 0 ? `${c.total_servers} server${c.total_servers > 1 ? "s" : ""} within thresholds · no open incidents`
      : `${c.healthy} of ${c.total_servers} servers healthy · ${c.open_incidents} open incident${c.open_incidents === 1 ? "" : "s"} · ${c.active_alerts} active alert${c.active_alerts === 1 ? "" : "s"}`;
  const figures = [
    { label: "Healthy", value: `${c.healthy}/${c.total_servers}`, to: "/servers", bad: c.healthy < c.total_servers },
    { label: "Incidents", value: c.open_incidents, to: "/incidents", bad: c.open_incidents > 0 },
    { label: "Alerts", value: c.active_alerts, to: "/incidents?tab=alerts", bad: c.critical_alerts > 0 },
    { label: "Risks", value: c.risk_high + c.risk_medium, to: "/predictions", bad: c.risk_high > 0 },
  ];
  return (
    <section aria-label="Overall status" className={cx("card overflow-hidden border bg-gradient-to-br to-surface to-60%", cls)}>
      <div className="flex flex-col gap-5 p-4 sm:p-5 lg:flex-row lg:items-center">
        <div className="flex min-w-0 flex-1 items-start gap-3.5">
          <span className={cx("flex size-11 shrink-0 items-center justify-center rounded-xl", iconCls)}><Icon className="size-6" aria-hidden /></span>
          <div className="min-w-0">
            <h2 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">{headline}</h2>
            <p className="mt-0.5 text-sm text-muted">{sub}</p>
            <div className="mt-1.5"><Live updatedAt={updatedAt} /></div>
          </div>
        </div>
        <dl className="grid grid-cols-2 gap-2 sm:grid-cols-4 lg:w-[26rem] lg:shrink-0">
          {figures.map((f) => (
            <Link key={f.label} to={f.to} className="rounded-lg border border-line bg-surface/70 px-3 py-2 transition hover:border-line-strong">
              <dt className="truncate text-2xs font-medium uppercase tracking-wide text-faint">{f.label}</dt>
              <dd className={cx("mt-0.5 text-lg font-semibold tabular", f.bad ? "text-crit-fg" : "text-fg")}>{f.value}</dd>
            </Link>
          ))}
        </dl>
      </div>
      {items.length > 0 && (
        <ul className="divide-y divide-line border-t border-line bg-surface/60">
          {items.slice(0, 5).map((x) => (
            <li key={`${x.kind}-${x.id}`}>
              <Link to={x.url} className="flex items-center gap-3 px-4 py-2.5 transition hover:bg-surface-2 sm:px-5">
                <SeverityBadge severity={x.severity} />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-sm font-medium text-fg">{x.title}</p>
                  <p className="truncate text-xs text-muted">
                    {KIND_LABEL[x.kind]}{x.code ? ` ${x.code}` : ""}{x.server_name ? ` · ${x.server_name}` : ""} · since {timeAgo(x.since)}{x.detail ? ` · ${x.detail}` : ""}
                  </p>
                </div>
                {x.is_demo && <DemoBadge />}
                <ArrowRight className="size-4 shrink-0 text-faint" aria-hidden />
              </Link>
            </li>
          ))}
          {total > 5 && (
            <li><Link to="/incidents" className="block px-4 py-2 text-center text-xs font-medium text-accent hover:underline sm:px-5">View all {total}</Link></li>
          )}
        </ul>
      )}
    </section>
  );
}

function MiniMeter({ label, value }) {
  const color = value == null ? "bg-faint" : value >= 95 ? "bg-crit" : value >= 85 ? "bg-warn" : "bg-accent";
  return (
    <div className="min-w-0">
      <div className="flex items-baseline justify-between gap-1 text-2xs"><span className="text-muted">{label}</span><span className="tabular font-medium text-fg">{fmtPct(value, 0)}</span></div>
      <div className="mt-1 h-1.5 overflow-hidden rounded-full bg-surface-3"><div className={cx("h-full rounded-full", color)} style={{ width: `${Math.max(0, Math.min(100, value ?? 0))}%` }} /></div>
    </div>
  );
}

function ServerTile({ s, cpu, range }) {
  const l = s.latest || {};
  const search = range.range ? `?range=${range.range}` : `?from=${encodeURIComponent(range.start)}&to=${encodeURIComponent(range.end)}`;
  const seen = s.last_report_at || s.last_collected || s.last_seen;
  return (
    <div className={cx("card group relative flex flex-col p-4 transition hover:border-line-strong hover:shadow-md",
      (s.status === "critical" || s.status === "offline") && "border-crit/40", s.status === "warning" && "border-warn/40")}>
      <div className="flex items-start gap-2.5">
        <span className="mt-1.5"><StatusDot status={s.status} pulse /></span>
        <div className="min-w-0 flex-1">
          <Link to={`/servers/${s.id}`} className="block truncate font-semibold text-fg after:absolute after:inset-0 hover:text-accent">{s.name}</Link>
          <p className="truncate text-xs text-muted">{[s.os_name || titleCase(s.kind), s.source === "agent" ? "agent" : "prometheus"].filter(Boolean).join(" · ")}</p>
        </div>
        {s.is_demo ? <DemoBadge /> : <StatusBadge status={s.status} />}
      </div>
      <div className="mt-3 grid grid-cols-3 gap-3">
        <MiniMeter label="CPU" value={l.cpu_pct} />
        <MiniMeter label="Memory" value={l.mem_pct} />
        <MiniMeter label="Disk" value={l.disk_pct} />
      </div>
      <div className="mt-3 flex items-end justify-between gap-2">
        <div className="text-2xs text-faint">
          <p>CPU trend</p>
          <Sparkline values={cpu} width={110} height={26} color={s.status === "critical" ? "var(--crit)" : "var(--series-1)"} />
        </div>
        <div className="text-right text-2xs text-muted">
          {s.active_alerts > 0 && <p className="font-medium text-crit-fg">{s.active_alerts} active alert{s.active_alerts > 1 ? "s" : ""}</p>}
          <p>{seen ? `seen ${timeAgo(seen)}` : "no data yet"}</p>
        </div>
      </div>
      <div className="relative z-10 mt-3 flex gap-2 border-t border-line pt-3">
        <Link to={`/servers/${s.id}`} className="inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg">Details</Link>
        <span className="text-faint">·</span>
        <Link to={`/servers/${s.id}/report${search}`} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline"><FileText className="size-3" />Report</Link>
      </div>
    </div>
  );
}

export default function Dashboard() {
  const [range, setRange] = useTimeRange("24h");
  const zoom = useZoom(setRange);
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
  const events = useMemo(() => alertEvents(d?.events, true), [d]);
  const cpuSeries = useMemo(() => Object.fromEntries((d?.series || []).map((x) => [x.server_id, x.points.map((p) => p.cpu_pct)])), [d]);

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

      <StatusHero d={d} loading={q.isLoading} updatedAt={q.dataUpdatedAt} />

      <section className="mt-5" aria-labelledby="servers-h">
        <div className="mb-3 flex items-center justify-between gap-3">
          <h2 id="servers-h" className="text-sm font-semibold text-fg">Servers <span className="font-normal text-muted">· {c?.total_servers ?? "–"}</span></h2>
          <Link to="/servers" className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline">Manage servers <ArrowRight className="size-3" /></Link>
        </div>
        {q.isLoading ? <Card><LoadingBlock rows={3} /></Card> : (
          <div className="grid gap-3 sm:grid-cols-2 sm:gap-4 xl:grid-cols-3 2xl:grid-cols-4">
            {d?.servers.map((s) => <ServerTile key={s.id} s={s} cpu={cpuSeries[s.id]} range={range} />)}
          </div>
        )}
      </section>

      <div className="mb-3 mt-7 flex flex-wrap items-baseline justify-between gap-2">
        <h2 className="text-sm font-semibold text-fg">Trends</h2>
        <p className="hidden text-xs text-faint sm:block">Drag across a chart to zoom · ▼ marks show when alerts started</p>
      </div>
      <ChartGroup onZoom={zoom} events={events} syncId="dashboard">
      <div className="grid gap-4 lg:grid-cols-2">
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

      </ChartGroup>

      <h2 className="mb-3 mt-7 text-sm font-semibold text-fg">Intelligence &amp; operations</h2>
      <div className="grid gap-4 lg:grid-cols-2 2xl:grid-cols-3">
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
