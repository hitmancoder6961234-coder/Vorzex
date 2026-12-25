import { useMemo } from "react";
import { Activity, Cpu, Globe, HardDrive, MemoryStick, Network } from "lucide-react";
import { useApi } from "../lib/hooks";
import { qs } from "../lib/api";
import { fmtBytes, fmtDuration, fmtMs, fmtNum, fmtPct, fmtRate } from "../lib/format";
import { ChartGroup, TimeSeriesCard } from "./charts";
import { Card, ErrorState, KeyValue, Meter } from "./ui";
import { alertEvents, toParams } from "./TimeRange";

const rowsOf = (points) => (points || []).map((p) => ({ ...p, t: new Date(p.ts).getTime() }));

export function LatestSummary({ latest, server }) {
  if (!latest) return null;
  return (
    <Card className="p-4 sm:p-5">
      <div className="grid gap-5 sm:grid-cols-2 lg:grid-cols-4">
        <Meter label="CPU" value={latest.cpu_pct} sub={fmtPct(latest.cpu_pct)} />
        <Meter label="Memory" value={latest.mem_pct} sub={`${fmtPct(latest.mem_pct)} of ${fmtBytes(latest.mem_total)}`} />
        <Meter label="Disk (/)" value={latest.disk_pct} sub={`${fmtBytes(latest.disk_used)} / ${fmtBytes(latest.disk_total)}`} />
        <Meter label="Swap" value={latest.swap_pct} sub={fmtPct(latest.swap_pct)} warn={50} crit={80} />
      </div>
      <div className="mt-5 border-t border-line pt-4">
        <KeyValue cols={4} items={[
          ["Load (1/5/15m)", `${fmtNum(latest.load1, 2)} / ${fmtNum(latest.load5, 2)} / ${fmtNum(latest.load15, 2)}`],
          ["CPU cores", server?.cpu_cores ?? "—"],
          ["Running processes", fmtNum(latest.procs)],
          ["Uptime", fmtDuration(latest.uptime_s)],
          ["Available memory", fmtBytes(latest.mem_avail)],
          ["Network in / out", `${fmtRate(latest.net_in_bps)} / ${fmtRate(latest.net_out_bps)}`],
          ["TCP connections", fmtNum(latest.tcp_conns)],
          ["Packet errors", latest.net_err_ps == null ? "—" : `${fmtNum(latest.net_err_ps, 2)}/s`],
          ["Disk read / write", `${fmtRate(latest.disk_read_bps)} / ${fmtRate(latest.disk_write_bps)}`],
          ["Response time", fmtMs(latest.resp_ms)],
          ["Error rate", fmtPct(latest.err_rate, 2)],
          ["Availability", fmtPct(latest.availability, 2)],
        ]} />
      </div>
    </Card>
  );
}

export default function ServerMetrics({ serverId, range, demo, live, onZoom }) {
  const q = useApi(["server-metrics", serverId, range], `/api/servers/${serverId}/metrics${qs(toParams(range))}`,
    { refetchInterval: live ? 30000 : false, enabled: !!serverId });
  const rows = useMemo(() => rowsOf(q.data?.points), [q.data]);
  const markers = useMemo(() => (q.data?.anomalies || []).map((a) => {
    const t = new Date(a.ts).getTime();
    const near = rows.reduce((b, r) => (Math.abs(r.t - t) < Math.abs((b?.t ?? Infinity) - t) ? r : b), null);
    return { t: near?.t ?? t, y: near?.[a.metric], metric: a.metric };
  }), [q.data, rows]);
  const events = useMemo(() => alertEvents(q.data?.events), [q.data]);
  const mk = (m) => markers.filter((x) => x.metric === m && x.y != null);
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const common = { rows, loading: q.isLoading, demo };
  return (
    <ChartGroup onZoom={onZoom} events={events} syncId={`server-${serverId}`}>
    <div className="space-y-6">
      <section>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">Compute</h3>
        <div className="grid gap-4 lg:grid-cols-2">
          <TimeSeriesCard {...common} title="CPU utilisation" icon={Cpu} series={[{ key: "cpu_pct", label: "CPU" }]} format={(v) => fmtPct(v, 0)} yMax={100} area markers={mk("cpu_pct")} />
          <TimeSeriesCard {...common} title="Load average" icon={Activity} series={[{ key: "load1", label: "1 min" }, { key: "load5", label: "5 min" }, { key: "load15", label: "15 min" }]} format={(v) => fmtNum(v, 2)} />
        </div>
      </section>
      <section>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">Memory</h3>
        <div className="grid gap-4 lg:grid-cols-2">
          <TimeSeriesCard {...common} title="Memory utilisation" icon={MemoryStick} series={[{ key: "mem_pct", label: "Memory" }]} format={(v) => fmtPct(v, 0)} yMax={100} area markers={mk("mem_pct")} />
          <TimeSeriesCard {...common} title="Swap usage" icon={MemoryStick} series={[{ key: "swap_pct", label: "Swap" }]} format={(v) => fmtPct(v, 0)} yMax={100} markers={mk("swap_pct")} />
        </div>
      </section>
      <section>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">Storage</h3>
        <div className="grid gap-4 lg:grid-cols-2">
          <TimeSeriesCard {...common} title="Disk utilisation (/)" icon={HardDrive} series={[{ key: "disk_pct", label: "Disk" }]} format={(v) => fmtPct(v, 1)} markers={mk("disk_pct")} />
          <TimeSeriesCard {...common} title="Disk I/O" icon={HardDrive} series={[{ key: "disk_read_bps", label: "Read" }, { key: "disk_write_bps", label: "Write" }]} format={fmtRate} />
        </div>
      </section>
      <section>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">Network</h3>
        <div className="grid gap-4 lg:grid-cols-2">
          <TimeSeriesCard {...common} title="Throughput" icon={Network} series={[{ key: "net_in_bps", label: "Inbound" }, { key: "net_out_bps", label: "Outbound" }]} format={fmtRate} area />
          <TimeSeriesCard {...common} title="TCP connections" icon={Network} series={[{ key: "tcp_conns", label: "Established" }]} format={(v) => fmtNum(v)} markers={mk("tcp_conns")} />
        </div>
      </section>
      <section>
        <h3 className="mb-3 text-xs font-semibold uppercase tracking-wider text-faint">Application</h3>
        <div className="grid gap-4 lg:grid-cols-2">
          <TimeSeriesCard {...common} title="Response time" icon={Globe} series={[{ key: "resp_ms", label: "Response" }]} format={fmtMs} markers={mk("resp_ms")} emptyText="No health probes for services on this server" />
          <TimeSeriesCard {...common} title="Error rate" icon={Globe} series={[{ key: "err_rate", label: "Errors" }]} format={(v) => fmtPct(v, 1)} markers={mk("err_rate")} emptyText="No health probes for services on this server" />
        </div>
      </section>
    </div>
    </ChartGroup>
  );
}
