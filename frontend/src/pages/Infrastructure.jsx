import { useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { Boxes, Container, Plus, Server as ServerIcon } from "lucide-react";
import { useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtPct, fmtRate, timeAgo } from "../lib/format";
import {
  Button, Card, DemoBadge, EmptyState, ErrorState, LoadingBlock, Meter, PageHeader, SearchInput, Segmented,
  StatusBadge, StatusDot,
} from "../components/ui";

export default function Infrastructure() {
  const q = useApi("servers", "/api/servers", { refetchInterval: 60000 });
  const svc = useApi("services", "/api/services");
  const { can } = useAuth();
  const isAdmin = can("servers"); // owner, or an administrator the owner granted "servers"
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const servers = useMemo(() => (q.data || []).filter((s) =>
    (filter === "all" || (filter === "attention" ? ["warning", "critical", "offline"].includes(s.status) : s.status === filter)) &&
    (!search || `${s.name} ${s.hostname} ${s.environment}`.toLowerCase().includes(search.toLowerCase()))), [q.data, filter, search]);
  const counts = (st) => (q.data || []).filter((s) => s.status === st).length;

  return (
    <>
      <PageHeader title="Infrastructure Overview" description="Every registered Linux server and Docker host with its current health and monitored services."
        actions={isAdmin && <Link to="/servers?new=1"><Button variant="primary" icon={Plus}>Register server</Button></Link>} />
      <div className="mb-4 flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <Segmented value={filter} onChange={setFilter} options={[
          { value: "all", label: `All ${q.data?.length ?? ""}` }, { value: "healthy", label: `Healthy ${counts("healthy")}` },
          { value: "attention", label: "Attention" }, { value: "offline", label: `Offline ${counts("offline")}` },
        ]} />
        <SearchInput value={search} onChange={setSearch} placeholder="Filter servers…" className="sm:w-64" />
      </div>
      {q.isLoading ? <Card><LoadingBlock /></Card> : q.isError ? <ErrorState error={q.error} onRetry={q.refetch} /> : !servers.length ? (
        <Card><EmptyState icon={Boxes} title={q.data?.length ? "No servers match the filter" : "No servers registered"}
          description="Register a server running Node Exporter, or load demo data from Data Management." /></Card>
      ) : (
        <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
          {servers.map((s) => {
            const l = s.latest;
            const services = (svc.data || []).filter((x) => x.server_id === s.id);
            return (
              <Link key={s.id} to={`/servers/${s.id}`} className="card group flex flex-col p-4 transition hover:border-line-strong hover:shadow-md sm:p-5">
                <div className="flex items-start gap-3">
                  <div className="rounded-lg bg-surface-3 p-2 text-muted">{s.kind === "docker" ? <Container className="size-5" /> : <ServerIcon className="size-5" />}</div>
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center gap-2">
                      <p className="truncate font-semibold text-fg group-hover:text-accent">{s.name}</p>
                      {s.is_demo && <DemoBadge />}
                    </div>
                    <p className="truncate text-xs text-muted">{s.hostname || s.exporter_target || "—"} · {s.environment} · {s.kind}</p>
                  </div>
                  <StatusBadge status={s.status} />
                </div>
                {s.status_reason && <p className="mt-3 line-clamp-2 rounded-md bg-surface-2 px-2.5 py-1.5 text-xs text-muted">{s.status_reason}</p>}
                <div className="mt-4 space-y-3">
                  <Meter label="CPU" value={l?.cpu_pct} sub={fmtPct(l?.cpu_pct)} />
                  <Meter label="Memory" value={l?.mem_pct} sub={fmtPct(l?.mem_pct)} />
                  <Meter label="Disk" value={l?.disk_pct} sub={fmtPct(l?.disk_pct)} />
                </div>
                <div className="mt-4 flex flex-wrap items-center gap-x-4 gap-y-1 border-t border-line pt-3 text-xs text-muted">
                  <span>↓ {fmtRate(l?.net_in_bps)}</span><span>↑ {fmtRate(l?.net_out_bps)}</span>
                  <span>{s.open_alerts} open alert{s.open_alerts === 1 ? "" : "s"}</span>
                  <span className="ml-auto">updated {timeAgo(s.last_collected)}</span>
                </div>
                {services.length > 0 && (
                  <div className="mt-3 flex flex-wrap gap-1.5">
                    {services.map((x) => (
                      <span key={x.id} className="inline-flex items-center gap-1.5 rounded-md border border-line px-2 py-0.5 text-2xs text-muted">
                        <StatusDot status={x.status} />{x.name}
                      </span>
                    ))}
                  </div>
                )}
              </Link>
            );
          })}
        </div>
      )}
    </>
  );
}
