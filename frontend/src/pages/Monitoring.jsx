import { useEffect } from "react";
import { Link, useSearchParams } from "react-router-dom";
import { Radio, Settings2 } from "lucide-react";
import { useApi } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import ServerMetrics, { LatestSummary } from "../components/ServerMetrics";
import TimeRange, { useTimeRange, useZoom } from "../components/TimeRange";
import { Badge, Callout, Card, DemoBadge, EmptyState, LoadingBlock, PageHeader, Select, StatusBadge } from "../components/ui";

export default function Monitoring() {
  const [params, setParams] = useSearchParams();
  const servers = useApi("servers", "/api/servers", { refetchInterval: 30000 });
  const settings = useApi("settings", "/api/settings");
  const [range, setRange] = useTimeRange("6h");
  const zoom = useZoom(setRange);
  const id = Number(params.get("server")) || servers.data?.[0]?.id;
  const server = servers.data?.find((s) => s.id === id);
  useEffect(() => { if (!params.get("server") && servers.data?.[0]) setParams({ server: servers.data[0].id }, { replace: true }); }, [servers.data, params, setParams]);
  const interval = settings.data?.interval_options?.find((o) => o.value === server?.effective_interval_s)?.label;

  return (
    <>
      <PageHeader title="Live Monitoring" description="Telemetry collected through Prometheus and Node Exporter. Charts refresh every 30 seconds."
        actions={<TimeRange value={range} onChange={setRange} />} />
      {servers.isLoading ? <Card><LoadingBlock /></Card> : !servers.data?.length ? (
        <Card><EmptyState title="No servers to monitor" description="Register a server first." /></Card>
      ) : (
        <>
          <Card className="mb-4 flex flex-col gap-3 p-4 sm:flex-row sm:items-center">
            <Select aria-label="Server" className="sm:w-72" value={id} onChange={(e) => setParams({ server: e.target.value })}
              options={servers.data.map((s) => ({ value: s.id, label: `${s.name}${s.is_demo ? " (demo)" : ""}` }))} />
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <StatusBadge status={server?.status} />
              {server?.is_demo && <DemoBadge />}
              <Badge icon={Radio} tone="info">Collected every {interval || `${server?.effective_interval_s / 60} min`}</Badge>
              <span>last sample {timeAgo(server?.last_collected)}</span>
            </div>
            <Link to={`/servers/${id}`} className="inline-flex items-center gap-1 text-xs font-medium text-accent hover:underline sm:ml-auto">
              <Settings2 className="size-3.5" />Server details
            </Link>
          </Card>
          {server?.status === "offline" && <Callout tone="crit" title="Server unreachable" className="mb-4">{server.status_reason}</Callout>}
          {server?.status === "unknown" && server?.status_reason && <Callout tone="warn" title="Status unknown" className="mb-4">{server.status_reason}</Callout>}
          <div className="mb-6"><LatestSummary latest={server?.latest} server={server} /></div>
          {id && <ServerMetrics serverId={id} range={range} demo={server?.is_demo} live onZoom={zoom} />}
        </>
      )}
    </>
  );
}
