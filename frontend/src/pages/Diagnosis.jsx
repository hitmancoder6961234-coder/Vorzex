import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  AlertTriangle, ArrowLeft, Bot, CheckCircle2, CircleHelp, Cpu, Eye, FileText, Lightbulb, ListChecks, RefreshCw, Search,
  Sparkles, TrendingUp,
} from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtTime, timeAgo, titleCase } from "../lib/format";
import ServerMetrics from "../components/ServerMetrics";
import {
  Badge, Button, Callout, Card, CardHeader, cx, DemoBadge, EmptyState, ErrorState, LoadingBlock, PageHeader, Pagination,
  Segmented, Select, SeverityBadge, StatCard, StatusBadge,
} from "../components/ui";

const STATUS_FILTER = [
  { value: "", label: "All" }, { value: "investigating", label: "Investigating" }, { value: "identified", label: "Identified" },
  { value: "unconfirmed", label: "Unconfirmed" }, { value: "monitoring", label: "Monitoring" }, { value: "resolved", label: "Resolved" },
];
const SEVERITIES = ["critical", "high", "medium", "low", "info"];
const KIND_LABEL = { metric: "Metric", event: "Event", log: "Log", probe: "Health check", process: "Process", dependency: "Dependency", anomaly: "Anomaly" };

/* ------------------------------------------------------------------ overview */
export default function Diagnosis() {
  const { id } = useParams();
  return id ? <DiagnosisDetail id={id} /> : <DiagnosisList />;
}

function DiagnosisList() {
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const q = useApi(["analysis", status, page], `/api/analysis?status=${status}&page=${page}`, { refetchInterval: 30000 });
  const nav = useNavigate();
  const s = q.data?.summary;
  return (
    <>
      <PageHeader title="AI Diagnosis" description="What happened, why it probably happened, and what to do — built only from evidence Vorzex collected. Read-only: nothing is changed on your servers." />
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-5">
        <StatCard label="Open anomalies" icon={AlertTriangle} value={s?.open_anomalies ?? "—"} loading={q.isLoading} onClick={() => nav("/anomalies")} />
        <StatCard label="Investigating" icon={Search} tone="info" value={s?.investigating ?? "—"} loading={q.isLoading} onClick={() => setStatus("investigating")} />
        <StatCard label="Likely cause identified" icon={CheckCircle2} tone="good" value={s?.identified ?? "—"} loading={q.isLoading} onClick={() => setStatus("identified")} />
        <StatCard label="Unconfirmed" icon={CircleHelp} value={s?.unconfirmed ?? "—"} loading={q.isLoading} onClick={() => setStatus("unconfirmed")} />
        <StatCard label="Resolved" icon={ListChecks} value={s?.resolved ?? "—"} sub={s ? `${s.monitoring} being monitored` : ""} loading={q.isLoading} onClick={() => setStatus("resolved")} />
      </div>
      {s && s.total > 0 && (
        <Card className="mt-4 p-4 sm:p-5">
          <p className="mb-2 text-xs font-medium text-muted">Severity of diagnosed problems</p>
          <div className="flex h-3 overflow-hidden rounded-full bg-surface-3" role="img" aria-label={SEVERITIES.map((k) => `${k} ${s.by_severity[k] || 0}`).join(", ")}>
            {SEVERITIES.map((k) => (s.by_severity[k] ? <div key={k} className={cx("h-full", { critical: "bg-crit", high: "bg-crit/70", medium: "bg-warn", low: "bg-accent/60", info: "bg-faint" }[k])} style={{ width: `${(100 * s.by_severity[k]) / s.total}%` }} /> : null))}
          </div>
          <div className="mt-2 flex flex-wrap gap-3 text-xs text-muted">{SEVERITIES.map((k) => <span key={k}>{titleCase(k)}: <b className="text-fg">{s.by_severity[k] || 0}</b></span>)}</div>
        </Card>
      )}
      {q.data?.explainer && (
        <Callout className="mt-4" tone="neutral" icon={Bot}>
          Explanations are written by the <b>{q.data.explainer.label}</b>: every sentence comes from stored evidence, and what is not known is listed as unknown. An AI language model can be plugged in later; it would only rephrase the same evidence.
        </Callout>
      )}
      <Card className="mt-4">
        <div className="flex flex-wrap items-center justify-between gap-3 border-b border-line p-3 sm:px-5">
          <p className="text-sm font-medium text-fg">Recent investigations</p>
          <Segmented size="sm" value={status} onChange={(v) => { setStatus(v); setPage(1); }} options={STATUS_FILTER} className="max-w-full overflow-x-auto" />
        </div>
        {q.isLoading ? <LoadingBlock /> : q.isError ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data.items.length ? (
          <EmptyState icon={Sparkles} title="No diagnoses yet" description="When Vorzex opens an incident it investigates automatically, and the diagnosis appears here." />
        ) : (
          <ul className="divide-y divide-line">
            {q.data.items.map((d) => (
              <li key={d.id}>
                <Link to={`/diagnosis/${d.id}`} className="flex flex-col gap-1.5 px-4 py-3 hover:bg-surface-2 sm:px-5">
                  <div className="flex flex-wrap items-center gap-2">
                    <span className="font-mono text-xs text-faint">{d.code}</span>
                    {d.incident && <SeverityBadge severity={d.incident.severity} />}
                    <StatusBadge status={d.diagnosis_status} />
                    {d.incident?.is_demo && <DemoBadge />}
                    <span className="ml-auto text-xs text-muted">{timeAgo(d.started_at)}</span>
                  </div>
                  <p className="text-sm font-medium text-fg">{d.incident?.title || d.root_cause_label}</p>
                  <p className="line-clamp-2 text-xs leading-relaxed text-muted">{d.narrative || d.summary}</p>
                  <p className="text-2xs text-faint">{d.server?.name || "—"} · Most likely: <b className="text-muted">{d.root_cause_label || "Unknown"}</b>{d.unknowns ? ` · ${d.unknowns} missing piece(s) of evidence` : ""}</p>
                </Link>
              </li>
            ))}
          </ul>
        )}
        {q.data && q.data.pages > 1 && <Pagination page={q.data.page} pages={q.data.pages} total={q.data.total} onPage={setPage} />}
      </Card>
    </>
  );
}

