import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import { ArrowLeft, Download, FileText, Pencil, Plus, Trash2 } from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtMs, fmtTime, timeAgo, titleCase } from "../lib/format";
import ServerForm from "../components/ServerForm";
import { AgentPanel, ProcessesCard } from "../components/AgentPanel";
import ServiceForm from "../components/ServiceForm";
import ServerMetrics, { LatestSummary } from "../components/ServerMetrics";
import TimeRange, { toParams, useTimeRange, useZoom } from "../components/TimeRange";
import {
  Badge, Button, Card, CardHeader, ConfirmDialog, DemoBadge, EmptyState, ErrorState, KeyValue, LoadingBlock, PageHeader,
  StatusBadge, StatusDot, Tabs,
} from "../components/ui";

export default function ServerDetail() {
  const { id } = useParams();
  const q = useApi(["server", id], `/api/servers/${id}`, { refetchInterval: 30000 });
  const { can } = useAuth();
  const isAdmin = can("servers"); // owner, or an administrator the owner granted "servers"
  const nav = useNavigate();
  const [tabState, setTab] = useState(null);
  const [range, setRange] = useTimeRange("24h");
  const zoom = useZoom(setRange);
  const [edit, setEdit] = useState(false);
  const [svc, setSvc] = useState(false);
  const [del, setDel] = useState(false);
  const remove = useAction(() => api.del(`/api/servers/${id}`), { success: "Server removed", invalidate: ["servers"], onSuccess: () => nav("/servers") });
  if (q.isLoading) return <Card><LoadingBlock rows={6} /></Card>;
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const s = q.data;
  const isAgent = s.source === "agent";
  const tab = tabState || (isAgent && s.agent_status !== "connected" && s.agent_status !== "offline" ? "agent" : "metrics");
  return (
    <>
      <Link to="/servers" className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"><ArrowLeft className="size-3.5" />Servers</Link>
      <PageHeader title={<span className="flex flex-wrap items-center gap-2">{s.name} <StatusBadge status={s.status} /> {s.is_demo && <DemoBadge />}</span>}
        description={[s.hostname || null, s.os_name || titleCase(s.kind), s.environment, s.location || null,
          isAgent ? "Vorzex agent" : s.exporter_target ? "Prometheus exporter" : null].filter(Boolean).join(" · ")}
        actions={<>
          <TimeRange value={range} onChange={setRange} />
          <Link to={`/servers/${s.id}/report${range.range ? `?range=${range.range}` : `?from=${encodeURIComponent(range.start)}&to=${encodeURIComponent(range.end)}`}`}>
            <Button variant="primary" icon={FileText}>Report</Button>
          </Link>
          <a href={`/api/analytics/history.csv${qs({ server_id: s.id, ...toParams(range) })}`}><Button icon={Download}>CSV</Button></a>
          {isAdmin && <Button icon={Pencil} onClick={() => setEdit(true)}>Edit</Button>}
          {isAdmin && <Button variant="danger-outline" icon={Trash2} onClick={() => setDel(true)}>Remove</Button>}
        </>} />
      <Tabs value={tab} onChange={setTab} tabs={[{ value: "metrics", label: "Metrics" }, ...(isAgent ? [{ value: "processes", label: "Processes" }, { value: "agent", label: "Agent" }] : []),
        { value: "services", label: "Services", count: s.services.length },
        { value: "events", label: "Events", count: s.recent_events.length }, { value: "config", label: "Configuration" }]} />
      {tab === "metrics" && <div className="space-y-6"><LatestSummary latest={s.latest} server={s} /><ServerMetrics serverId={s.id} range={range} demo={s.is_demo} live onZoom={zoom} /></div>}
      {tab === "processes" && <ProcessesCard server={s} />}
      {tab === "agent" && <AgentPanel server={s} canEdit={isAdmin} />}
      {tab === "services" && (
        <Card>
          <CardHeader title="Monitored services" subtitle="HTTP health probes run every minute; dependencies are configured on the Service Dependencies page."
            action={isAdmin && <Button size="sm" icon={Plus} onClick={() => setSvc(true)}>Add service</Button>} />
          {!s.services.length ? <EmptyState title="No services on this server" /> : (
            <ul className="mt-3 divide-y divide-line">
              {s.services.map((x) => (
                <li key={x.id} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
                  <StatusDot status={x.status} />
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-fg">{x.name} <Badge className="ml-1">{x.kind}</Badge></p>
                    <p className="truncate font-mono text-xs text-muted">{x.health_url || "no health URL"}</p>
                  </div>
                  <div className="text-right text-xs text-muted">
                    <StatusBadge status={x.status} />
                    <p className="mt-1">{fmtMs(x.last_latency_ms)} · {timeAgo(x.last_check)}</p>
                  </div>
                  {x.last_error && <p className="w-full rounded bg-crit-soft px-2 py-1 text-xs text-crit-fg">{x.last_error}</p>}
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {tab === "events" && (
        <Card>
          <CardHeader title="Recent infrastructure events" />
          {!s.recent_events.length ? <EmptyState title="No events" /> : (
            <ul className="mt-3 divide-y divide-line">
              {s.recent_events.map((e) => (
                <li key={e.id} className="flex gap-3 px-4 py-2.5 text-sm sm:px-5">
                  <span className="w-28 shrink-0 text-xs text-muted tabular">{fmtTime(e.ts)}</span>
                  <Badge>{titleCase(e.kind)}</Badge>
                  <span className="min-w-0 text-fg">{e.message}</span>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
      {tab === "config" && (
        <Card className="p-4 sm:p-5">
          <KeyValue items={[["Exporter target", <span className="font-mono">{s.exporter_target || "—"}</span>],
            ["Monitoring interval", `${s.effective_interval_s / 60} minutes${s.uses_default_interval ? " (global default)" : ""}`],
            ["Connection", isAgent ? "Vorzex agent (push over HTTPS)" : "Prometheus Node Exporter (pull)"],
            ["Linux distribution", s.distro || "—"], ["Location", s.location || "—"],
            ["CPU cores", s.cpu_cores], ["Registered", fmtTime(s.created_at)], [isAgent ? "Last contact" : "Last seen by Prometheus", timeAgo(s.last_seen)],
            ["Last routine sample", timeAgo(s.last_collected)], ["Open anomalies", s.open_anomalies], ["Active predictions", s.active_predictions],
            ["Description", s.description || "—"]]} />
        </Card>
      )}
      <ServerForm open={edit} onClose={() => setEdit(false)} server={s} />
      <ServiceForm open={svc} onClose={() => setSvc(false)} defaultServerId={s.id} />
      <ConfirmDialog open={del} onClose={() => setDel(false)} danger confirmLabel="Remove server" loading={remove.isPending}
        onConfirm={() => remove.mutate()} title={`Remove ${s.name}?`} description="Its telemetry, anomalies and alerts are deleted." />
    </>
  );
}
