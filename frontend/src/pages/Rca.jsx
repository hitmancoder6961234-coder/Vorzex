import { useState } from "react";
import { Link, useNavigate, useParams } from "react-router-dom";
import {
  ArrowLeft, ArrowRight, BrainCircuit, CheckCircle2, Circle, FileText, GitBranch, Lightbulb, ListChecks, RefreshCw,
  ShieldCheck, Waypoints,
} from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtTime } from "../lib/format";
import TimeRange, { toParams } from "../components/TimeRange";
import {
  Badge, Button, Card, CardHeader, CodeBlock, ConfirmDialog, cx, DemoBadge, EmptyState, ErrorState, LoadingBlock,
  PageHeader, Pagination, Segmented, StatusBadge,
} from "../components/ui";

const CONF = [
  ["confirmed", "Cause verified with sufficient evidence — set only by an administrator"],
  ["probable", "Strong supporting evidence from at least two independent sources"],
  ["suspected", "Some supporting evidence"],
  ["unknown", "Insufficient evidence — the engine does not guess"],
];
const KIND_LABEL = { metric: "Metrics", log: "Logs", event: "Events & alerts", dependency: "Dependencies", probe: "Health probes",
  anomaly: "Anomalies", prediction: "Predictions", ml: "ML classification" };

function Detail({ id }) {
  const q = useApi(["investigation", id], `/api/investigations/${id}`);
  const { can } = useAuth();
  const isAdmin = can("incidents"); // owner, or an administrator the owner granted "incidents"
  const [confirm, setConfirm] = useState(false);
  const rerun = useAction(() => api.post(`/api/incidents/${q.data.incident_id}/investigate`), { success: "New investigation started — refresh in a few seconds", invalidate: ["investigations"] });
  const conf = useAction(() => api.post(`/api/incidents/${q.data.incident_id}/confirm`), { success: "Root cause confirmed", invalidate: [["investigation", id], "investigations", "incidents"], onSuccess: () => setConfirm(false) });
  if (q.isLoading) return <Card><LoadingBlock rows={8} /></Card>;
  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const d = q.data;
  const top = d.candidates?.[0];
  const byKind = d.evidence.reduce((m, e) => ((m[e.kind] ||= []).push(e), m), {});
  const maxScore = Math.max(1, ...(d.candidates || []).map((c) => c.score));
  return (
    <div className="space-y-4">
      <Card className="p-4 sm:p-5">
        <div className="flex flex-col gap-4 sm:flex-row sm:items-start sm:justify-between">
          <div className="min-w-0">
            <p className="text-xs text-muted">{d.code} · <Link to={`/incidents/${d.incident_id}`} className="text-accent hover:underline">{d.incident?.code}</Link> · {fmtTime(d.started_at)}</p>
            <h2 className="mt-1 text-lg font-semibold text-fg sm:text-xl">{d.root_cause_label || "Unknown root cause"}</h2>
            <div className="mt-2 flex flex-wrap items-center gap-2"><StatusBadge status={d.confidence} />{d.incident?.is_demo && <DemoBadge />}
              <Badge icon={BrainCircuit} tone={d.ml_used ? "info" : "neutral"}>{d.ml_used ? "ML supported" : "Rules & evidence only"}</Badge></div>
            <p className="mt-3 max-w-3xl text-sm text-muted">{d.summary}</p>
            <Link to={`/diagnosis/${d.id}`} className="mt-2 inline-flex text-sm font-medium text-accent hover:underline">Open the plain-language AI diagnosis →</Link>
          </div>
          {isAdmin && (
            <div className="flex shrink-0 flex-wrap gap-2">
              <Button icon={RefreshCw} loading={rerun.isPending} onClick={() => rerun.mutate()}>Re-run</Button>
              {d.root_cause && d.confidence !== "confirmed" && <Button variant="primary" icon={ShieldCheck} onClick={() => setConfirm(true)}>Confirm cause</Button>}
            </div>
          )}
        </div>
        {d.ml_note && <p className="mt-4 rounded-lg bg-surface-2 px-3 py-2 text-xs text-muted"><BrainCircuit className="mr-1.5 inline size-3.5" />{d.ml_note}</p>}
      </Card>

      <div className="grid gap-4 xl:grid-cols-[1fr_1.2fr]">
        <Card>
          <CardHeader title="Investigation process" icon={ListChecks} />
          <ol className="mt-3 space-y-0 px-4 pb-4 sm:px-5">
            {d.steps.map((s, i) => (
              <li key={s.name} className="relative flex gap-3 pb-4 last:pb-0">
                {i < d.steps.length - 1 && <span className="absolute left-[9px] top-5 h-full w-px bg-line" aria-hidden />}
                {s.status === "done" ? <CheckCircle2 className="relative z-10 size-[19px] shrink-0 bg-surface text-good" /> : <Circle className="relative z-10 size-[19px] shrink-0 bg-surface text-faint" />}
                <div className="min-w-0">
                  <p className="text-sm font-medium text-fg">{i + 1}. {s.name}</p>
                  <p className="text-xs text-muted">{s.detail || "pending"}</p>
                </div>
              </li>
            ))}
          </ol>
        </Card>

        <div className="space-y-4">
          <Card>
            <CardHeader title="Candidate causes" icon={GitBranch} subtitle="Every candidate references stored evidence; ML output alone cannot create a cause." />
            {!d.candidates?.length ? <EmptyState title="No cause had supporting evidence" /> : (
              <ul className="mt-3 space-y-3 px-4 pb-4 sm:px-5">
                {d.candidates.map((c) => (
                  <li key={c.cause}>
                    <div className="flex items-center justify-between gap-2 text-sm">
                      <span className={cx("font-medium", c === top ? "text-fg" : "text-muted")}>{c.label}</span>
                      <StatusBadge status={c.confidence} />
                    </div>
                    <div className="mt-1.5 flex items-center gap-2">
                      <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-surface-3"><div className="h-full rounded-full bg-accent" style={{ width: `${(c.score / maxScore) * 100}%` }} /></div>
                      <span className="w-14 text-right text-xs tabular text-muted">score {c.score}</span>
                    </div>
                    <p className="mt-1 text-xs text-faint">{c.evidence_ids.length} evidence records · {c.evidence_kinds.map((k) => KIND_LABEL[k] || k).join(", ")}</p>
                  </li>
                ))}
              </ul>
            )}
          </Card>
          <Card>
            <CardHeader title="Impact & dependencies" icon={Waypoints} />
            <div className="space-y-3 px-4 pb-4 pt-3 text-sm sm:px-5">
              <p><span className="text-muted">Investigate first: </span>{d.affected?.investigate_first?.join(", ") || "—"}</p>
              <p><span className="text-muted">Affected services: </span>{d.affected?.affected_services?.map((s) => s.name).join(", ") || "none identified"}</p>
              {d.affected?.propagation_paths?.length > 0 && (
                <div><p className="mb-1.5 text-xs text-muted">Propagation paths</p>
                  <ul className="space-y-1.5">{d.affected.propagation_paths.map((p, i) => (
                    <li key={i} className="flex flex-wrap items-center gap-1 text-xs">{p.map((n, j) => (
                      <span key={j} className="flex items-center gap-1"><Badge tone={j === 0 ? "crit" : "neutral"}>{n}</Badge>{j < p.length - 1 && <ArrowRight className="size-3 text-faint" />}</span>))}</li>))}
                  </ul></div>
              )}
            </div>
          </Card>
        </div>
      </div>

      <Card>
        <CardHeader title="Evidence" icon={FileText} subtitle={`${d.evidence.length} records collected`} />
        <div className="space-y-5 px-4 pb-5 pt-3 sm:px-5">
          {Object.entries(byKind).map(([kind, items]) => (
            <div key={kind}>
              <p className="mb-2 text-xs font-semibold uppercase tracking-wider text-faint">{KIND_LABEL[kind] || kind}</p>
              <ul className="space-y-2">
                {items.map((e) => (
                  <li key={e.id} className={cx("rounded-lg border px-3 py-2 text-sm", top?.evidence_ids.includes(e.id) ? "border-accent/40 bg-accent-soft/50" : "border-line")}>
                    <div className="flex items-start justify-between gap-3">
                      <span className="text-fg">{e.summary}</span>
                      <span className="shrink-0 text-xs text-faint">#{e.id}</span>
                    </div>
                    {e.data?.examples && (
                      <details className="mt-1.5"><summary className="cursor-pointer text-xs text-accent">Show log lines</summary>
                        <CodeBlock className="mt-2" value={e.data.examples.map((x) => `${x.ts}  [${x.source}]  ${x.message}`).join("\n")} /></details>
                    )}
                  </li>
                ))}
              </ul>
            </div>
          ))}
        </div>
      </Card>

      {d.recommendations?.length > 0 && (
        <Card>
          <CardHeader title="Recommendations (advisory)" icon={Lightbulb} action={<Link to="/recommendations" className="text-xs font-medium text-accent hover:underline">Review</Link>} />
          <ul className="mt-3 divide-y divide-line">
            {d.recommendations.map((r) => (
              <li key={r.id} className="px-4 py-3 sm:px-5"><div className="flex items-center justify-between gap-2"><p className="text-sm font-medium">{r.issue}</p><StatusBadge status={r.approval} /></div>
                <p className="mt-1 text-sm text-muted">{r.action}</p></li>
            ))}
          </ul>
        </Card>
      )}
      <ConfirmDialog open={confirm} onClose={() => setConfirm(false)} onConfirm={() => conf.mutate()} loading={conf.isPending}
        title="Confirm root cause?" confirmLabel="Confirm cause"
        description={`You confirm that “${d.root_cause_label}” is the verified cause of ${d.incident?.code}. The incident status becomes “Confirmed by Admin”.`} />
    </div>
  );
}

