import { useState } from "react";
import { ClipboardList } from "lucide-react";
import { qs } from "../lib/api";
import { useApi } from "../lib/hooks";
import { fmtTime, titleCase } from "../lib/format";
import DataTable from "../components/DataTable";
import TimeRange, { toParams } from "../components/TimeRange";
import { Badge, Card, CodeBlock, Drawer, EmptyState, PageHeader, Pagination, QueryState, SearchInput, Select, useDebounced } from "../components/ui";

export default function Audit() {
  const [range, setRange] = useState({ range: "7d" });
  const [action, setAction] = useState("");
  const [user, setUser] = useState("");
  const [page, setPage] = useState(1);
  const [sel, setSel] = useState(null);
  const du = useDebounced(user);
  const q = useApi(["audit", range, action, du, page], `/api/audit${qs({ ...toParams(range), action, username: du, page, size: 25 })}`);
  return (
    <>
      <PageHeader title="Audit Logs" description="Important administrator actions: logins, server and monitoring changes, incident actions, model and API configuration."
        actions={<TimeRange value={range} onChange={(r) => { setRange(r); setPage(1); }} options={[{ value: "24h", label: "24h" }, { value: "7d", label: "7d" }, { value: "30d", label: "30d" }]} />} />
      <Card>
        <div className="flex flex-col gap-2 border-b border-line p-3 sm:flex-row sm:px-5">
          <Select aria-label="Action" className="sm:w-64" value={action} onChange={(e) => { setAction(e.target.value); setPage(1); }} options={[{ value: "", label: "All actions" }, ...(q.data?.actions || []).map((a) => ({ value: a, label: titleCase(a) }))]} />
          <SearchInput value={user} onChange={(v) => { setUser(v); setPage(1); }} placeholder="Filter by user…" className="sm:w-56" />
        </div>
        <QueryState query={q} empty={!q.data?.items.length} emptyState={<EmptyState icon={ClipboardList} title="No audit records" />}>
          <DataTable dense rows={q.data?.items || []} onRowClick={setSel} columns={[
            { key: "ts", header: "Time", render: (r) => <span className="tabular text-muted">{fmtTime(r.ts)}</span> },
            { key: "action", header: "Action", mobile: "title", render: (r) => <Badge tone={r.action.includes("failed") ? "crit" : "neutral"}>{titleCase(r.action)}</Badge> },
            { key: "user", header: "User", render: (r) => r.username },
            { key: "target", header: "Target", render: (r) => <span className="line-clamp-1">{r.target}</span> },
            { key: "ip", header: "IP", render: (r) => <span className="font-mono text-xs text-muted">{r.ip || "—"}</span> },
          ]} />
        </QueryState>
        <Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} />
      </Card>
      <Drawer open={!!sel} onClose={() => setSel(null)} title={sel && titleCase(sel.action)} subtitle={sel && `${sel.username} · ${fmtTime(sel.ts)}`}>
        {sel && <CodeBlock value={sel} />}
      </Drawer>
    </>
  );
}
