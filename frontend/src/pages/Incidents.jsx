import { useState } from "react";
import { useLocation, useNavigate, useSearchParams } from "react-router-dom";
import { Siren } from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtTime, timeAgo } from "../lib/format";
import DataTable from "../components/DataTable";
import TimeRange, { toParams } from "../components/TimeRange";
import {
  Badge, Button, Card, DemoBadge, EmptyState, PageHeader, Pagination, QueryState, SearchInput, Select, SeverityBadge,
  StatusBadge, Tabs, useDebounced,
} from "../components/ui";

const STATUSES = [["open", "All open"], ["pending", "Pending"], ["collecting_evidence", "Collecting Evidence"], ["probable_cause", "Probable Cause Identified"],
  ["confirmed", "Confirmed by Admin"], ["unresolved", "Unresolved"], ["resolved", "Resolved"], ["", "Any status"]];

function IncidentsTab() {
  const [range, setRange] = useState({ range: "7d" });
  const [status, setStatus] = useState("open");
  const [severity, setSeverity] = useState("");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const dq = useDebounced(search);
  const nav = useNavigate();
  const q = useApi(["incidents", range, status, severity, dq, page], `/api/incidents${qs({ ...toParams(range), status, severity, q: dq, page, size: 20 })}`, { refetchInterval: 30000 });
  return (
    <Card>
      <div className="flex flex-col gap-2 border-b border-line p-3 sm:flex-row sm:flex-wrap sm:items-center sm:px-5">
        <SearchInput value={search} onChange={(v) => { setSearch(v); setPage(1); }} placeholder="Search incidents…" className="sm:w-64" />
        <Select aria-label="Status" className="sm:w-56" value={status} onChange={(e) => { setStatus(e.target.value); setPage(1); }} options={STATUSES.map(([value, label]) => ({ value, label }))} />
        <Select aria-label="Severity" className="sm:w-40" value={severity} onChange={(e) => { setSeverity(e.target.value); setPage(1); }} options={[{ value: "", label: "Any severity" }, ...[{ value: "critical", label: "Critical" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }, { value: "info", label: "Informational" }]]} />
        {status !== "open" && <div className="sm:ml-auto"><TimeRange value={range} onChange={setRange} options={[{ value: "24h", label: "24h" }, { value: "7d", label: "7d" }]} /></div>}
      </div>
      <QueryState query={q} empty={!q.data?.items.length} emptyState={<EmptyState icon={Siren} title="No incidents" description="Only important alerts create incidents. Normal telemetry never does." />}>
        <DataTable rows={q.data?.items || []} onRowClick={(i) => nav(`/incidents/${i.id}`)} columns={[
          { key: "code", header: "ID", mobile: "hide", render: (i) => <span className="font-mono text-xs text-muted">{i.code}</span> },
          { key: "title", header: "Incident", mobile: "title", render: (i) => <span className="flex items-center gap-2 font-medium">{i.title}{i.is_demo && <DemoBadge />}</span> },
          { key: "severity", header: "Severity", render: (i) => <SeverityBadge severity={i.severity} /> },
          { key: "status", header: "Status", render: (i) => <StatusBadge status={i.status} /> },
          { key: "cause", header: "Root cause", render: (i) => i.root_cause ? <span className="text-sm">{i.root_cause} <span className="text-xs text-muted">({i.confidence})</span></span> : <span className="text-muted">—</span> },
          { key: "server", header: "Server", render: (i) => i.server_name || "—" },
          { key: "alerts", header: "Alerts", align: "right", render: (i) => i.alert_count },
          { key: "persist", header: "Report", render: (i) => i.persist_status === "failed" ? <StatusBadge status="failed" label="Save failed" /> : i.persist_status === "ok" ? <Badge tone="good">Saved</Badge> : <Badge>Pending</Badge> },
          { key: "opened", header: "Opened", render: (i) => <span className="text-muted">{timeAgo(i.opened_at)}</span> },
        ]} />
      </QueryState>
      <Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} />
    </Card>
  );
}

