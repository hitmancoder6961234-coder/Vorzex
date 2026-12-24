import { useMemo, useState } from "react";
import { Background, Controls, Handle, MarkerType, Position, ReactFlow } from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { ArrowRight, Box, Container, Database, Globe, HardDrive, Layers, Plus, Server, Trash2, Waypoints } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import ServiceForm from "../components/ServiceForm";
import {
  Badge, Button, Callout, Card, CardHeader, ConfirmDialog, cx, DemoBadge, EmptyState, ErrorState, Field, IconButton, Input,
  LoadingBlock, Modal, PageHeader, Select, StatusBadge, StatusDot,
} from "../components/ui";

const KIND_ICON = { application: Globe, backend: Layers, database: Database, container: Container, storage: HardDrive, infrastructure: Server };

function ServiceNode({ data }) {
  const Icon = KIND_ICON[data.kind] || Box;
  const tone = data.status === "down" ? "border-crit" : data.status === "degraded" ? "border-warn" : data.status === "up" ? "border-good/60" : "border-line-strong";
  return (
    <div className={cx("w-[190px] rounded-xl border-2 bg-surface px-3 py-2.5 shadow-sm", tone, data.root && "ring-4 ring-crit/20")}>
      <Handle type="target" position={Position.Left} className="!size-2 !border-0 !bg-line-strong" />
      <div className="flex items-center gap-2">
        <Icon className="size-4 shrink-0 text-muted" aria-hidden />
        <span className="truncate text-[13px] font-semibold text-fg">{data.name}</span>
      </div>
      <div className="mt-1.5 flex items-center gap-1.5 text-[11px] text-muted">
        <StatusDot status={data.status} pulse />
        <span className="capitalize">{data.status}</span>
        <span className="truncate">· {data.server_name || "unattached"}</span>
      </div>
      {data.root && <p className="mt-1 text-[10.5px] font-semibold text-crit-fg">Probable origin</p>}
      <Handle type="source" position={Position.Right} className="!size-2 !border-0 !bg-line-strong" />
    </div>
  );
}
const nodeTypes = { service: ServiceNode };

/** Layered layout: a service is placed one column right of everything that depends on it. */
function layout(nodes, edges) {
  const deps = new Map(nodes.map((n) => [n.id, []]));
  edges.forEach((e) => deps.get(e.source_id)?.push(e.target_id));
  const level = new Map();
  const visit = (id, seen = new Set()) => {
    if (level.has(id)) return level.get(id);
    if (seen.has(id)) return 0;
    seen.add(id);
    const parents = edges.filter((e) => e.target_id === id).map((e) => e.source_id);
    const l = parents.length ? Math.max(...parents.map((p) => visit(p, seen) + 1)) : 0;
    level.set(id, l);
    return l;
  };
  nodes.forEach((n) => visit(n.id));
  const cols = {};
  return nodes.map((n) => {
    const l = level.get(n.id) || 0;
    const row = (cols[l] = (cols[l] ?? -1) + 1);
    return { x: l * 260, y: row * 110 };
  });
}

