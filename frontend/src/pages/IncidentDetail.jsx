import { useState } from "react";
import { Link, useParams } from "react-router-dom";
import { ArrowLeft, CheckCheck, FolderCheck, GitBranch, History, RefreshCw, RotateCcw, Save, ShieldCheck, Siren } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtTime, metricLabel, timeAgo, titleCase } from "../lib/format";
import {
  Badge, Button, Callout, Card, CardHeader, ConfirmDialog, DemoBadge, EmptyState, ErrorState, Field, KeyValue, LoadingBlock,
  Modal, PageHeader, SeverityBadge, StatusBadge, Textarea,
} from "../components/ui";

export default function IncidentDetail() {
  const { id } = useParams();
  const { can } = useAuth();
  const isAdmin = can("incidents"); // owner, or an administrator the owner granted "incidents"
  const q = useApi(["incident", id], `/api/incidents/${id}`, { refetchInterval: 15000 });
  const [resolveOpen, setResolveOpen] = useState(false);
  const [note, setNote] = useState("");
  const [confirmOpen, setConfirmOpen] = useState(false);
  const inv = ["incident", id];
  const act = useAction(({ action, body }) => api.post(`/api/incidents/${id}/${action}`, body), {
    success: (d, v) => ({ acknowledge: "Incident acknowledged", resolve: "Incident resolved", reopen: "Incident reopened", confirm: "Root cause confirmed",
      investigate: "Investigation started", "retry-persist": "Report saved" })[v.action],
    invalidate: [inv, "incidents", "dashboard", "investigations"], onSuccess: () => { setResolveOpen(false); setConfirmOpen(false); } });
  if (q.isLoading) return <Card><LoadingBlock rows={8} /></Card>;
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const i = q.data;
  const latest = i.investigations[0];
  return (
    <>
      <Link to="/incidents" className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"><ArrowLeft className="size-3.5" />Alerts & Incidents</Link>
      <PageHeader title={i.title} description={<span className="flex flex-wrap items-center gap-2">
        <span className="font-mono">{i.code}</span><SeverityBadge severity={i.severity} /><StatusBadge status={i.status} />{i.is_demo && <DemoBadge />}
        <span>· opened {timeAgo(i.opened_at)} on {i.server_name || "—"}</span></span>}
        actions={isAdmin && <>
          {!i.acknowledged_at && i.status !== "resolved" && <Button icon={CheckCheck} loading={act.isPending && act.variables?.action === "acknowledge"} onClick={() => act.mutate({ action: "acknowledge" })}>Acknowledge</Button>}
          <Button icon={RefreshCw} onClick={() => act.mutate({ action: "investigate" })}>Investigate</Button>
          {latest?.root_cause && i.status !== "confirmed" && i.status !== "resolved" && <Button icon={ShieldCheck} onClick={() => setConfirmOpen(true)}>Confirm cause</Button>}
          {i.status !== "resolved" ? <Button variant="primary" icon={FolderCheck} onClick={() => setResolveOpen(true)}>Resolve</Button>
            : <Button icon={RotateCcw} onClick={() => act.mutate({ action: "reopen" })}>Reopen</Button>}
        </>} />

      {i.persist_status === "failed" && (
        <Callout tone="crit" title="The incident report could not be saved to disk" className="mb-4"
          action={isAdmin && <Button size="sm" icon={Save} loading={act.isPending} onClick={() => act.mutate({ action: "retry-persist" })}>Retry</Button>}>
          {i.persist_error} — the incident is still stored in the database and is not discarded.
        </Callout>
      )}

      <div className="grid gap-4 xl:grid-cols-[1.4fr_1fr]">
        <div className="space-y-4">
          <Card>
            <CardHeader title="Root cause investigation" icon={GitBranch} action={latest && <Link to={`/rca/${latest.id}`} className="text-xs font-medium text-accent hover:underline">Full investigation</Link>} />
            {!latest ? <EmptyState title="No investigation yet" description="One starts automatically; you can also start it manually." /> : (
              <div className="px-4 pb-5 pt-3 sm:px-5">
                <div className="flex flex-wrap items-center gap-2"><p className="text-base font-semibold text-fg">{latest.root_cause_label || "Unknown"}</p><StatusBadge status={latest.confidence} /></div>
                <p className="mt-1.5 text-sm text-muted">{latest.summary}</p>
                {latest.affected?.affected_services?.length > 0 && <p className="mt-3 text-sm"><span className="text-muted">Affected services: </span>{latest.affected.affected_services.map((s) => s.name).join(", ")}</p>}
                <p className="mt-3 text-xs text-faint">{latest.ml_note}</p>
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title={`Alerts (${i.alerts.length})`} icon={Siren} subtitle="Repeated alerts with the same fingerprint are counted, not duplicated." />
            <ul className="mt-3 divide-y divide-line">
              {i.alerts.map((a) => (
                <li key={a.id} className="px-4 py-3 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2"><SeverityBadge severity={a.severity} /><span className="text-sm font-medium text-fg">{a.title}</span>
                    <span className="ml-auto text-xs text-muted">{a.code} · ×{a.occurrences}</span></div>
                  {a.description && <p className="mt-1 text-xs text-muted">{a.description}</p>}
                  <p className="mt-1 text-xs text-faint">Rule {a.rule} · {Object.entries(a.metric || {}).map(([k, v]) => `${metricLabel(k)} ${typeof v === "number" ? v.toFixed(2) : v}`).join(", ")} · {fmtTime(a.first_seen)}{a.cleared_at && " · condition cleared"}</p>
                </li>
              ))}
            </ul>
          </Card>
          {i.recommendations.length > 0 && (
            <Card>
              <CardHeader title="Recommendations" action={<Link to="/recommendations" className="text-xs font-medium text-accent hover:underline">Review</Link>} />
              <ul className="mt-3 divide-y divide-line">{i.recommendations.map((r) => (
                <li key={r.id} className="px-4 py-3 sm:px-5"><div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{r.issue}</p><StatusBadge status={r.approval} /></div><p className="mt-1 text-sm text-muted">{r.action}</p></li>))}
              </ul>
            </Card>
          )}
        </div>
        <div className="space-y-4">
          <Card className="p-4 sm:p-5">
            <KeyValue items={[["Status", titleCase(i.status_label || i.status)], ["Severity", titleCase(i.severity)], ["Opened", fmtTime(i.opened_at)],
              ["Acknowledged", i.acknowledged_at ? `${fmtTime(i.acknowledged_at)} by ${i.acknowledged_by}` : "—"],
              ["Resolved", i.resolved_at ? `${fmtTime(i.resolved_at)} by ${i.resolved_by}` : "—"], ["Resolution note", i.resolution_note || "—"],
              ["Report", i.persist_status === "ok" ? <Badge tone="good">Saved</Badge> : <StatusBadge status={i.persist_status} />],
              ["Report folder", <span className="break-all font-mono text-xs">{i.report_path || "—"}</span>]]} />
          </Card>
          <Card>
            <CardHeader title="History" icon={History} />
            <ol className="mt-3 space-y-3 px-4 pb-5 sm:px-5">
              {[...i.events].reverse().map((e) => (
                <li key={e.id} className="relative border-l border-line pl-4">
                  <span className="absolute -left-[4.5px] top-1.5 size-2 rounded-full bg-accent" />
                  <p className="text-sm text-fg">{e.message}</p>
                  <p className="text-xs text-muted">{fmtTime(e.ts)} · {e.actor}</p>
                </li>
              ))}
            </ol>
          </Card>
        </div>
      </div>

      <Modal open={resolveOpen} onClose={() => setResolveOpen(false)} title={`Resolve ${i.code}`}
        footer={<><Button onClick={() => setResolveOpen(false)}>Cancel</Button><Button variant="primary" loading={act.isPending} onClick={() => act.mutate({ action: "resolve", body: { note } })}>Resolve incident</Button></>}>
        <Field label="Resolution note" hint="What fixed it? Stored in the incident history and report.">{(fid) => <Textarea id={fid} value={note} onChange={(e) => setNote(e.target.value)} className="font-sans text-sm" />}</Field>
      </Modal>
      <ConfirmDialog open={confirmOpen} onClose={() => setConfirmOpen(false)} onConfirm={() => act.mutate({ action: "confirm" })} loading={act.isPending}
        title="Confirm root cause?" confirmLabel="Confirm" description={`Marks “${latest?.root_cause_label}” as verified (status: Confirmed by Admin).`} />
    </>
  );
}