function AlertsTab() {
  const [range, setRange] = useState({ range: "24h" });
  const [f, setF] = useState({ status: "active", severity: "" });
  const [page, setPage] = useState(1);
  const { can } = useAuth();
  const isAdmin = can("incidents"); // owner, or an administrator the owner granted "incidents"
  const nav = useNavigate();
  const q = useApi(["alerts", range, f, page], `/api/alerts${qs({ ...toParams(range), ...f, page, size: 20 })}`, { refetchInterval: 30000 });
  const act = useAction(({ id, action }) => api.post(`/api/alerts/${id}/${action}`), { success: (_, v) => `Alert ${v.action === "resolve" ? "resolved" : "acknowledged"}`, invalidate: ["alerts", "dashboard"] });
  return (
    <Card>
      <div className="flex flex-col gap-2 border-b border-line p-3 sm:flex-row sm:flex-wrap sm:items-center sm:px-5">
        <Select aria-label="Status" className="sm:w-44" value={f.status} onChange={(e) => { setF({ ...f, status: e.target.value }); setPage(1); }}
          options={[{ value: "active", label: "Active" }, { value: "open", label: "Open" }, { value: "acknowledged", label: "Acknowledged" }, { value: "resolved", label: "Resolved" }, { value: "", label: "Any" }]} />
        <Select aria-label="Severity" className="sm:w-40" value={f.severity} onChange={(e) => { setF({ ...f, severity: e.target.value }); setPage(1); }}
          options={[{ value: "", label: "Any severity" }, ...[{ value: "critical", label: "Critical" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }, { value: "info", label: "Informational" }]]} />
        <div className="sm:ml-auto"><TimeRange value={range} onChange={setRange} /></div>
      </div>
      <QueryState query={q} empty={!q.data?.items.length} emptyState={<EmptyState title="No alerts" />}>
        <DataTable rows={q.data?.items || []} columns={[
          { key: "code", header: "ID", mobile: "hide", render: (a) => <span className="font-mono text-xs text-muted">{a.code}</span> },
          { key: "title", header: "Alert", mobile: "title", render: (a) => <div><p className="flex items-center gap-2 font-medium">{a.title}{a.is_demo && <DemoBadge />}</p>{a.description && <p className="line-clamp-1 text-xs text-muted">{a.description}</p>}</div> },
          { key: "severity", header: "Severity", render: (a) => <SeverityBadge severity={a.severity} /> },
          { key: "status", header: "Status", render: (a) => a.cleared_at && a.status !== "resolved" ? <Badge tone="good">Condition cleared</Badge> : <StatusBadge status={a.status} /> },
          { key: "seen", header: "Seen", render: (a) => <span className="text-muted tabular">×{a.occurrences} · {timeAgo(a.last_seen)}</span> },
          { key: "incident", header: "Incident", render: (a) => a.incident_id ? <button className="text-accent hover:underline" onClick={() => nav(`/incidents/${a.incident_id}`)}>{a.incident_code}</button> : <span className="text-faint">—</span> },
          { key: "first", header: "First seen", render: (a) => <span className="text-muted">{fmtTime(a.first_seen)}</span> },
          ...(isAdmin ? [{ key: "act", header: <span className="sr-only">Actions</span>, align: "right", render: (a) => a.status !== "resolved" && (
            <div className="flex justify-end gap-1">
              {a.status === "open" && <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: a.id, action: "acknowledge" })}>Ack</Button>}
              <Button size="sm" variant="ghost" onClick={() => act.mutate({ id: a.id, action: "resolve" })}>Resolve</Button>
            </div>) }] : []),
        ]} />
      </QueryState>
      <Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} />
    </Card>
  );
}

export default function Incidents() {
  const [params, setParams] = useSearchParams();
  const loc = useLocation();
  const tab = params.get("tab") || (loc.pathname === "/alerts" ? "alerts" : "incidents");
  return (
    <>
      <PageHeader title="Alerts & Incidents" description="Repeated alerts are de-duplicated. Important alerts open persistent incidents with saved reports (alert, investigation, evidence)." />
      <Tabs value={tab} onChange={(t) => setParams({ tab: t })} tabs={[{ value: "incidents", label: "Incidents" }, { value: "alerts", label: "Alerts" }]} />
      {tab === "alerts" ? <AlertsTab /> : <IncidentsTab />}
    </>
  );
}
