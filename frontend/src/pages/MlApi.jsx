import { useEffect, useState } from "react";
import { Activity, KeyRound, Link2, Link2Off, Plug, RefreshCw, ShieldCheck } from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtMs, fmtPct, fmtTime, timeAgo } from "../lib/format";
import DataTable from "../components/DataTable";
import {
  Badge, Button, Callout, Card, CardHeader, EmptyState, Field, Input, KeyValue, LoadingBlock, PageHeader, Pagination,
  QueryState, Segmented, StatCard, StatusBadge,
} from "../components/ui";

export default function MlApi() {
  const { can } = useAuth();
  const isAdmin = can("ml"); // owner, or an administrator the owner granted "ml"
  const cfg = useApi("ml-config", "/api/ml/config", { refetchInterval: 15000 });
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [page, setPage] = useState(1);
  const [src, setSrc] = useState("");
  const logs = useApi(["ml-logs", page, src], `/api/ml/logs${qs({ page, size: 15, source: src })}`, { refetchInterval: 30000 });
  const jobs = useApi("ml-jobs", "/api/ml/jobs", { refetchInterval: 30000 });
  useEffect(() => { if (cfg.data && !url) setUrl(cfg.data.base_url || ""); }, [cfg.data]); // eslint-disable-line react-hooks/exhaustive-deps
  const inv = ["ml-config", "ml-logs", "ml-models", "dashboard"];
  const save = useAction((b) => api.put("/api/ml/config", b), { success: "ML API configuration saved", invalidate: inv, onSuccess: () => setKey("") });
  const connect = useAction(() => api.post("/api/ml/connect"), { success: (d) => (d.status === "online" ? "Connected — ML service online" : `Connect attempted: ${d.status}`), invalidate: inv });
  const disconnect = useAction(() => api.post("/api/ml/disconnect"), { success: "Disconnected — monitoring continues without ML", invalidate: inv });
  const check = useAction(() => api.post("/api/ml/check"), { success: (d) => `Health check: ${d.status}`, invalidate: inv });
  const c = cfg.data;
  const stats = logs.data?.stats_24h;
  const pending = (jobs.data || []).filter((j) => j.status === "pending").length;

  return (
    <>
      <PageHeader title="AI Model API" description="Connection between this server and the independent ML service running on the separate laptop."
        actions={c && <Button icon={RefreshCw} onClick={() => check.mutate()} loading={check.isPending}>Check now</Button>} />
      {c && c.status !== "online" && (
        <Callout tone={c.status === "disconnected" ? "neutral" : "warn"} className="mb-4" title={c.status === "disconnected" ? "ML service disconnected" : "ML Service Unavailable"}>
          Infrastructure monitoring, baseline anomaly detection, trend forecasts and rule-based investigations continue. Model predictions are not shown or fabricated;
          routine cycles are queued for up to one hour and processed when the service returns. {c.last_error && <span className="block pt-1 font-mono text-xs">{c.last_error}</span>}
        </Callout>
      )}
      <div className="grid grid-cols-2 gap-3 sm:gap-4 lg:grid-cols-4">
        <StatCard label="Connection" icon={Plug} loading={cfg.isLoading} value={<span className="text-base"><StatusBadge status={c?.status} label={c?.status === "offline" ? "Unavailable" : undefined} /></span>} sub={c?.connected ? "connect requested" : "disconnected by admin"} />
        <StatCard label="Last successful contact" icon={ShieldCheck} loading={cfg.isLoading} value={<span className="text-lg">{timeAgo(c?.last_ok_at)}</span>} sub={c?.last_ok_at ? fmtTime(c.last_ok_at) : "—"} />
        <StatCard label="Health response time" icon={Activity} loading={cfg.isLoading} value={fmtMs(c?.last_latency_ms)} sub={`checked ${timeAgo(c?.last_check_at)}`} />
        <StatCard label="Requests (24 h)" icon={Activity} loading={logs.isLoading} value={stats?.requests ?? "–"} sub={stats?.success_rate != null ? `${fmtPct(stats.success_rate)} success · p95 ${fmtMs(stats.p95_ms)}` : "no requests yet"} />
      </div>

      <div className="mt-4 grid gap-4 lg:grid-cols-[1fr_1fr]">
        <Card>
          <CardHeader title="Connection settings" icon={KeyRound} subtitle="The API key is stored encrypted on the backend and never sent to the browser." />
          {cfg.isLoading ? <LoadingBlock /> : (
            <div className="space-y-4 px-4 pb-5 pt-4 sm:px-5">
              <Field label="API base URL" hint="HTTPS recommended, e.g. a Cloudflare quick-tunnel URL in front of the laptop.">
                {(id) => <Input id={id} value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://ml-laptop.example.com" className="font-mono" disabled={!isAdmin} />}
              </Field>
              <Field label="API key" hint={c?.api_key_set ? `A key is stored (${c.api_key_hint}). Leave empty to keep it.` : "No key stored yet."}>
                {(id) => <Input id={id} type="password" autoComplete="new-password" value={key} onChange={(e) => setKey(e.target.value)} placeholder={c?.api_key_set ? "•••••••• (unchanged)" : "paste ML_API_KEY"} disabled={!isAdmin} />}
              </Field>
              {isAdmin && (
                <div className="flex flex-wrap gap-2">
                  <Button variant="primary" loading={save.isPending} disabled={!/^https?:\/\/\S+/.test(url)} onClick={() => save.mutate({ base_url: url, api_key: key ? key : null })}>Save</Button>
                  {c?.connected ? <Button icon={Link2Off} loading={disconnect.isPending} onClick={() => disconnect.mutate()}>Disconnect</Button>
                    : <Button icon={Link2} loading={connect.isPending} disabled={!c?.base_url} onClick={() => connect.mutate()}>Connect</Button>}
                </div>
              )}
            </div>
          )}
        </Card>
        <Card>
          <CardHeader title="Service health" />
          <div className="px-4 pb-5 pt-4 sm:px-5">
            {c?.health?.status ? (
              <KeyValue items={[["Service", c.health.service], ["Version", c.health.version], ["Uptime", `${Math.round((c.health.uptime_s || 0) / 60)} min`],
                ["Loaded models", c.health.models?.length ?? 0], ["Not trained", (c.health.missing || []).join(", ") || "—"], ["Reported time", fmtTime(c.health.time)]]} />
            ) : <EmptyState title="No health data yet" description="Connect to a running ML service to see its status." className="py-6" />}
            <div className="mt-5 border-t border-line pt-4 text-sm">
              <p className="text-xs font-medium text-muted">Inference queue</p>
              <p className="mt-1"><span className="tabular font-semibold">{pending}</span> pending cycle{pending === 1 ? "" : "s"} waiting for the ML service
                <span className="text-muted"> · {(jobs.data || []).filter((j) => j.status === "expired").length} expired (no longer relevant)</span></p>
            </div>
          </div>
        </Card>
      </div>

      <Card className="mt-4">
        <CardHeader title="API activity log" subtitle="Credentials are never written to this log." action={
          <Segmented size="sm" value={src} onChange={(v) => { setSrc(v); setPage(1); }} options={[{ value: "", label: "All" }, { value: "system", label: "System" }, { value: "test", label: "Tests" }]} />} />
        <div className="mt-3">
          <QueryState query={logs} empty={!logs.data?.items.length} emptyState={<EmptyState title="No API requests yet" />}>
            <DataTable dense rows={logs.data?.items || []} columns={[
              { key: "ts", header: "Time", mobile: "title", render: (r) => <span className="tabular">{fmtTime(r.ts)}</span> },
              { key: "endpoint", header: "Endpoint", render: (r) => <span className="font-mono text-xs">{r.method} {r.endpoint}</span> },
              { key: "status", header: "Status", render: (r) => r.status_code ? <Badge tone={r.ok ? "good" : "crit"}>{r.status_code}</Badge> : <Badge tone="crit">no response</Badge> },
              { key: "ms", header: "Time", align: "right", render: (r) => fmtMs(r.duration_ms) },
              { key: "source", header: "Source", render: (r) => <Badge>{r.source}</Badge> },
              { key: "error", header: "Error", render: (r) => <span className="line-clamp-1 text-xs text-crit-fg">{r.error || ""}</span> },
            ]} />
          </QueryState>
          <Pagination page={logs.data?.page} pages={logs.data?.pages} total={logs.data?.total} onPage={setPage} />
        </div>
      </Card>
    </>
  );
}