/* ------------------------------------------------------------------ detail */
function Section({ icon, title, subtitle, children, className }) {
  return (
    <Card className={className}>
      <CardHeader icon={icon} title={title} subtitle={subtitle} />
      <div className="px-4 pb-5 pt-3 sm:px-5">{children}</div>
    </Card>
  );
}

function DiagnosisDetail({ id }) {
  const q = useApi(["analysis-detail", id], `/api/analysis/${id}`, { refetchInterval: (query) => (query.state.data?.status === "completed" ? false : 4000) });
  const { can } = useAuth();
  const canEdit = can("incidents");
  const setStatus = useAction((status) => api.patch(`/api/analysis/${id}/status`, { status }), { success: "Status updated", invalidate: [["analysis-detail", id], "analysis"] });
  const rerun = useAction(() => api.post("/api/analysis/analyze", { incident_id: q.data.incident.id }), { success: "A new investigation started - it appears in the list in a few seconds", invalidate: ["analysis"] });
  if (q.isLoading) return <Card><LoadingBlock rows={8} /></Card>;
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  const g = d.diagnosis || {};
  const top = g.most_likely_cause;
  const detected = g.detected_at ? new Date(g.detected_at) : null;
  const range = detected ? { start: new Date(detected.getTime() - 3 * 3600e3).toISOString(), end: new Date(Math.min(Date.now(), detected.getTime() + 3600e3)).toISOString() } : { range: "6h" };
  return (
    <>
      <Link to="/diagnosis" className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg"><ArrowLeft className="size-3.5" />AI Diagnosis</Link>
      <PageHeader title={<span className="flex flex-wrap items-center gap-2">{g.title || d.root_cause_label} <StatusBadge status={d.diagnosis_status} /></span>}
        description={[d.code, g.server?.name, detected && `detected ${fmtTime(g.detected_at)}`].filter(Boolean).join(" · ")}
        actions={<>
          {d.incident && <Link to={`/incidents/${d.incident.id}`}><Button icon={FileText}>Incident {d.incident.code}</Button></Link>}
          {canEdit && d.incident && <Button icon={RefreshCw} loading={rerun.isPending} onClick={() => rerun.mutate()}>Analyse again</Button>}
          {canEdit && <Select aria-label="Diagnosis status" value={d.diagnosis_status} onChange={(e) => setStatus.mutate(e.target.value)}
            options={STATUS_FILTER.slice(1)} className="w-40" />}
        </>} />
      {d.status !== "completed" ? <Callout tone="info" title="Investigation running">Collecting evidence… this page updates by itself.</Callout> : <>
        <div className="mb-4 rounded-xl border border-accent/30 bg-accent-soft p-4 sm:p-5">
          <p className="mb-1 flex items-center gap-2 text-xs font-semibold uppercase tracking-wide text-accent"><Sparkles className="size-4" aria-hidden />Summary</p>
          <p className="text-sm leading-relaxed text-fg">{g.narrative}</p>
          <div className="mt-3 flex flex-wrap gap-2">{d.incident && <SeverityBadge severity={g.severity} />}<Badge tone="neutral">Read-only diagnosis — no automatic changes</Badge></div>
        </div>
        <div className="grid gap-4 lg:grid-cols-2">
          <Section icon={Lightbulb} title="Most likely cause" subtitle="An inference from the evidence, not a confirmed fact">
            {!top ? <p className="text-sm text-muted">Not determined — the evidence is not strong enough yet. See “What is not known”.</p> : <>
              <p className="text-base font-semibold text-fg">{top.label}</p>
              <p className="mt-1 text-xs text-muted">Confidence: <b className="text-fg">{top.confidence_text}</b></p>
              <ul className="mt-3 space-y-1.5">{top.supporting.map((t, i) => <li key={i} className="flex gap-2 text-sm text-fg"><CheckCircle2 className="mt-0.5 size-4 shrink-0 text-good-fg" aria-hidden />{t}</li>)}</ul>
              {g.impact && <p className="mt-3 rounded-lg bg-surface-2 p-2.5 text-xs text-muted"><b className="text-fg">If it continues: </b>{g.impact}</p>}
            </>}
          </Section>
          <Section icon={ListChecks} title="Recommended actions" subtitle="Advice only — Vorzex never changes the server itself">
            <ol className="space-y-3">{(g.actions || []).map((a, i) => (
              <li key={i} className="flex gap-3">
                <span className={cx("flex size-6 shrink-0 items-center justify-center rounded-full text-xs font-semibold text-white", a.priority === "high" ? "bg-crit" : "bg-warn")}>{i + 1}</span>
                <div className="min-w-0 text-sm"><p className="font-medium text-fg">{a.for}</p><p className="mt-0.5 text-muted">{a.action}</p>{a.risk && <p className="mt-1 text-xs text-faint">Risk: {a.risk}</p>}</div>
              </li>))}</ol>
          </Section>
          <Section icon={Eye} title="What Vorzex observed" subtitle="Measured facts">
            {!g.observations?.length ? <p className="text-sm text-muted">No observations recorded.</p> : (
              <ul className="space-y-2">{g.observations.map((o, i) => (
                <li key={i} className="flex gap-2 text-sm"><Badge tone="neutral" className="mt-0.5 shrink-0">{KIND_LABEL[o.kind] || titleCase(o.kind)}</Badge><span className="min-w-0 text-fg">{o.text}</span></li>))}</ul>)}
          </Section>
          <Section icon={CircleHelp} title="Other possible causes and unknowns">
            {g.alternatives?.length > 0 && <ul className="mb-4 space-y-2">{g.alternatives.map((a) => (
              <li key={a.cause} className="text-sm"><span className="font-medium text-fg">{a.label}</span> <StatusBadge status={a.confidence} />
                {a.supporting[0] && <p className="mt-0.5 text-xs text-muted">{a.supporting[0]}</p>}</li>))}</ul>}
            {g.predictions?.length > 0 && <div className="mb-4"><p className="mb-1 flex items-center gap-1.5 text-xs font-medium text-muted"><TrendingUp className="size-3.5" />Predictions at the time</p>
              <ul className="space-y-1 text-sm text-fg">{g.predictions.map((p, i) => <li key={i}>{p.text}</li>)}</ul></div>}
            <p className="mb-1 text-xs font-medium text-muted">What is not known (would make this diagnosis stronger)</p>
            {!g.unknowns?.length ? <p className="text-sm text-muted">Nothing important is missing.</p> : (
              <ul className="space-y-1.5">{g.unknowns.map((u) => <li key={u.what} className="text-sm"><b className="text-fg">{u.what}</b> <span className="text-muted">— {u.how}</span></li>)}</ul>)}
          </Section>
        </div>
        {g.server && (
          <Card className="mt-4 p-4 sm:p-5">
            <p className="mb-3 flex items-center gap-2 text-sm font-medium text-fg"><Cpu className="size-4 text-muted" />Metrics around the problem — {g.server.name}</p>
            <ServerMetrics serverId={g.server.id} range={range} />
          </Card>
        )}
        <Section className="mt-4" icon={FileText} title="Timeline" subtitle="Events around the problem, oldest first. Things happening at the same time are not proof that one caused the other.">
          {!g.timeline?.length ? <p className="text-sm text-muted">No events recorded.</p> : (
            <ol className="relative space-y-3 border-l border-line pl-5">{g.timeline.map((t, i) => (
              <li key={i} className="relative">
                <span className={cx("absolute -left-[25px] top-1 size-2.5 rounded-full ring-4 ring-surface", { alert: "bg-crit", process: "bg-warn", analysis: "bg-accent", log: "bg-warn" }[t.kind] || "bg-faint")} aria-hidden />
                <p className="text-xs text-muted tabular">{fmtTime(t.ts)} · {titleCase(t.kind)}</p>
                <p className="text-sm text-fg">{t.text}</p>
              </li>))}</ol>)}
        </Section>
        <p className="mt-4 text-xs text-faint">{g.explainer?.label} · {d.ml_note}</p>
      </>}
    </>
  );
}