export default function Dependencies() {
  const q = useApi("dependencies", "/api/dependencies", { refetchInterval: 60000 });
  const { isAdmin } = useAuth();
  const [svcOpen, setSvcOpen] = useState(false);
  const [editSvc, setEditSvc] = useState(null);
  const [depOpen, setDepOpen] = useState(false);
  const [dep, setDep] = useState({ source_id: "", target_id: "", description: "" });
  const [delSvc, setDelSvc] = useState(null);
  const addDep = useAction((b) => api.post("/api/dependencies", b), { success: "Dependency added", invalidate: ["dependencies"], onSuccess: () => { setDepOpen(false); setDep({ source_id: "", target_id: "", description: "" }); } });
  const rmDep = useAction((id) => api.del(`/api/dependencies/${id}`), { success: "Dependency removed", invalidate: ["dependencies"] });
  const rmSvc = useAction((id) => api.del(`/api/services/${id}`), { success: "Service deleted", invalidate: ["dependencies", "services"], onSuccess: () => setDelSvc(null) });

  const { nodes, edges } = useMemo(() => {
    if (!q.data) return { nodes: [], edges: [] };
    const roots = new Set(q.data.analysis.root_components.map((r) => r.id));
    const pos = layout(q.data.nodes, q.data.edges);
    return {
      nodes: q.data.nodes.map((n, i) => ({ id: String(n.id), type: "service", position: pos[i], data: { ...n, root: roots.has(n.id) } })),
      edges: q.data.edges.map((e) => {
        const tgt = q.data.nodes.find((n) => n.id === e.target_id);
        const bad = tgt && ["down", "degraded"].includes(tgt.status);
        return { id: String(e.id), source: String(e.source_id), target: String(e.target_id), animated: bad, label: e.description || undefined,
          style: { stroke: bad ? "var(--crit)" : "var(--line-strong)", strokeWidth: 1.75 },
          labelStyle: { fontSize: 10, fill: "var(--muted)" }, labelBgStyle: { fill: "var(--surface)" },
          markerEnd: { type: MarkerType.ArrowClosed, color: bad ? "var(--crit)" : "var(--line-strong)" } };
      }),
    };
  }, [q.data]);

  if (q.isError) return <ErrorState error={q.error} onRetry={q.refetch} />;
  const a = q.data?.analysis;
  const names = Object.fromEntries((q.data?.nodes || []).map((n) => [n.id, n.name]));
  return (
    <>
      <PageHeader title="Service Dependencies" description="Manually configured relationships between applications, services, databases, containers and storage. Arrows point from a service to what it depends on."
        actions={isAdmin && <>
          <Button icon={Plus} onClick={() => { setEditSvc(null); setSvcOpen(true); }}>Add service</Button>
          <Button variant="primary" icon={Waypoints} onClick={() => setDepOpen(true)} disabled={(q.data?.nodes.length || 0) < 2}>Add dependency</Button>
        </>} />
      <Callout className="mb-4" tone="neutral">Dependencies are configured by administrators. Automatic dependency discovery is <b>not</b> implemented in this prototype.</Callout>
      {q.isLoading ? <Card><LoadingBlock rows={6} /></Card> : !q.data.nodes.length ? (
        <Card><EmptyState icon={Waypoints} title="No services yet" description="Add services, then connect them to describe how failures can propagate." /></Card>
      ) : (
        <div className="grid gap-4 xl:grid-cols-[1fr_340px]">
          <Card className="h-[420px] overflow-hidden sm:h-[560px]">
            <ReactFlow nodes={nodes} edges={edges} nodeTypes={nodeTypes} fitView fitViewOptions={{ padding: 0.2 }} minZoom={0.3}
              nodesDraggable nodesConnectable={false} proOptions={{ hideAttribution: true }} style={{ background: "var(--surface)" }}>
              <Background color="var(--grid)" gap={22} />
              <Controls showInteractive={false} className="!shadow-none [&>button]:!border-line [&>button]:!bg-surface [&>button]:!fill-[var(--muted)]" />
            </ReactFlow>
          </Card>
          <div className="space-y-4">
            <Card>
              <CardHeader title="Impact analysis" />
              <div className="space-y-3 px-4 pb-4 pt-3 text-sm sm:px-5">
                {!a.unhealthy.length ? <p className="text-muted">All services are healthy — no propagation detected.</p> : <>
                  <div><p className="text-xs text-muted">Investigate first</p><p className="mt-0.5 font-medium text-crit-fg">{a.investigate_first.join(", ")}</p></div>
                  <div><p className="text-xs text-muted">Affected dependants</p><div className="mt-1 flex flex-wrap gap-1">{a.affected_services.map((s) => <Badge key={s.id} tone="warn">{s.name}</Badge>)}</div></div>
                  <div><p className="mb-1 text-xs text-muted">Propagation paths</p>
                    <ul className="space-y-1.5">{a.propagation_paths.map((p, i) => <li key={i} className="flex flex-wrap items-center gap-1 text-xs">
                      {p.map((n, j) => <span key={j} className="flex items-center gap-1">{n}{j < p.length - 1 && <ArrowRight className="size-3 text-faint" />}</span>)}</li>)}</ul></div>
                </>}
              </div>
            </Card>
            <Card>
              <CardHeader title={`Services (${q.data.nodes.length})`} />
              <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto scroll-thin">
                {q.data.nodes.map((n) => (
                  <li key={n.id} className="flex items-center gap-2 px-4 py-2 text-sm sm:px-5">
                    <StatusDot status={n.status} /><span className="min-w-0 flex-1 truncate">{n.name}</span>{n.is_demo && <DemoBadge />}
                    <span className="text-xs text-faint" title="Services that depend on it (directly or transitively)">{n.dependents} dep.</span>
                    {isAdmin && <IconButton label={`Delete ${n.name}`} icon={Trash2} className="size-7 hover:text-crit-fg" onClick={() => setDelSvc(n)} />}
                  </li>
                ))}
              </ul>
            </Card>
            <Card>
              <CardHeader title={`Dependencies (${q.data.edges.length})`} />
              <ul className="mt-2 max-h-72 divide-y divide-line overflow-y-auto scroll-thin">
                {q.data.edges.map((e) => (
                  <li key={e.id} className="flex items-center gap-2 px-4 py-2 text-xs sm:px-5">
                    <span className="min-w-0 flex-1 truncate"><b className="font-medium text-fg">{names[e.source_id]}</b> <span className="text-faint">depends on</span> <b className="font-medium text-fg">{names[e.target_id]}</b></span>
                    {isAdmin && <IconButton label="Remove dependency" icon={Trash2} className="size-7 hover:text-crit-fg" onClick={() => rmDep.mutate(e.id)} />}
                  </li>
                ))}
                {!q.data.edges.length && <li className="px-5 py-4 text-xs text-muted">No dependencies configured.</li>}
              </ul>
            </Card>
          </div>
        </div>
      )}
      <ServiceForm open={svcOpen} onClose={() => setSvcOpen(false)} service={editSvc} />
      <Modal open={depOpen} onClose={() => setDepOpen(false)} title="Add dependency" description="Choose the service and what it depends on."
        footer={<><Button onClick={() => setDepOpen(false)}>Cancel</Button>
          <Button variant="primary" loading={addDep.isPending} disabled={!dep.source_id || !dep.target_id || dep.source_id === dep.target_id}
            onClick={() => addDep.mutate({ source_id: Number(dep.source_id), target_id: Number(dep.target_id), description: dep.description })}>Add</Button></>}>
        <div className="space-y-4">
          <Field label="Service">{(id) => <Select id={id} value={dep.source_id} onChange={(e) => setDep({ ...dep, source_id: e.target.value })} options={[{ value: "", label: "Select…" }, ...(q.data?.nodes || []).map((n) => ({ value: n.id, label: n.name }))]} />}</Field>
          <Field label="Depends on">{(id) => <Select id={id} value={dep.target_id} onChange={(e) => setDep({ ...dep, target_id: e.target.value })} options={[{ value: "", label: "Select…" }, ...(q.data?.nodes || []).filter((n) => String(n.id) !== dep.source_id).map((n) => ({ value: n.id, label: n.name }))]} />}</Field>
          <Field label="Description" hint="e.g. SQL, REST, cache">{(id) => <Input id={id} value={dep.description} onChange={(e) => setDep({ ...dep, description: e.target.value })} />}</Field>
        </div>
      </Modal>
      <ConfirmDialog open={!!delSvc} onClose={() => setDelSvc(null)} danger confirmLabel="Delete service" loading={rmSvc.isPending}
        onConfirm={() => rmSvc.mutate(delSvc.id)} title={`Delete ${delSvc?.name}?`} description="Its dependencies and health-check history are removed." />
    </>
  );
}
