import { useState } from "react";
import { Link } from "react-router-dom";
import { Bell, CheckCheck, Settings2 } from "lucide-react";
import { api, qs } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import { Button, Card, cx, EmptyState, PageHeader, Pagination, QueryState, Segmented, SeverityBadge } from "../components/ui";

export default function Notifications() {
  const [filter, setFilter] = useState("");
  const [page, setPage] = useState(1);
  const params = filter === "unread" ? { unread: true } : filter ? { level: filter } : {};
  const q = useApi(["notifications", filter, page], `/api/notifications${qs({ ...params, page, size: 20 })}`);
  const readAll = useAction(() => api.post("/api/notifications/read-all"), { success: "All marked as read", invalidate: ["notifications", "notif-count"] });
  const readOne = useAction((id) => api.post(`/api/notifications/${id}/read`), { invalidate: ["notifications", "notif-count"] });
  return (
    <>
      <PageHeader title="Notifications" description="In-app notifications for alerts and incidents. Levels and e-mail delivery are configured in Settings."
        actions={<>
          <Link to="/settings?tab=notifications"><Button icon={Settings2}>Configure</Button></Link>
          <Button icon={CheckCheck} onClick={() => readAll.mutate()} disabled={!q.data?.unread} loading={readAll.isPending}>Mark all read</Button>
        </>} />
      <Segmented className="mb-4" value={filter} onChange={(v) => { setFilter(v); setPage(1); }} options={[
        { value: "", label: "All" }, { value: "unread", label: `Unread ${q.data?.unread ?? ""}` }, { value: "critical", label: "Critical" }, { value: "warning", label: "Warning" }, { value: "info", label: "Info" }]} />
      <Card>
        <QueryState query={q} empty={!q.data?.items.length} emptyState={<EmptyState icon={Bell} title="You are all caught up" />}>
          <ul className="divide-y divide-line">
            {q.data?.items.map((n) => (
              <li key={n.id} className={cx("flex gap-3 px-4 py-3 sm:px-5", !n.read && "bg-accent-soft/40")}>
                <span className={cx("mt-2 size-2 shrink-0 rounded-full", n.read ? "bg-transparent" : "bg-accent")} aria-label={n.read ? undefined : "Unread"} />
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2"><SeverityBadge severity={n.level} /><p className="text-sm font-medium text-fg">{n.title}</p></div>
                  {n.body && <p className="mt-1 text-sm text-muted">{n.body}</p>}
                  <p className="mt-1 text-xs text-faint">{timeAgo(n.ts)}{n.emailed && " · e-mailed"}</p>
                </div>
                <div className="flex shrink-0 flex-col items-end gap-1">
                  {n.link && <Link to={n.link} onClick={() => !n.read && readOne.mutate(n.id)} className="text-xs font-medium text-accent hover:underline">Open</Link>}
                  {!n.read && <button className="text-xs text-muted hover:text-fg" onClick={() => readOne.mutate(n.id)}>Mark read</button>}
                </div>
              </li>
            ))}
          </ul>
        </QueryState>
        <Pagination page={q.data?.page} pages={q.data?.pages} total={q.data?.total} onPage={setPage} />
      </Card>
    </>
  );
}
