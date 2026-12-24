import { useState } from "react";
import { Link } from "react-router-dom";
import { Check, Lightbulb, X } from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtTime } from "../lib/format";
import { Button, Callout, Card, DemoBadge, EmptyState, PageHeader, Pagination, QueryState, Segmented, StatusBadge } from "../components/ui";

export default function Recommendations() {
  const [approval, setApproval] = useState("pending");
  const [page, setPage] = useState(1);
  const { can } = useAuth();
  const isAdmin = can("incidents"); // owner, or an administrator the owner granted "incidents"
  const q = useApi(["recommendations", approval, page], `/api/recommendations${qs({ approval, page, size: 10 })}`);
  const decide = useAction(({ id, approval: a }) => api.patch(`/api/recommendations/${id}`, { approval: a }), { success: (_, v) => `Marked ${v.approval}`, invalidate: ["recommendations", "dashboard"] });
  return (
    <>
      <PageHeader title="Recommendations" description="Preventive and corrective suggestions derived from investigation evidence and a curated knowledge base." />
      <Callout className="mb-4" tone="warn" title="Advisory only">Vorzex never executes infrastructure changes. Approving a recommendation records your decision; an administrator carries out the action.</Callout>
      <Segmented className="mb-4" value={approval} onChange={(v) => { setApproval(v); setPage(1); }} options={[
        { value: "pending", label: "Pending" }, { value: "approved", label: "Approved" }, { value: "done", label: "Done" }, { value: "rejected", label: "Rejected" }, { value: "", label: "All" }]} />
      <QueryState query={q} empty={!q.data?.items.length} emptyState={<Card><EmptyState icon={Lightbulb} title="No recommendations here" /></Card>}>
        <div className="space-y-4">
          {q.data?.items.map((r) => (
            <Card key={r.id} className="p-4 sm:p-5">
              <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between">
                <div className="min-w-0">
                  <div className="flex flex-wrap items-center gap-2"><h3 className="font-semibold text-fg">{r.issue}</h3><StatusBadge status={r.approval} />{r.is_demo && <DemoBadge />}</div>
                  <p className="mt-0.5 text-xs text-muted">{r.incident_code && <Link to={`/incidents/${r.incident_id}`} className="text-accent hover:underline">{r.incident_code}</Link>} · {fmtTime(r.created_at)}{r.decided_by && ` · decided by ${r.decided_by}`}</p>
                </div>
                {isAdmin && r.approval === "pending" && (
                  <div className="flex gap-2">
                    <Button size="sm" icon={X} onClick={() => decide.mutate({ id: r.id, approval: "rejected" })}>Reject</Button>
                    <Button size="sm" variant="primary" icon={Check} onClick={() => decide.mutate({ id: r.id, approval: "approved" })}>Approve</Button>
                  </div>
                )}
                {isAdmin && r.approval === "approved" && <Button size="sm" icon={Check} onClick={() => decide.mutate({ id: r.id, approval: "done" })}>Mark done</Button>}
              </div>
              <div className="mt-4 grid gap-4 md:grid-cols-2">
                <div><p className="text-xs font-medium text-muted">Recommended action</p><p className="mt-1 text-sm text-fg">{r.action}</p></div>
                <div><p className="text-xs font-medium text-muted">Supporting evidence</p>
                  <ul className="mt-1 list-disc space-y-0.5 pl-4 text-sm text-fg">{r.evidence_summary.split("\n").filter(Boolean).map((l, i) => <li key={i}>{l}</li>)}</ul></div>
                <div><p className="text-xs font-medium text-muted">Expected benefit</p><p className="mt-1 text-sm text-fg">{r.benefit}</p></div>
                <div><p className="text-xs font-medium text-muted">Risk / impact</p><p className="mt-1 text-sm text-fg">{r.risk}</p></div>
              </div>
            </Card>
          ))}
          <Card><Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} /></Card>
        </div>
      </QueryState>
    </>
  );
}
