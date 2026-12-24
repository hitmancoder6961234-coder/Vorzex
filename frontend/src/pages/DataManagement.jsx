import { useEffect, useState } from "react";
import { Database, Download, Eraser, FlaskConical, HardDrive, Trash2 } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import BackupsCard from "../components/BackupsCard";
import { fmtBytes, fmtNum, timeAgo, titleCase } from "../lib/format";
import {
  Button, Callout, Card, CardHeader, ConfirmDialog, DemoBadge, Field, Input, LoadingBlock, Meter, PageHeader, StatCard,
} from "../components/ui";

export default function DataManagement() {
  const { can } = useAuth();
  const isAdmin = can("data"); // owner, or an administrator the owner granted "data"
  const q = useApi("data", "/api/data");
  const [r, setR] = useState(null);
  const [confirm, setConfirm] = useState(null);
  useEffect(() => { if (q.data && !r) setR(q.data.retention); }, [q.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const inv = ["data", "dashboard", "servers"];
  const save = useAction((b) => api.put("/api/data/retention", b), { success: "Retention saved", invalidate: inv });
  const cleanup = useAction(() => api.post("/api/data/cleanup"), { success: (d) => `Cleanup removed ${Object.values(d).reduce((a, b) => a + b, 0)} rows`, invalidate: inv, onSuccess: () => setConfirm(null) });
  const seed = useAction(() => api.post("/api/data/demo"), { success: (d) => d.message || "Demo data loaded", invalidate: inv, onSuccess: () => setConfirm(null) });
  const purge = useAction(() => api.del("/api/data/demo"), { success: "Demo data removed", invalidate: inv, onSuccess: () => setConfirm(null) });
  const d = q.data;
  const st = d?.storage;
  return (
    <>
      <PageHeader title="Data Management" description="Backups, retention policies, cleanup, database size, storage and demonstration data." />
      {q.isLoading ? <Card><LoadingBlock /></Card> : <>
        <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
          <StatCard label="Database size" icon={Database} value={fmtBytes(d.database_bytes)} />
          <StatCard label="Incident reports" icon={HardDrive} value={fmtBytes(d.reports_bytes)} sub="alert-reports folder" />
          <StatCard label="Telemetry samples" value={fmtNum(d.tables.metric_samples)} sub="metric_samples rows" />
          <StatCard label="Last cleanup" icon={Eraser} value={<span className="text-lg">{timeAgo(d.last_cleanup?.last_run)}</span>} sub="runs daily at 03:17 UTC" />
        </div>
        <div className="mt-4 grid gap-4 lg:grid-cols-2">
          {isAdmin && <BackupsCard />}
          <Card>
            <CardHeader title="Retention policy" subtitle="Older data is removed by the daily cleanup. Open incidents are never deleted." />
            {r && (
              <div className="grid gap-4 px-4 pb-5 pt-4 sm:grid-cols-2 sm:px-5">
                {[["retention_telemetry_days", "Telemetry (days)"], ["retention_incident_days", "Resolved incidents (days)"], ["retention_logs_days", "Ingested logs (days)"], ["retention_api_logs_days", "ML API logs (days)"]].map(([k, l]) => (
                  <Field key={k} label={l}>{(id) => <Input id={id} type="number" min={1} value={r[k]} disabled={!isAdmin} onChange={(e) => setR({ ...r, [k]: Number(e.target.value) })} />}</Field>
                ))}
                {isAdmin && <div className="flex flex-wrap gap-2 sm:col-span-2">
                  <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(r)}>Save retention</Button>
                  <Button icon={Eraser} onClick={() => setConfirm("cleanup")}>Run cleanup now</Button>
                </div>}
              </div>
            )}
          </Card>
          <Card>
            <CardHeader title="Storage utilisation" />
            <div className="space-y-4 px-4 pb-5 pt-4 sm:px-5">
              {st && <Meter label="Volume holding reports" value={(st.used / st.total) * 100} sub={`${fmtBytes(st.used)} / ${fmtBytes(st.total)}`} />}
              <dl className="grid grid-cols-2 gap-x-6 gap-y-2 text-sm">
                {Object.entries(d.tables).map(([k, v]) => <div key={k} className="flex justify-between border-b border-line py-1.5"><dt className="text-muted">{titleCase(k)}</dt><dd className="tabular">{fmtNum(v)}</dd></div>)}
              </dl>
            </div>
          </Card>
          <Card>
            <CardHeader title="Training export for the ML laptop" icon={Download} />
            <div className="px-4 pb-5 pt-3 text-sm text-muted sm:px-5">
              <p>CSV of real (non-demo) telemetry with ground-truth labels from recorded experiments (<span className="font-mono text-xs">in_experiment</span>) and critical incidents within 60 minutes (<span className="font-mono text-xs">failure_within_horizon</span>). Feed it to <span className="font-mono text-xs">train/train_anomaly.py</span> and <span className="font-mono text-xs">train/train_failure.py</span>.</p>
              {isAdmin && <div className="mt-3 flex flex-wrap gap-2">
                <a href="/api/data/export/telemetry.csv?range=7d"><Button icon={Download}>Last 7 days</Button></a>
                <a href="/api/data/export/telemetry.csv?range=30d"><Button icon={Download}>Last 30 days</Button></a>
              </div>}
            </div>
          </Card>
          <Card>
            <CardHeader title={<span className="flex items-center gap-2">Demonstration data <DemoBadge /></span>} icon={FlaskConical} />
            <div className="px-4 pb-5 pt-3 sm:px-5">
              <Callout tone="demo">Generates three demo servers with 7 days of synthetic telemetry, two injected scenarios (memory leak, database connection saturation) and runs the real detection, alerting and investigation pipeline over it. Everything is tagged DEMO DATA and is excluded from ML training exports.</Callout>
              {isAdmin && <div className="mt-3 flex flex-wrap gap-2">
                {!d.demo_present ? <Button variant="primary" icon={FlaskConical} onClick={() => setConfirm("seed")}>Load demo data</Button>
                  : <Button variant="danger-outline" icon={Trash2} onClick={() => setConfirm("purge")}>Remove demo data</Button>}
              </div>}
            </div>
          </Card>
        </div>
      </>}
      <ConfirmDialog open={confirm === "cleanup"} onClose={() => setConfirm(null)} onConfirm={() => cleanup.mutate()} loading={cleanup.isPending} title="Run cleanup now?" description="Deletes data older than the retention periods. Open incidents are kept." confirmLabel="Run cleanup" danger />
      <ConfirmDialog open={confirm === "seed"} onClose={() => setConfirm(null)} onConfirm={() => seed.mutate()} loading={seed.isPending} title="Load demonstration data?" description="Takes ~10 seconds. All generated items are labelled DEMO DATA." confirmLabel="Load demo data" />
      <ConfirmDialog open={confirm === "purge"} onClose={() => setConfirm(null)} onConfirm={() => purge.mutate()} loading={purge.isPending} title="Remove all demonstration data?" description="Real servers and their data are not affected." confirmLabel="Remove" danger />
    </>
  );
}
