import { useState } from "react";
import { Link } from "react-router-dom";
import { History } from "lucide-react";
import { qs } from "../lib/api";
import { useApi } from "../lib/hooks";
import { fmtClock, titleCase } from "../lib/format";
import TimeRange, { toParams, useTimeRange } from "../components/TimeRange";
import { Badge, Card, cx, DemoBadge, EmptyState, PageHeader, QueryState, Segmented, SeverityBadge } from "../components/ui";

export default function Timeline() {
  const [range, setRange] = useTimeRange("24h");
  const [type, setType] = useState("");
  const q = useApi(["timeline", range], `/api/timeline${qs({ ...toParams(range), limit: 300 })}`, { refetchInterval: 30000 });
  const items = (q.data || []).filter((x) => !type || x.type === type);
  const groups = items.reduce((m, x) => {
    const day = new Date(x.ts).toLocaleDateString(undefined, { weekday: "long", month: "long", day: "numeric" });
    (m[day] ||= []).push(x);
    return m;
  }, {});
  return (
    <>
      <PageHeader title="Incident Timeline" description="Chronological feed of incident lifecycle events and infrastructure events (status changes, deployments, configuration changes)."
        actions={<TimeRange value={range} onChange={setRange} />} />
      <Segmented className="mb-4" value={type} onChange={setType} options={[{ value: "", label: "Everything" }, { value: "incident", label: "Incidents" }, { value: "infrastructure", label: "Infrastructure" }]} />
      <QueryState query={q} empty={!items.length} emptyState={<Card><EmptyState icon={History} title="Nothing happened in this period" /></Card>}>
        <div className="space-y-6">
          {Object.entries(groups).map(([day, list]) => (
            <section key={day}>
              <h2 className="sticky top-14 z-10 -mx-1 mb-2 bg-bg/90 px-1 py-1 text-xs font-semibold uppercase tracking-wider text-faint backdrop-blur sm:top-16">{day}</h2>
              <Card className="p-2 sm:p-3">
                <ol>
                  {list.map((x, i) => (
                    <li key={i} className="relative flex gap-3 rounded-lg px-2 py-2.5 hover:bg-surface-2 sm:gap-4">
                      <span className="w-12 shrink-0 pt-0.5 text-xs tabular text-muted">{fmtClock(x.ts)}</span>
                      <span className={cx("mt-1.5 size-2 shrink-0 rounded-full", x.type === "incident" ? (x.severity === "critical" ? "bg-crit" : "bg-warn") : "bg-accent")} aria-hidden />
                      <div className="min-w-0 flex-1">
                        <p className="text-sm text-fg">{x.message}</p>
                        <div className="mt-1 flex flex-wrap items-center gap-1.5 text-xs text-muted">
                          <Badge>{titleCase(x.kind)}</Badge>
                          {x.incident_code && <Link to={`/incidents/${x.incident_id}`} className="font-mono text-accent hover:underline">{x.incident_code}</Link>}
                          {x.severity && <SeverityBadge severity={x.severity} />}
                          {x.server_name && <span>{x.server_name}</span>}
                          {x.actor !== "system" && <span>by {x.actor}</span>}
                          {x.is_demo && <DemoBadge />}
                        </div>
                      </div>
                    </li>
                  ))}
                </ol>
              </Card>
            </section>
          ))}
        </div>
      </QueryState>
    </>
  );
}
