import { useState } from "react";
import { TrendingUp } from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtMinutes, fmtTime, titleCase } from "../lib/format";
import TimeRange, { toParams } from "../components/TimeRange";
import {
  Badge, Button, Callout, Card, DemoBadge, EmptyState, PageHeader, Pagination, QueryState, Segmented, Select, StatusBadge,
} from "../components/ui";

export default function Predictions() {
  const [range, setRange] = useState({ range: "7d" });
  const [f, setF] = useState({ risk: "", method: "", status: "active" });
  const [page, setPage] = useState(1);
  const { can } = useAuth();
  const isAdmin = can("incidents"); // owner, or an administrator the owner granted "incidents"
  const ml = useApi("ml-config", "/api/ml/config");
  const q = useApi(["predictions", range, f, page], `/api/predictions${qs({ ...toParams(range), ...f, page, size: 12 })}`, { refetchInterval: 60000 });
  const dismiss = useAction((id) => api.patch(`/api/predictions/${id}`, { status: "dismissed" }), { success: "Prediction dismissed", invalidate: ["predictions"] });

  return (
    <>
      <PageHeader title="Failure Prediction" description="Estimated risk of future problems. Predictions describe risk, never certainty."
        actions={<TimeRange value={range} onChange={setRange} options={[{ value: "24h", label: "24h" }, { value: "7d", label: "7d" }]} />} />

      <div className="mb-4 grid gap-4 lg:grid-cols-[1.3fr_1fr]">
        <Card className="overflow-hidden">
          <table className="w-full text-sm">
            <thead><tr className="border-b border-line bg-surface-2 text-xs text-muted">
              <th className="px-4 py-2.5 text-left font-medium">Anomaly detection</th><th className="px-4 py-2.5 text-left font-medium">Failure prediction</th></tr></thead>
            <tbody className="text-fg">
              {[["Detects unusual current behaviour", "Estimates future failure risk"], ["Can use unsupervised ML", "Usually requires suitable labelled data"],
                ["Focuses on abnormal patterns", "Focuses on future outcomes"]].map(([a, b]) => (
                <tr key={a} className="border-b border-line last:border-0"><td className="px-4 py-2.5">{a}</td><td className="px-4 py-2.5">{b}</td></tr>))}
            </tbody>
          </table>
        </Card>
        <Callout tone={ml.data?.status === "online" ? "info" : "warn"} title={ml.data?.status === "online" ? "ML service online" : "ML Service Unavailable"}>
          {ml.data?.status === "online"
            ? "Model-based predictions are produced once per monitoring cycle. Percentages are shown only when the model is calibrated; otherwise a risk category is shown."
            : "No model-based predictions are made while the laptop is offline — nothing is fabricated. Statistical capacity forecasts (linear trend) continue and are labelled as such."}
        </Callout>
      </div>

      <div className="mb-4 flex flex-wrap gap-2">
        <Segmented value={f.status} onChange={(v) => { setF({ ...f, status: v }); setPage(1); }} options={[{ value: "active", label: "Active" }, { value: "all", label: "All" }]} />
        <Select aria-label="Risk" className="w-36" value={f.risk} onChange={(e) => { setF({ ...f, risk: e.target.value }); setPage(1); }} options={[{ value: "", label: "Any risk" }, { value: "high", label: "High" }, { value: "medium", label: "Medium" }, { value: "low", label: "Low" }]} />
        <Select aria-label="Method" className="w-44" value={f.method} onChange={(e) => { setF({ ...f, method: e.target.value }); setPage(1); }} options={[{ value: "", label: "Any method" }, { value: "ml", label: "ML model" }, { value: "trend", label: "Trend forecast" }]} />
      </div>

      <QueryState query={q} empty={!q.data?.items.length} emptyState={<Card><EmptyState icon={TrendingUp} title="No predictions" description="Trend forecasts need ~2 hours of history; ML predictions need a connected ML service with a trained model." /></Card>}>
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {q.data?.items.map((p) => (
            <Card key={p.id} className="flex flex-col p-4 sm:p-5">
              <div className="flex items-start justify-between gap-2">
                <div>
                  <p className="font-semibold text-fg">{titleCase(p.category)}</p>
                  <p className="text-xs text-muted">{p.server_name}</p>
                </div>
                <StatusBadge status={p.risk_level} label={`${titleCase(p.risk_level)} risk`} />
              </div>
              <div className="mt-4 grid grid-cols-2 gap-3 text-sm">
                <div><p className="text-xs text-muted">Horizon</p><p className="font-medium tabular">{fmtMinutes(p.horizon_minutes)}</p></div>
                <div><p className="text-xs text-muted">{p.calibrated ? "Calibrated probability" : "Probability"}</p>
                  <p className="font-medium tabular">{p.calibrated && p.probability != null ? `${(p.probability * 100).toFixed(1)}%` : <span className="text-muted">not shown (uncalibrated)</span>}</p></div>
              </div>
              <p className="mt-3 flex-1 text-xs leading-relaxed text-muted">{p.supporting?.explanation}</p>
              {p.supporting?.top_features?.length > 0 && (
                <div className="mt-3 flex flex-wrap gap-1">{p.supporting.top_features.map((t) => <Badge key={t.feature}>{t.feature}</Badge>)}</div>
              )}
              <div className="mt-4 flex items-center justify-between gap-2 border-t border-line pt-3 text-xs text-muted">
                <span className="flex flex-wrap items-center gap-1.5">
                  <Badge tone={p.method === "ml" ? "info" : "neutral"}>{p.method === "ml" ? "ML" : "Trend"}</Badge>
                  {p.model_name} {p.model_version} {p.is_demo && <DemoBadge />}
                </span>
                <span>{fmtTime(p.created_at)}</span>
              </div>
              {isAdmin && p.status === "active" && <Button size="sm" variant="ghost" className="mt-2 self-end" onClick={() => dismiss.mutate(p.id)}>Dismiss</Button>}
            </Card>
          ))}
        </div>
        <Card className="mt-4"><Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} /></Card>
      </QueryState>
    </>
  );
}
