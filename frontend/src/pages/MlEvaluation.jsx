import { useState } from "react";
import { FlaskConical, Plus, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { CAUSE_LABEL, fmtBytes, fmtMinutes, fmtMs, fmtNum, fmtPct, fmtTime, titleCase } from "../lib/format";
import DataTable from "../components/DataTable";
import {
  Button, Callout, Card, CardHeader, CodeBlock, ConfirmDialog, EmptyState, ErrorState, Field, IconButton, Input, LoadingBlock,
  Modal, PageHeader, Select, Textarea,
} from "../components/ui";

const pct = (v) => (v == null ? "—" : fmtPct(v * 100, 1));

function MetricGrid({ title, data, fields }) {
  return (
    <Card>
      <CardHeader title={title} />
      <div className="px-4 pb-5 pt-3 sm:px-5">
        {data?.measured === false ? <p className="rounded-lg bg-surface-2 px-3 py-2.5 text-sm text-muted">Not measured — {data.reason}</p> : (
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {fields.map(([k, label, f = pct]) => (
              <div key={k} className="rounded-lg border border-line p-3"><dt className="text-xs text-muted">{label}</dt><dd className="mt-1 text-lg font-semibold tabular">{data?.[k] == null ? "—" : f(data[k])}</dd></div>
            ))}
          </dl>
        )}
      </div>
    </Card>
  );
}

const KINDS = ["cpu_stress", "memory_pressure", "disk_exhaustion", "db_connection_saturation", "app_degradation", "network_interruption", "other"];

export default function MlEvaluation() {
  const { can } = useAuth();
  const isAdmin = can("ml"); // owner, or an administrator the owner granted "ml"
  const q = useApi("evaluation", "/api/evaluation");
  const exps = useApi("experiments", "/api/experiments");
  const servers = useApi("servers", "/api/servers");
  const [open, setOpen] = useState(false);
  const [del, setDel] = useState(null);
  const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [f, setF] = useState({ name: "", kind: "cpu_stress", server_id: "", started_at: local(new Date(Date.now() - 3600000)), ended_at: local(new Date()), expected_cause: "cpu_saturation", notes: "" });
  const add = useAction((b) => api.post("/api/experiments", b), { success: "Experiment recorded", invalidate: ["experiments", "evaluation"], onSuccess: () => setOpen(false) });
  const rm = useAction((id) => api.del(`/api/experiments/${id}`), { success: "Experiment deleted", invalidate: ["experiments", "evaluation"], onSuccess: () => setDel(null) });
  const d = q.data;
  return (
    <>
      <PageHeader title="Model Evaluation" description="Only metrics that have actually been measured are shown. Ground truth comes from controlled experiments you record below."
        actions={isAdmin && <Button variant="primary" icon={Plus} onClick={() => setOpen(true)}>Record experiment</Button>} />
      <Callout className="mb-4" title="How evaluation works">
        Run a controlled experiment (see <span className="font-mono">experiments/</span> in the repository, e.g. a Docker CPU-stress container), then record its server and start/end time here.
        Samples inside the window are positives; detections outside it count as false positives.
      </Callout>
      {q.isLoading ? <Card><LoadingBlock rows={6} /></Card> : q.isError ? <ErrorState error={q.error} onRetry={q.refetch} /> : (
        <div className="space-y-4">
          <div className="grid gap-4 xl:grid-cols-2">
            <MetricGrid title="Anomaly detection — robust baseline (sample level)" data={d.anomaly_detection.measured === false ? d.anomaly_detection : d.anomaly_detection.baseline}
              fields={[["precision", "Precision"], ["recall", "Recall"], ["f1", "F1 score"], ["false_positive_rate", "False-positive rate"]]} />
            <MetricGrid title="Anomaly detection — ML Isolation Forest (sample level)" data={d.anomaly_detection.measured === false ? d.anomaly_detection : d.anomaly_detection.ml}
              fields={[["precision", "Precision"], ["recall", "Recall"], ["f1", "F1 score"], ["false_positive_rate", "False-positive rate"]]} />
            <MetricGrid title="Failure prediction (experiment level)" data={d.failure_prediction}
              fields={[["precision", "Precision"], ["recall", "Recall"], ["f1", "F1 score"], ["avg_lead_time_minutes", "Avg. lead time", fmtMinutes]]} />
            <MetricGrid title="Root cause analysis" data={d.root_cause}
              fields={[["root_cause_accuracy", "Root cause accuracy"], ["evidence_completeness", "Evidence completeness"], ["investigations", "Investigations", (v) => v]]} />
            <MetricGrid title="Impact analysis" data={d.impact_analysis} fields={[]} />
            <MetricGrid title="ML API performance (7 days)" data={d.api.measured ? d.api : { measured: false, reason: "No ML API requests recorded" }}
              fields={[["avg_ms", "Avg. response", fmtMs], ["p95_ms", "p95 response", fmtMs], ["requests", "Requests", (v) => fmtNum(v)], ["success_rate", "Success rate", (v) => fmtPct(v)]]} />
          </div>
          <Card>
            <CardHeader title="Monitoring overhead (measured now)" />
            <dl className="grid grid-cols-2 gap-3 px-4 pb-5 pt-3 sm:grid-cols-3 sm:px-5 lg:grid-cols-6">
              {[["Backend CPU", fmtPct(d.overhead.backend_cpu_pct)], ["Backend RAM", fmtBytes(d.overhead.backend_rss_bytes)], ["Database size", fmtBytes(d.overhead.database_bytes)],
                ["Report storage", fmtBytes(d.overhead.reports_bytes)], ["Prometheus TSDB", fmtBytes(d.overhead.prometheus_tsdb_bytes)],
                ["Telemetry rows / 24 h", fmtNum(d.overhead.telemetry_rows_last_24h)]].map(([k, v]) => (
                <div key={k} className="rounded-lg border border-line p-3"><dt className="text-xs text-muted">{k}</dt><dd className="mt-1 text-base font-semibold tabular">{v}</dd></div>
              ))}
            </dl>
          </Card>
          {d.ml_training_metrics && <Card><CardHeader title="Training metrics reported by the ML service" /><div className="px-4 pb-5 pt-3 sm:px-5"><CodeBlock value={d.ml_training_metrics} /></div></Card>}
          <Card>
            <CardHeader title="Recorded experiments (ground truth)" icon={FlaskConical} />
            <div className="mt-3">
              {!exps.data?.length ? <EmptyState title="No experiments recorded" description="Record a controlled experiment to enable precision/recall measurement." /> : (
                <DataTable rows={exps.data} columns={[
                  { key: "name", header: "Experiment", mobile: "title", render: (e) => <span className="font-medium">{e.name}</span> },
                  { key: "kind", header: "Type", render: (e) => titleCase(e.kind) },
                  { key: "server", header: "Server", render: (e) => e.server_name },
                  { key: "window", header: "Window", render: (e) => <span className="text-xs tabular">{fmtTime(e.started_at)} → {fmtTime(e.ended_at)}</span> },
                  { key: "cause", header: "Expected cause", render: (e) => CAUSE_LABEL[e.expected_cause] || "—" },
                  ...(isAdmin ? [{ key: "x", header: <span className="sr-only">Delete</span>, align: "right", render: (e) => <IconButton label="Delete experiment" icon={Trash2} onClick={() => setDel(e)} /> }] : []),
                ]} />
              )}
            </div>
          </Card>
        </div>
      )}
      <Modal open={open} onClose={() => setOpen(false)} title="Record controlled experiment" size="lg"
        footer={<><Button onClick={() => setOpen(false)}>Cancel</Button><Button variant="primary" loading={add.isPending}
          disabled={!f.name || !f.server_id || f.started_at >= f.ended_at}
          onClick={() => add.mutate({ ...f, server_id: Number(f.server_id), started_at: new Date(f.started_at).toISOString(), ended_at: new Date(f.ended_at).toISOString() })}>Save</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Name" required>{(id) => <Input id={id} value={f.name} onChange={(e) => setF({ ...f, name: e.target.value })} placeholder="stress-ng 4 workers 10 min" />}</Field>
          <Field label="Type">{(id) => <Select id={id} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} options={KINDS.map((k) => ({ value: k, label: titleCase(k) }))} />}</Field>
          <Field label="Server" required>{(id) => <Select id={id} value={f.server_id} onChange={(e) => setF({ ...f, server_id: e.target.value })} options={[{ value: "", label: "Select…" }, ...(servers.data || []).filter((s) => !s.is_demo).map((s) => ({ value: s.id, label: s.name }))]} />}</Field>
          <Field label="Expected root cause">{(id) => <Select id={id} value={f.expected_cause} onChange={(e) => setF({ ...f, expected_cause: e.target.value })} options={[{ value: "", label: "— none —" }, ...Object.entries(CAUSE_LABEL).map(([v, l]) => ({ value: v, label: l }))]} />}</Field>
          <Field label="Started">{(id) => <Input id={id} type="datetime-local" value={f.started_at} onChange={(e) => setF({ ...f, started_at: e.target.value })} />}</Field>
          <Field label="Ended">{(id) => <Input id={id} type="datetime-local" value={f.ended_at} onChange={(e) => setF({ ...f, ended_at: e.target.value })} />}</Field>
          <Field label="Notes" className="sm:col-span-2">{(id) => <Textarea id={id} value={f.notes} onChange={(e) => setF({ ...f, notes: e.target.value })} className="font-sans text-sm" />}</Field>
        </div>
      </Modal>
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger onConfirm={() => rm.mutate(del.id)} loading={rm.isPending} title={`Delete experiment “${del?.name}”?`} confirmLabel="Delete" />
    </>
  );
}
