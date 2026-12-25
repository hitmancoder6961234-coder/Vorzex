import { useMemo } from "react";
import { Link, useParams } from "react-router-dom";
import {
  Activity, AlertOctagon, ArrowLeft, CheckCircle2, Cpu, Database, FileDown, Gauge, HardDrive, HelpCircle, MemoryStick,
  Network, Siren, Timer, TriangleAlert,
} from "lucide-react";
import { qs } from "../lib/api";
import { useApi } from "../lib/hooks";
import { fmtDuration, fmtMs, fmtNum, fmtPct, fmtRate, fmtTime } from "../lib/format";
import { label as rangeLabel } from "../lib/timerange";
import { ChartGroup, TimeSeriesCard } from "../components/charts";
import TimeRange, { alertEvents, toParams, useTimeRange, useZoom } from "../components/TimeRange";
import {
  Badge, Button, Card, CardHeader, cx, DemoBadge, EmptyState, ErrorState, LoadingBlock, PageHeader, SeverityBadge,
  StatCard, StatusBadge,
} from "../components/ui";

const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const OVERALL = {
  healthy: { title: "Healthy", icon: CheckCircle2, cls: "border-good/40 bg-good-soft text-good-fg" },
  warning: { title: "Needs attention", icon: TriangleAlert, cls: "border-warn/40 bg-warn-soft text-warn-fg" },
  critical: { title: "Problems found", icon: AlertOctagon, cls: "border-crit/40 bg-crit-soft text-crit-fg" },
  unknown: { title: "No data", icon: HelpCircle, cls: "border-line bg-surface-2 text-muted" },
};
const LEVEL_TONE = { healthy: "good", warning: "warn", critical: "crit", unknown: undefined };

export function fmtValue(v, unit) {
  if (v == null) return "—";
  if (unit === "%") return fmtPct(v, 1);
  if (unit === "B/s") return fmtRate(v);
  if (unit === "ms") return fmtMs(v);
  return `${fmtNum(v, 2)}${unit ? ` ${unit}` : ""}`;
}
const dur = (s) => (s < 60 ? `${s} s` : fmtDuration(s));

function Table({ head, children, empty, rows }) {
  if (!rows) return <EmptyState title={empty} className="py-8" />;
  return (
    <div className="scroll-thin overflow-x-auto">
      <table className="w-full min-w-[640px] text-sm">
        <thead>
          <tr className="border-b border-line text-left text-xs font-medium text-muted">
            {head.map((h, i) => <th key={h} className={cx("whitespace-nowrap px-4 py-2.5 font-medium sm:px-5", i > 0 && "px-3 sm:px-3")}>{h}</th>)}
          </tr>
        </thead>
        <tbody className="divide-y divide-line">{children}</tbody>
      </table>
    </div>
  );
}
const Td = ({ children, first, className }) => <td className={cx("px-3 py-2.5 align-middle", first && "px-4 sm:px-5", className)}>{children}</td>;

function Change({ value, unit = "%", lowerIsBetter = true }) {
  if (value == null || Math.abs(value) < 0.05) return <span className="text-muted">no change</span>;
  const worse = value > 0 === lowerIsBetter;
  return (
    <span className={cx("font-medium tabular", worse ? "text-crit-fg" : "text-good-fg")}>
      {value > 0 ? "▲" : "▼"} {Math.abs(value).toFixed(1)}{unit}
    </span>
  );
}