export default function Rca() {
  const { id } = useParams();
  const nav = useNavigate();
  const [range, setRange] = useState({ range: "7d" });
  const [conf, setConf] = useState("");
  const [page, setPage] = useState(1);
  const q = useApi(["investigations", range, conf, page], `/api/investigations${qs({ ...toParams(range), confidence: conf, page, size: 15 })}`);

  const list = (
    <Card className="overflow-hidden">
      <div className="border-b border-line p-3"><Segmented size="sm" value={conf} onChange={(v) => { setConf(v); setPage(1); }}
        options={[{ value: "", label: "All" }, { value: "probable", label: "Probable" }, { value: "suspected", label: "Suspected" }, { value: "unknown", label: "Unknown" }, { value: "confirmed", label: "Confirmed" }]} /></div>
      {q.isLoading ? <LoadingBlock /> : q.isError ? <ErrorState error={q.error} onRetry={q.refetch} /> : !q.data.items.length ? (
        <EmptyState icon={GitBranch} title="No investigations" description="Investigations start automatically for important alerts and critical events." />
      ) : (
        <ul className="divide-y divide-line">
          {q.data.items.map((i) => (
            <li key={i.id}>
              <button type="button" onClick={() => nav(`/rca/${i.id}`)} className={cx("w-full px-4 py-3 text-left transition hover:bg-surface-2", String(i.id) === id && "bg-accent-soft/60")}>
                <div className="flex items-center justify-between gap-2"><span className="truncate text-sm font-medium text-fg">{i.root_cause_label || "Unknown"}</span><StatusBadge status={i.confidence} /></div>
                <p className="mt-0.5 truncate text-xs text-muted">{i.incident_code} · {i.server_name || "—"} · {fmtTime(i.started_at)}</p>
                <p className="mt-0.5 truncate text-xs text-faint">{i.incident_title}</p>
              </button>
            </li>
          ))}
        </ul>
      )}
      <Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} />
    </Card>
  );

  return (
    <>
      <PageHeader title="Root Cause Analysis" description="Hybrid, evidence-based investigation: rules, metric correlation, logs, events, dependencies and (when available) ML classification."
        actions={!id && <TimeRange value={range} onChange={setRange} options={[{ value: "24h", label: "24h" }, { value: "7d", label: "7d" }]} />} />
      {!id && (
        <Card className="mb-4 overflow-hidden">
          <div className="grid divide-y divide-line sm:grid-cols-4 sm:divide-x sm:divide-y-0">
            {CONF.map(([k, t]) => <div key={k} className="p-3 sm:p-4"><StatusBadge status={k} /><p className="mt-1.5 text-xs text-muted">{t}</p></div>)}
          </div>
        </Card>
      )}
      {id ? (
        <div className="grid gap-4 xl:grid-cols-[340px_1fr]">
          <div className="hidden xl:block">{list}</div>
          <div>
            <Link to="/rca" className="mb-3 inline-flex items-center gap-1 text-xs font-medium text-muted hover:text-fg xl:hidden"><ArrowLeft className="size-3.5" />All investigations</Link>
            <Detail id={id} />
          </div>
        </div>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[400px_1fr]">
          {list}
          <Card className="hidden xl:block"><EmptyState icon={GitBranch} title="Select an investigation" description="Choose an investigation to see its steps, evidence and candidate causes." className="py-24" /></Card>
        </div>
      )}
    </>
  );
}
