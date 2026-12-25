import { useState } from "react";
import { Link } from "react-router-dom";
import { ScanSearch } from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtNum, fmtTime, metricFmt, metricLabel } from "../lib/format";
import DataTable from "../components/DataTable";
import TimeRange, { toParams, useTimeRange } from "../components/TimeRange";
import {
  Badge, Button, Callout, Card, CodeBlock, DemoBadge, Drawer, EmptyState, KeyValue, PageHeader, Pagination, QueryState,
  Select, StatusBadge,
} from "../components/ui";

export default function Anomalies() {
  const [range, setRange] = useTimeRange("24h");
  const [f, setF] = useState({ severity: "", status: "", method: "", server_id: "" });
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState(null);
  const { can } = useAuth();
  const isAdmin = can("incidents"); // owner, or an administrator the owner granted "incidents"
  const servers = useApi("servers", "/api/servers");
  const q = useApi(["anomalies", range, f, page], `/api/anomalies${qs({ ...toParams(range), ...f, page, size: 20 })}`, { refetchInterval: 60000 });
  const act = useAction(({ id, status }) => api.patch(`/api/anomalies/${id}`, { status }), {
    success: (_, v) => `Anomaly ${v.status}`, invalidate: ["anomalies", "dashboard"], onSuccess: (d) => setSel((s) => (s ? { ...s, status: d.status } : s)) });
  const upd = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setPage(1); };

  return (
    <>
      <PageHeader title="Anomaly Detection" description="Behaviour that differs significantly from each server’s own baseline. An anomaly describes the present — it is not a failure prediction."
        actions={<TimeRange value={range} onChange={(r) => { setRange(r); setPage(1); }} />} />
      <Callout className="mb-4" title="Two detection methods">
        <b>Robust baseline</b> runs on the main server for every routine sample (median/MAD with time-of-day context and minimum deltas, so a high but normal reading is not flagged).
        {" "}<b>Isolation Forest</b> runs on the separate ML laptop, batched once per cycle, and only when that service is online.
      </Callout>
      <Card>
        <div className="grid grid-cols-2 gap-2 border-b border-line p-3 sm:flex sm:flex-wrap sm:px-5">
          <Select aria-label="Server" className="sm:w-48" value={f.server_id} onChange={upd("server_id")} options={[{ value: "", label: "All servers" }, ...(servers.data || []).map((s) => ({ value: s.id, label: s.name }))]} />
          <Select aria-label="Severity" className="sm:w-40" value={f.severity} onChange={upd("severity")} options={[{ value: "", label: "Any severity" }, ...["critical", "high", "medium", "low"].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }))]} />
          <Select aria-label="Status" className="sm:w-40" value={f.status} onChange={upd("status")} options={[{ value: "", label: "Any status" }, { value: "open", label: "Open" }, { value: "acknowledged", label: "Acknowledged" }, { value: "dismissed", label: "Dismissed" }]} />
          <Select aria-label="Method" className="sm:w-44" value={f.method} onChange={upd("method")} options={[{ value: "", label: "Any method" }, { value: "baseline", label: "Robust baseline" }, { value: "ml", label: "ML (Isolation Forest)" }]} />
        </div>
        <QueryState query={q} empty={!q.data?.items.length} emptyState={<EmptyState icon={ScanSearch} title="No anomalies in this range" description="That is good news — or there is not enough history yet (12 samples minimum)." />}>
          <DataTable rows={q.data?.items || []} onRowClick={setSel} columns={[
            { key: "code", header: "ID", render: (a) => <span className="font-mono text-xs text-muted">{a.code}</span>, mobile: "hide" },
            { key: "metric", header: "Metric", mobile: "title", render: (a) => <span className="flex items-center gap-2 font-medium">{metricLabel(a.metric)}{a.is_demo && <DemoBadge />}</span> },
            { key: "server", header: "Server", render: (a) => a.server_name },
            { key: "observed", header: "Observed", align: "right", render: (a) => metricFmt(a.metric, a.observed) },
            { key: "baseline", header: "Baseline", align: "right", render: (a) => a.baseline?.median != null ? metricFmt(a.metric, a.baseline.median) : "—" },
            { key: "severity", header: "Severity", render: (a) => <StatusBadge status={a.severity} /> },
            { key: "method", header: "Method", render: (a) => <Badge tone={a.method.startsWith("ML") ? "info" : "neutral"}>{a.method.startsWith("ML") ? "ML" : "Baseline"}</Badge> },
            { key: "status", header: "Status", render: (a) => <StatusBadge status={a.status} /> },
            { key: "time", header: "Detected", render: (a) => <span className="text-muted">{fmtTime(a.detected_at)}</span> },
          ]} />
        </QueryState>
        <Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} />
      </Card>

      <Drawer open={!!sel} onClose={() => setSel(null)} title={sel && `${sel.code} · ${metricLabel(sel.metric)}`}
        subtitle={sel && <span className="flex flex-wrap items-center gap-2"><StatusBadge status={sel.severity} /><StatusBadge status={sel.status} />{sel.is_demo && <DemoBadge />}</span>}
        footer={isAdmin && sel && <>
          {sel.status !== "dismissed" && <Button onClick={() => act.mutate({ id: sel.id, status: "dismissed" })}>Dismiss</Button>}
          {sel.status === "open" && <Button variant="primary" loading={act.isPending} onClick={() => act.mutate({ id: sel.id, status: "acknowledged" })}>Acknowledge</Button>}
          {sel.status !== "open" && <Button onClick={() => act.mutate({ id: sel.id, status: "open" })}>Reopen</Button>}
        </>}>
        {sel && (
          <div className="space-y-5">
            <p className="rounded-lg bg-surface-2 p-3 text-sm text-fg">{sel.evidence?.explanation || "Flagged by the detector."}</p>
            <KeyValue items={[["Server", <Link className="text-accent hover:underline" to={`/servers/${sel.server_id}`}>{sel.server_name}</Link>],
              ["Detected", fmtTime(sel.detected_at)], ["Observed value", metricFmt(sel.metric, sel.observed)],
              ["Baseline median", sel.baseline?.median != null ? metricFmt(sel.metric, sel.baseline.median) : "—"],
              ["Baseline p95", sel.baseline?.p95 != null ? metricFmt(sel.metric, sel.baseline.p95) : "—"],
              ["Samples in baseline", sel.baseline?.samples ?? "—"], ["Score", fmtNum(sel.score, 2)], ["Detection method", sel.method],
              ["Repeated", sel.evidence?.repeat_count ? `${sel.evidence.repeat_count}×` : "once"]]} />
            {sel.evidence?.contributing && (
              <div><p className="mb-2 text-xs font-medium text-muted">Contributing features</p>
                <ul className="space-y-1 text-sm">{sel.evidence.contributing.map((c) => <li key={c.feature} className="flex justify-between"><span>{metricLabel(c.feature)}</span><span className="tabular text-muted">z = {c.z}</span></li>)}</ul></div>
            )}
            <div><p className="mb-2 text-xs font-medium text-muted">Supporting evidence (raw)</p><CodeBlock value={{ baseline: sel.baseline, evidence: sel.evidence }} /></div>
          </div>
        )}
      </Drawer>
    </>
  );
}