export default function ServerReport() {
  const { id } = useParams();
  const [range, setRange] = useTimeRange("7d");
  const zoom = useZoom(setRange);
  const params = toParams(range);
  const q = useApi(["server-report", id, range], `/api/servers/${id}/report${qs(params)}`);
  const d = q.data;
  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || "UTC";
  const pdfHref = `/api/servers/${id}/report.pdf${qs({ ...params, tz })}`;
  const rows = useMemo(() => (d?.series || []).map((p) => ({ ...p, t: new Date(p.ts).getTime() })), [d]);
  const events = useMemo(() => alertEvents(d?.alerts.items), [d]);
  const m = useMemo(() => Object.fromEntries((d?.metrics || []).map((x) => [x.key, x])), [d]);

  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const s = d?.server;
  const up = d?.uptime;
  const ov = OVERALL[d?.overall || "unknown"];
  const prev = d?.previous;

  return (
    <>
      <Link to={`/servers/${id}`} className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"><ArrowLeft className="size-3.5" />{s?.name || "Server"}</Link>
      <PageHeader title={<span className="flex flex-wrap items-center gap-2">Server report{s && <span className="text-muted">· {s.name}</span>}{s?.is_demo && <DemoBadge />}</span>}
        description={d ? `${rangeLabel(range)} · ${fmtTime(d.period.start)} → ${fmtTime(d.period.end)}` : "Uptime, resource use, outages, incidents and alerts for one server."}
        actions={<>
          <TimeRange value={range} onChange={setRange} />
          <a href={pdfHref} download><Button variant="primary" icon={FileDown}>Download PDF</Button></a>
        </>} />

      {q.isLoading ? <Card><LoadingBlock rows={8} /></Card> : (
        <div className="space-y-5">
          {/* verdict */}
          <section className={cx("rounded-xl border p-4 sm:p-5", ov.cls)} aria-label="Summary">
            <div className="flex items-center gap-2.5">
              <ov.icon className="size-5 shrink-0" aria-hidden />
              <h2 className="text-base font-semibold">Overall: {ov.title}</h2>
            </div>
            <ul className="mt-2.5 space-y-1 pl-7 text-sm text-fg">
              {d.highlights.map((h) => <li key={h} className="list-disc">{h}</li>)}
            </ul>
          </section>

          {/* key numbers */}
          <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
            <StatCard label="Uptime" icon={Activity} tone={up.outages.length ? "crit" : up.pct != null ? "good" : undefined}
              value={up.pct != null ? `${up.pct.toFixed(2)}%` : "—"}
              sub={up.outages.length ? `${up.outages.length} outage${up.outages.length > 1 ? "s" : ""} · ${dur(up.down_s)} down` : "no outages"} />
            <StatCard label="CPU average" icon={Cpu} tone={LEVEL_TONE[m.cpu_pct?.level]} value={fmtValue(m.cpu_pct?.avg, "%")} sub={`peak ${fmtValue(m.cpu_pct?.max, "%")}`} />
            <StatCard label="Memory average" icon={MemoryStick} tone={LEVEL_TONE[m.mem_pct?.level]} value={fmtValue(m.mem_pct?.avg, "%")} sub={`peak ${fmtValue(m.mem_pct?.max, "%")}`} />
            <StatCard label="Disk used" icon={HardDrive} tone={LEVEL_TONE[m.disk_pct?.level]} value={fmtValue(m.disk_pct?.last, "%")} sub={`peak ${fmtValue(m.disk_pct?.max, "%")}`} />
            <StatCard label="Incidents" icon={Siren} tone={d.incidents.length ? "crit" : "good"} value={d.incidents.length}
              sub={`${d.incidents.filter((i) => !i.resolved_at).length} still open`} />
            <StatCard label="Alerts" icon={TriangleAlert} tone={d.alerts.total ? "warn" : "good"} value={d.alerts.total}
              sub={`${d.alerts.by_severity.critical || 0} critical · ${d.alerts.by_severity.high || 0} high`} />
            <StatCard label="Measurements" icon={Gauge} value={fmtNum(up.samples)} sub={`every ${dur(up.interval_s)}`} />
            <StatCard label="Data gaps" icon={Database} tone={up.gaps.length ? "warn" : undefined} value={up.gaps.length}
              sub={up.gaps.length ? `${dur(up.gaps.reduce((a, g) => a + g.seconds, 0))} without data` : "data arrived throughout"} />
          </div>

          {/* resource use */}
          <Card>
            <CardHeader title="Resource use" icon={Gauge}
              subtitle="Status uses the 95th percentile, so one short spike does not mark the whole period red — the peak column shows spikes." />
            <div className="mt-3">
              <Table head={["Metric", "Average", "95% of time below", "Peak", "When", "Warning / critical", "Status"]} rows={d.metrics.length} empty="No measurements in this period">
                {d.metrics.map((x) => (
                  <tr key={x.key}>
                    <Td first className="font-medium text-fg">{x.label}</Td>
                    <Td className="tabular">{fmtValue(x.avg, x.unit)}</Td>
                    <Td className="tabular">{fmtValue(x.p95, x.unit)}</Td>
                    <Td className={cx("tabular", x.peak_level !== "healthy" && x.peak_level !== "unknown" && "font-medium text-warn-fg")}>{fmtValue(x.max, x.unit)}</Td>
                    <Td className="whitespace-nowrap text-muted">{fmtTime(x.max_at)}</Td>
                    <Td className="tabular text-muted">{[x.warning, x.critical].filter((v) => v != null).map((v) => fmtValue(v, x.unit)).join(" / ") || "—"}</Td>
                    <Td><StatusBadge status={x.level} /></Td>
                  </tr>
                ))}
              </Table>
            </div>
          </Card>

          <ChartGroup onZoom={zoom} events={events} syncId="report">
          <div className="grid gap-4 lg:grid-cols-2">
            <TimeSeriesCard title="CPU and memory" icon={Cpu} rows={rows} series={[{ key: "cpu_pct", label: "CPU" }, { key: "mem_pct", label: "Memory" }]}
              format={(v) => fmtPct(v, 0)} yMax={100} thresholds={m.cpu_pct?.warning ? [{ value: m.cpu_pct.warning, label: "warning" }] : []} demo={s.is_demo} />
            <TimeSeriesCard title="Disk used" icon={HardDrive} rows={rows} series={[{ key: "disk_pct", label: "Disk" }]} format={(v) => fmtPct(v, 0)} yMax={100}
              thresholds={m.disk_pct?.warning ? [{ value: m.disk_pct.warning, label: "warning" }] : []} demo={s.is_demo} area />
            <TimeSeriesCard title="Network traffic" icon={Network} rows={rows} series={[{ key: "net_in_bps", label: "In" }, { key: "net_out_bps", label: "Out" }]}
              format={fmtRate} demo={s.is_demo} />
            {m.resp_ms ? (
              <TimeSeriesCard title="Response time" icon={Timer} rows={rows} series={[{ key: "resp_ms", label: "Response" }]} format={fmtMs} demo={s.is_demo}
                thresholds={m.resp_ms?.warning ? [{ value: m.resp_ms.warning, label: "warning" }] : []} />
            ) : (
              <TimeSeriesCard title="Load average (1 min)" icon={Activity} rows={rows} series={[{ key: "load1", label: "Load" }]} format={(v) => fmtNum(v, 2)} demo={s.is_demo} />
            )}
          </div>
          </ChartGroup>

          {/* availability */}
          <Card>
            <CardHeader title="Availability and outages" icon={Activity}
              subtitle={up.pct != null ? `Online ${up.pct.toFixed(2)}% of the watched time` : "Not watched in this period"} />
            <div className="mt-3">
              <Table head={["#", "Went down", "Came back", "Duration"]} rows={up.outages.length} empty="No outages in this period">
                {up.outages.map((o, i) => (
                  <tr key={o.start}>
                    <Td first className="tabular text-muted">{i + 1}</Td>
                    <Td>{fmtTime(o.start)}</Td>
                    <Td>{o.ongoing ? <Badge tone="crit">still down</Badge> : fmtTime(o.end)}</Td>
                    <Td className="tabular font-medium">{dur(o.seconds)}</Td>
                  </tr>
                ))}
              </Table>
              {up.gaps.length > 0 && (
                <div className="border-t border-line px-4 py-3 text-xs text-muted sm:px-5">
                  <p className="font-medium text-fg">Periods without data</p>
                  <p className="mb-2">The server may have been up, but no measurements arrived.</p>
                  <ul className="space-y-1">
                    {up.gaps.slice(0, 10).map((g) => <li key={g.start} className="tabular">{fmtTime(g.start)} → {fmtTime(g.end)} · {dur(g.seconds)}</li>)}
                  </ul>
                </div>
              )}
            </div>
          </Card>

          <div className="space-y-5">
            {/* incidents */}
            <Card>
              <CardHeader title="Incidents" icon={Siren} subtitle={`${d.incidents.length} in this period`} />
              <div className="mt-3">
                <Table head={["Incident", "Severity", "Opened", "Duration", "Likely cause"]} rows={d.incidents.length} empty="No incidents in this period">
                  {d.incidents.map((i) => (
                    <tr key={i.id}>
                      <Td first><Link to={`/incidents/${i.id}`} className="font-medium text-fg hover:text-accent hover:underline">{i.title}</Link>
                        <span className="block font-mono text-2xs text-faint">INC-{String(i.id).padStart(6, "0")}{!i.resolved_at && " · open"}</span></Td>
                      <Td><SeverityBadge severity={i.severity} /></Td>
                      <Td className="whitespace-nowrap text-muted">{fmtTime(i.opened_at)}</Td>
                      <Td className="tabular">{dur(i.duration_s)}</Td>
                      <Td className="text-muted">{i.cause ? (i.investigation_id ? <Link to={`/rca/${i.investigation_id}`} className="hover:text-accent hover:underline">{i.cause}</Link> : i.cause) : "—"}</Td>
                    </tr>
                  ))}
                </Table>
              </div>
            </Card>

            {/* alerts */}
            <Card>
              <CardHeader title="Alerts" icon={TriangleAlert} subtitle={`${d.alerts.total} in this period`} />
              <div className="mt-3 grid grid-cols-3 gap-2 px-4 sm:grid-cols-5 sm:px-5">
                {SEVERITIES.map((k) => (
                  <div key={k} className="rounded-lg border border-line px-2.5 py-2">
                    <SeverityBadge severity={k} />
                    <p className="mt-1 text-lg font-semibold tabular text-fg">{d.alerts.by_severity[k] || 0}</p>
                  </div>
                ))}
              </div>
              <div className="mt-3">
                <Table head={["Alert", "Severity", "First seen", "Cleared", "Times"]} rows={d.alerts.items.length} empty="No alerts in this period">
                  {d.alerts.items.map((a) => (
                    <tr key={a.id}>
                      <Td first className="text-fg">{a.title}</Td>
                      <Td><SeverityBadge severity={a.severity} /></Td>
                      <Td className="whitespace-nowrap text-muted">{fmtTime(a.first_seen)}</Td>
                      <Td className="whitespace-nowrap text-muted">{a.cleared_at ? fmtTime(a.cleared_at) : <StatusBadge status={a.status} />}</Td>
                      <Td className="tabular">{a.occurrences}</Td>
                    </tr>
                  ))}
                </Table>
              </div>
            </Card>
          </div>

          {/* processes */}
          <Card>
            <CardHeader title="Busiest programs" icon={Cpu}
              subtitle={d.processes.snapshots ? `Averaged over ${fmtNum(d.processes.snapshots)} snapshots · program names only, never command lines` : undefined} />
            {!d.processes.snapshots ? (
              <EmptyState title="No program data" className="py-8"
                description={s.source === "agent" ? "No process snapshots arrived in this period." : "Program-level data needs the Vorzex agent. This server is watched through Prometheus, which does not report individual programs."} />
            ) : (
              <div className="mt-3 grid gap-4 lg:grid-cols-2">
                {[["top_cpu", "CPU"], ["top_mem", "Memory"]].map(([k, lbl]) => (
                  <Table key={k} head={[`Program (${lbl})`, "Average", "Peak", "In top list"]} rows={d.processes[k].length} empty="—">
                    {d.processes[k].map((p) => (
                      <tr key={p.name}>
                        <Td first className="font-mono text-xs text-fg">{p.name}</Td>
                        <Td className="tabular">{fmtPct(p.avg, 1)}</Td>
                        <Td className="tabular">{fmtPct(p.max, 1)}</Td>
                        <Td className="tabular text-muted">{p.seen_pct.toFixed(0)}% of the time</Td>
                      </tr>
                    ))}
                  </Table>
                ))}
              </div>
            )}
          </Card>

          {/* comparison */}
          <Card>
            <CardHeader title="Compared with the previous period" icon={Activity}
              subtitle={`${fmtTime(d.period.previous_start)} → ${fmtTime(d.period.previous_end)}`} />
            <div className="mt-3">
              {!prev.has_data ? <EmptyState title="No data for the previous period yet" className="py-8" /> : (
                <Table head={["Measure", "Previous period", "This period", "Change"]} rows={1}>
                  {up.pct != null && prev.uptime_pct != null && (
                    <tr><Td first className="font-medium text-fg">Uptime</Td><Td className="tabular">{prev.uptime_pct.toFixed(2)}%</Td>
                      <Td className="tabular">{up.pct.toFixed(2)}%</Td><Td><Change value={up.pct - prev.uptime_pct} unit=" pts" lowerIsBetter={false} /></Td></tr>
                  )}
                  {prev.compare.map((c) => (
                    <tr key={c.key}>
                      <Td first className="font-medium text-fg">{c.label} (average)</Td>
                      <Td className="tabular">{fmtValue(c.previous, c.unit)}</Td>
                      <Td className="tabular">{fmtValue(c.current, c.unit)}</Td>
                      <Td><Change value={c.delta_pct} /></Td>
                    </tr>
                  ))}
                  {[["Alerts", prev.alerts, d.alerts.total], ["Incidents", prev.incidents, d.incidents.length]].map(([lbl, a, b]) => (
                    <tr key={lbl}>
                      <Td first className="font-medium text-fg">{lbl}</Td><Td className="tabular">{a}</Td><Td className="tabular">{b}</Td>
                      <Td>{a === b ? <span className="text-muted">no change</span>
                        : <span className={cx("font-medium tabular", b > a ? "text-crit-fg" : "text-good-fg")}>{b > a ? "+" : ""}{b - a}</span>}</Td>
                    </tr>
                  ))}
                </Table>
              )}
            </div>
          </Card>
        </div>
      )}
    </>
  );
}
