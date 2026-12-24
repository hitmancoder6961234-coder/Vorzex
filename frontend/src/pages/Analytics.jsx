import { useMemo, useState } from "react";
import { Download } from "lucide-react";
import { qs } from "../lib/api";
import { useApi } from "../lib/hooks";
import { fmtMinutes, metricFmt, metricLabel, titleCase } from "../lib/format";
import { BarCard, mergeSeries, TimeSeriesCard } from "../components/charts";
import TimeRange, { toParams } from "../components/TimeRange";
import { Button, Card, CardHeader, DemoBadge, PageHeader, Select, StatCard } from "../components/ui";

const METRIC_OPTS = ["cpu_pct", "mem_pct", "disk_pct", "net_in_bps", "net_out_bps", "resp_ms", "err_rate", "load1", "swap_pct", "tcp_conns"];

export default function Analytics() {
  const [range, setRange] = useState({ range: "7d" });
  const [metric, setMetric] = useState("cpu_pct");
  const [server, setServer] = useState("");
  const [severity, setSeverity] = useState("");
  const servers = useApi("servers", "/api/servers");
  const hist = useApi(["history", metric, server, range], `/api/analytics/history${qs({ metric, server_ids: server, ...toParams(range) })}`);
  const freq = useApi(["frequency", server, severity, range], `/api/analytics/frequency${qs({ server_id: server, severity, ...toParams(range) })}`);
  const rows = useMemo(() => mergeSeries((hist.data?.series || []).map((s) => ({ key: `s${s.server_id}`, points: s.points })), metric), [hist.data, metric]);
  const series = (hist.data?.series || []).map((s) => ({ key: `s${s.server_id}`, label: s.server_name }));
  const f = freq.data;
  const fmt = (v) => metricFmt(metric, v);
  const anyDemo = hist.data?.series.some((s) => s.is_demo);
  return (
    <>
      <PageHeader title="Historical Analytics" description="Infrastructure behaviour over time: trends, server comparison and event frequency." actions={<TimeRange value={range} onChange={setRange} options={[{ value: "24h", label: "24h" }, { value: "7d", label: "7d" }, { value: "30d", label: "30d" }]} />} />
      <Card className="mb-4 grid grid-cols-1 gap-2 p-3 sm:grid-cols-3 sm:p-4">
        <Select aria-label="Metric" value={metric} onChange={(e) => setMetric(e.target.value)} options={METRIC_OPTS.map((m) => ({ value: m, label: metricLabel(m) }))} />
        <Select aria-label="Server" value={server} onChange={(e) => setServer(e.target.value)} options={[{ value: "", label: "All servers (compare)" }, ...(servers.data || []).map((s) => ({ value: s.id, label: s.name }))]} />
        <Select aria-label="Severity" value={severity} onChange={(e) => setSeverity(e.target.value)} options={[{ value: "", label: "Any severity (events)" }, { value: "critical", label: "Critical" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }]} />
      </Card>
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Alerts" value={f ? f.daily.reduce((a, d) => a + d.alerts, 0) : "–"} loading={freq.isLoading} />
        <StatCard label="Anomalies" value={f ? f.daily.reduce((a, d) => a + d.anomalies, 0) : "–"} loading={freq.isLoading} />
        <StatCard label="Incidents" value={f?.incidents.total ?? "–"} loading={freq.isLoading} sub={f && `${f.incidents.resolved} resolved`} />
        <StatCard label="Mean time to resolve" value={f ? fmtMinutes(f.incidents.mttr_minutes) : "–"} loading={freq.isLoading} sub="resolved incidents" />
      </div>
      <div className="mt-4 grid gap-4">
        <TimeSeriesCard title={`${metricLabel(metric)} — ${server ? "history" : "server comparison"}`} rows={rows} series={series} format={fmt} height={300} loading={hist.isLoading} demo={anyDemo}
          action={server && <a href={`/api/analytics/history.csv${qs({ server_id: server, ...toParams(range) })}`}><Button size="sm" icon={Download}>CSV</Button></a>} />
        <Card>
          <CardHeader title="Summary statistics" />
          <div className="scroll-thin mt-2 overflow-x-auto">
            <table className="w-full text-sm">
              <thead><tr className="border-b border-line text-xs text-muted"><th className="px-5 py-2 text-left font-medium">Server</th>{["Min", "Avg", "p95", "Max", "Samples"].map((h) => <th key={h} className="px-4 py-2 text-right font-medium">{h}</th>)}</tr></thead>
              <tbody className="tabular">{hist.data?.series.map((s) => (
                <tr key={s.server_id} className="border-b border-line last:border-0"><td className="px-5 py-2.5"><span className="flex items-center gap-2">{s.server_name}{s.is_demo && <DemoBadge />}</span></td>
                  <td className="px-4 py-2.5 text-right">{fmt(s.stats.min)}</td><td className="px-4 py-2.5 text-right">{fmt(s.stats.avg)}</td><td className="px-4 py-2.5 text-right">{fmt(s.stats.p95)}</td>
                  <td className="px-4 py-2.5 text-right">{fmt(s.stats.max)}</td><td className="px-4 py-2.5 text-right">{s.stats.samples}</td></tr>))}</tbody>
            </table>
          </div>
        </Card>
        <BarCard title="Alert, anomaly & prediction frequency" subtitle="Per day" data={f?.daily} xKey="day" loading={freq.isLoading}
          bars={[{ key: "alerts", label: "Alerts" }, { key: "anomalies", label: "Anomalies" }, { key: "predictions", label: "Predictions" }]} />
        <div className="grid gap-4 lg:grid-cols-2">
          <BarCard title="Anomalies by metric" data={Object.entries(f?.anomalies_by_metric || {}).map(([k, v]) => ({ metric: metricLabel(k), count: v }))} xKey="metric" bars={[{ key: "count", label: "Anomalies" }]} loading={freq.isLoading} />
          <BarCard title="Incident resolution time" subtitle="Minutes from open to resolved" data={f?.incidents.resolution_times} xKey="code" bars={[{ key: "minutes", label: "Minutes" }]} loading={freq.isLoading} />
          <BarCard title="Predictions by category" data={Object.entries(f?.predictions_by_category || {}).map(([k, v]) => ({ category: titleCase(k), count: v }))} xKey="category" bars={[{ key: "count", label: "Predictions" }]} loading={freq.isLoading} />
          <BarCard title="Incidents by status" data={Object.entries(f?.incidents.by_status || {}).map(([k, v]) => ({ status: titleCase(k), count: v }))} xKey="status" bars={[{ key: "count", label: "Incidents" }]} loading={freq.isLoading} />
        </div>
      </div>
    </>
  );
}
