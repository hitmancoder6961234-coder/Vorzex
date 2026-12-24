import { useEffect, useState } from "react";
import { useNavigate, useSearchParams } from "react-router-dom";
import { Pencil, Plus, Server as ServerIcon, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtPct, timeAgo } from "../lib/format";
import DataTable from "../components/DataTable";
import ServerForm from "../components/ServerForm";
import AddServerWizard from "../components/AddServerWizard";
import {
  Button, Card, ConfirmDialog, DemoBadge, EmptyState, IconButton, PageHeader, QueryState, SearchInput, StatusBadge,
} from "../components/ui";

export default function Servers() {
  const q = useApi("servers", "/api/servers");
  const { can } = useAuth();
  const isAdmin = can("servers"); // owner, or an administrator the owner granted "servers"
  const [params, setParams] = useSearchParams();
  const [edit, setEdit] = useState(null);
  const [formOpen, setFormOpen] = useState(false);
  const [addOpen, setAddOpen] = useState(false);
  const [del, setDel] = useState(null);
  const [search, setSearch] = useState("");
  const nav = useNavigate();
  useEffect(() => { if (params.get("new") && isAdmin) { setAddOpen(true); setParams({}, { replace: true }); } }, [params, isAdmin, setParams]);
  const remove = useAction((s) => api.del(`/api/servers/${s.id}`), { success: "Server removed", invalidate: ["servers", "dashboard"], onSuccess: () => setDel(null) });
  const rows = (q.data || []).filter((s) => !search || `${s.name} ${s.hostname} ${s.exporter_target}`.toLowerCase().includes(search.toLowerCase()));

  return (
    <>
      <PageHeader title="Server Management" description="Add Linux servers with the Vorzex agent, configure and remove them. Changes take effect without reinstalling anything."
        actions={isAdmin && <Button variant="primary" icon={Plus} onClick={() => setAddOpen(true)}>Add server</Button>} />
      <Card>
        <div className="flex items-center justify-between gap-3 border-b border-line p-3 sm:px-5">
          <SearchInput value={search} onChange={setSearch} placeholder="Search servers…" className="w-full sm:w-72" />
        </div>
        <QueryState query={q} empty={!rows.length} emptyState={<EmptyState icon={ServerIcon} title="No servers" description="Register your first server to start monitoring." />}>
          <DataTable rows={rows} onRowClick={(s) => nav(`/servers/${s.id}`)} columns={[
            { key: "name", header: "Server", mobile: "title", render: (s) => (
              <div className="flex items-center gap-2"><span className="font-medium text-fg">{s.name}</span>{s.is_demo && <DemoBadge />}</div>) },
            { key: "status", header: "Status", render: (s) => <StatusBadge status={s.status} /> },
            { key: "method", header: "Connection", render: (s) => s.source === "agent"
              ? <StatusBadge status={s.agent_status || "pending_setup"} />
              : <span className="font-mono text-xs text-muted">{s.is_demo ? "demo" : s.exporter_target ? `exporter ${s.exporter_target}` : "—"}</span> },
            { key: "os", header: "OS", render: (s) => <span className="text-xs text-muted">{s.os_name || (s.kind === "docker" ? "Docker host" : "—")}</span> },
            { key: "interval", header: "Interval", render: (s) => <span className="tabular">{s.effective_interval_s / 60} min{s.uses_default_interval && <span className="text-faint"> (default)</span>}</span> },
            { key: "cpu", header: "CPU", align: "right", render: (s) => fmtPct(s.latest?.cpu_pct) },
            { key: "mem", header: "Memory", align: "right", render: (s) => fmtPct(s.latest?.mem_pct) },
            { key: "uptime", header: "Uptime", align: "right", render: (s) => <span className="text-muted">{s.latest?.uptime_s ? `${Math.floor(s.latest.uptime_s / 86400)} d` : "—"}</span> },
            { key: "seen", header: "Last seen", render: (s) => <span className="text-muted">{timeAgo(s.source === "agent" ? (s.last_heartbeat || s.last_report_at) : s.last_collected)}</span> },
            ...(isAdmin ? [{ key: "actions", header: <span className="sr-only">Actions</span>, align: "right", mobile: "hide", render: (s) => (
              <div className="flex justify-end gap-1" onClick={(e) => e.stopPropagation()}>
                <IconButton label={`Edit ${s.name}`} icon={Pencil} onClick={() => { setEdit(s); setFormOpen(true); }} />
                <IconButton label={`Remove ${s.name}`} icon={Trash2} onClick={() => setDel(s)} className="hover:text-crit-fg" />
              </div>) }] : []),
          ]} />
        </QueryState>
      </Card>
      <ServerForm open={formOpen} onClose={() => setFormOpen(false)} server={edit} />
      <AddServerWizard open={addOpen} onClose={() => setAddOpen(false)} />
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger confirmLabel="Remove server" loading={remove.isPending}
        onConfirm={() => remove.mutate(del)} title={`Remove ${del?.name}?`}
        description="Its telemetry, anomalies and alerts are deleted. Incident reports already saved remain." />
    </>
  );
}
