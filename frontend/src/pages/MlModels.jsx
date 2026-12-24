import { BrainCircuit } from "lucide-react";
import { useApi } from "../lib/hooks";
import { fmtTime, timeAgo, titleCase } from "../lib/format";
import { Badge, Callout, Card, CodeBlock, EmptyState, KeyValue, PageHeader, QueryState, StatusBadge } from "../components/ui";

export default function MlModels() {
  const q = useApi("ml-models", "/api/ml/models", { refetchInterval: 30000 });
  const cfg = useApi("ml-config", "/api/ml/config");
  return (
    <>
      <PageHeader title="Model Management" description="Versioned models reported by the ML service. Training happens offline on the laptop (train/ scripts) — never on a request." />
      {cfg.data?.status !== "online" && <Callout tone="warn" className="mb-4" title="ML service not online">Availability below reflects the last time the service was reachable.</Callout>}
      <QueryState query={q} empty={!q.data?.length} emptyState={<Card><EmptyState icon={BrainCircuit} title="No models reported yet"
        description="Train models on the laptop (python -m train.train_anomaly --csv export.csv), start the ML service and connect it on the AI Model API page." /></Card>}>
        <div className="grid gap-4 lg:grid-cols-2">
          {q.data?.map((m) => (
            <Card key={m.id} className="p-4 sm:p-5">
              <div className="flex items-start justify-between gap-3">
                <div><p className="font-semibold text-fg">{m.name}</p><p className="font-mono text-xs text-muted">{m.version}</p></div>
                <div className="flex flex-col items-end gap-1"><StatusBadge status={m.available ? "online" : "offline"} label={m.available ? "Available" : "Unavailable"} />
                  <Badge>{titleCase(m.kind)}</Badge></div>
              </div>
              <div className="mt-4"><KeyValue items={[["Algorithm", m.algorithm], ["Loading status", m.loaded ? "Loaded" : "Not loaded"],
                ["Calibrated", m.calibrated ? "Yes — probabilities shown" : "No — risk categories only"], ["Trained", m.trained_at ? fmtTime(m.trained_at) : "—"],
                ["Training rows", m.details?.training_rows ?? "—"], ["Last seen", timeAgo(m.last_seen)]]} /></div>
              {Object.keys(m.metrics || {}).length > 0 && <div className="mt-4"><p className="mb-1.5 text-xs font-medium text-muted">Training evaluation (reported by the ML service)</p><CodeBlock value={m.metrics} /></div>}
            </Card>
          ))}
        </div>
      </QueryState>
    </>
  );
}
