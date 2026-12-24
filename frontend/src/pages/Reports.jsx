import { useState } from "react";
import { Download, Printer } from "lucide-react";
import { qs } from "../lib/api";
import { useApi } from "../lib/hooks";
import { fmtMs, fmtPct, fmtTime } from "../lib/format";
import TimeRange, { toParams } from "../components/TimeRange";
import { Button, Card, DemoBadge, EmptyState, PageHeader, QueryState, StatusBadge } from "../components/ui";

export default function Reports() {
  const [range, setRange] = useState({ range: "7d" });
  const q = useApi(["report", range], `/api/analytics/report${qs(toParams(range))}`);
  const cols = [["cpu_avg", "CPU avg", fmtPct], ["cpu_p95", "CPU p95", fmtPct], ["mem_avg", "Mem avg", fmtPct], ["mem_max", "Mem max", fmtPct],
    ["disk_last", "Disk", fmtPct], ["resp_ms_avg", "Resp avg", fmtMs], ["resp_ms_p95", "Resp p95", fmtMs], ["err_rate_avg", "Errors", (v) => fmtPct(v, 2)],
    ["availability_avg", "Avail.", (v) => fmtPct(v, 2)], ["alerts", "Alerts", (v) => v], ["anomalies", "Anomalies", (v) => v], ["incidents", "Incidents", (v) => v]];
  return (
    <>
      <PageHeader title="Performance Reports" description="Per-server performance summary for a period. Download as CSV or print / save as PDF."
        actions={<>
          <TimeRange value={range} onChange={setRange} options={[{ value: "24h", label: "24h" }, { value: "7d", label: "7d" }, { value: "30d", label: "30d" }]} />
          <a href={`/api/analytics/report.csv${qs(toParams(range))}`}><Button icon={Download}>CSV</Button></a>
          <Button icon={Printer} onClick={() => window.print()}>Print</Button>
        </>} />
      <Card>
        <div className="border-b border-line px-5 py-3 text-sm text-muted">Period: {fmtTime(q.data?.start)} → {fmtTime(q.data?.end)}</div>
        <QueryState query={q} empty={!q.data?.rows.length} emptyState={<EmptyState title="No servers" />}>
          <div className="scroll-thin overflow-x-auto">
            <table className="w-full min-w-[1000px] text-sm">
              <thead><tr className="border-b border-line text-xs text-muted">
                <th className="sticky left-0 bg-surface px-5 py-2.5 text-left font-medium">Server</th><th className="px-3 py-2.5 text-left font-medium">Status</th>
                {cols.map(([, h]) => <th key={h} className="px-3 py-2.5 text-right font-medium">{h}</th>)}</tr></thead>
              <tbody className="tabular">
                {q.data?.rows.map((r) => (
                  <tr key={r.server} className="border-b border-line last:border-0">
                    <td className="sticky left-0 bg-surface px-5 py-2.5 font-medium"><span className="flex items-center gap-2">{r.server}{r.demo && <DemoBadge />}</span><span className="text-xs font-normal text-faint">{r.samples} samples</span></td>
                    <td className="px-3 py-2.5"><StatusBadge status={r.status} /></td>
                    {cols.map(([k, , f]) => <td key={k} className="px-3 py-2.5 text-right">{r[k] == null ? "—" : f(r[k])}</td>)}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </QueryState>
      </Card>
    </>
  );
}
