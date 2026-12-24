import { ArrowRight, Check, Radar, X } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { Badge, Button, Card, CardHeader, DemoBadge, IconButton } from "./ui";

export const METHOD = {
  health_check: ["Health check", "The service's health endpoint reports on the other one"],
  failure_correlation: ["Failure timing", "It went down shortly after the other one, more than once"],
  same_server: ["Same server", "An application next to a database / cache / storage on one server"],
};

export function confidenceTone(c) {
  return c >= 0.75 ? "good" : c >= 0.5 ? "info" : "neutral";
}

/** Dependencies Vorzex found by itself. Nothing changes until someone accepts a suggestion. */
export default function DiscoveryCard({ canEdit }) {
  const q = useApi("dep-suggestions", "/api/dependencies/suggestions");
  const inv = ["dep-suggestions", "dependencies"];
  const scan = useAction(() => api.post("/api/dependencies/discover"), {
    success: (d) => (d.new ? `${d.new} new suggestion${d.new === 1 ? "" : "s"} found` : "No new dependencies found"),
    invalidate: inv,
  });
  const accept = useAction((id) => api.post(`/api/dependencies/suggestions/${id}/accept`), { success: "Dependency added", invalidate: inv });
  const dismiss = useAction((id) => api.post(`/api/dependencies/suggestions/${id}/dismiss`), { success: "Suggestion dismissed", invalidate: inv });
  const items = q.data || [];
  return (
    <Card className="mb-4">
      <CardHeader
        icon={Radar}
        title={<span className="flex items-center gap-2">Discovered dependencies {items.length > 0 && <Badge tone="info">{items.length} to review</Badge>}</span>}
        subtitle="Found automatically every 30 minutes from health checks, failure timing and shared servers. Nothing changes until you accept."
        action={canEdit && <Button size="sm" icon={Radar} loading={scan.isPending} onClick={() => scan.mutate()}>Scan now</Button>}
      />
      {items.length === 0 ? (
        <p className="px-4 pb-4 pt-3 text-sm text-muted sm:px-5">{q.isLoading ? "Loading…" : "No new suggestions — every dependency Vorzex found has been reviewed."}</p>
      ) : (
        <ul className="mt-2 divide-y divide-line">
          {items.map((s) => (
            <li key={s.id} className="flex flex-col gap-2 px-4 py-3 sm:flex-row sm:items-center sm:gap-4 sm:px-5">
              <div className="min-w-0 flex-1">
                <p className="flex flex-wrap items-center gap-1.5 text-sm">
                  <b className="font-medium text-fg">{s.source_name}</b>
                  <span className="flex items-center gap-1 text-xs text-faint">depends on <ArrowRight className="size-3" aria-hidden /></span>
                  <b className="font-medium text-fg">{s.target_name}</b>
                  {s.is_demo && <DemoBadge />}
                </p>
                <p className="mt-1 text-xs leading-relaxed text-muted">{s.evidence}</p>
                <div className="mt-1.5 flex flex-wrap gap-1.5">
                  <Badge tone="neutral" title={METHOD[s.method]?.[1]}>{METHOD[s.method]?.[0] || s.method}</Badge>
                  <Badge tone={confidenceTone(s.confidence)}>{Math.round(s.confidence * 100)}% confidence</Badge>
                  <span className="text-2xs text-faint">seen {timeAgo(s.last_seen)}</span>
                </div>
              </div>
              {canEdit && (
                <div className="flex shrink-0 gap-2">
                  <Button size="sm" variant="primary" icon={Check} loading={accept.isPending && accept.variables === s.id} onClick={() => accept.mutate(s.id)}>Accept</Button>
                  <IconButton label={`Dismiss ${s.source_name} → ${s.target_name}`} icon={X} onClick={() => dismiss.mutate(s.id)} />
                </div>
              )}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}
