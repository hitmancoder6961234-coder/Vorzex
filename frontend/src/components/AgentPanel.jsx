import { useState } from "react";
import { Ban, Cpu, KeyRound, MemoryStick, Radio, Terminal } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { fmtBytes, fmtTime, timeAgo } from "../lib/format";
import AgentSetup, { TokenBox } from "./AgentSetup";
import { Button, Callout, Card, CardHeader, ConfirmDialog, EmptyState, KeyValue, LoadingBlock, Modal, StatusBadge } from "./ui";

const fmtUptime = (bootTime) => {
  if (!bootTime) return "—";
  const s = Date.now() / 1000 - bootTime;
  const d = Math.floor(s / 86400), h = Math.floor((s % 86400) / 3600);
  return d ? `${d} d ${h} h` : `${h} h ${Math.floor((s % 3600) / 60)} min`;
};

/** Connection, identity and token management of an agent-monitored server. */
export function AgentPanel({ server: s, canEdit }) {
  const [setupOpen, setSetupOpen] = useState(false);
  const [confirm, setConfirm] = useState(null);
  const [fresh, setFresh] = useState(null);
  const setup = useApi(["agent-setup", s.id], `/api/servers/${s.id}/agent-setup`, { enabled: setupOpen && canEdit });
  const inv = [["server", String(s.id)], "servers"];
  const rotate = useAction(() => api.post(`/api/servers/${s.id}/agent-token`), {
    success: "New token created - the old one no longer works", invalidate: inv,
    onSuccess: (d) => { setConfirm(null); setFresh(d); },
  });
  const revoke = useAction(() => api.del(`/api/servers/${s.id}/agent-token`), { success: "Agent token revoked", invalidate: inv, onSuccess: () => setConfirm(null) });
  const info = s.system_info || {};
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader icon={Radio} title={<span className="flex flex-wrap items-center gap-2">Agent connection <StatusBadge status={s.agent_status || "pending_setup"} /></span>}
          subtitle="The agent on this server sends its data to Vorzex over HTTPS. No inbound connection is used."
          action={canEdit && <Button size="sm" icon={Terminal} onClick={() => setSetupOpen(true)}>Setup instructions</Button>} />
        <div className="space-y-3 px-4 pb-5 pt-3 sm:px-5">
          {s.agent_status === "auth_failed" && <Callout tone="crit" title="Token rejected">An agent tried to connect with a wrong token. Create a new token and run the installer again.</Callout>}
          {s.agent_status === "offline" && <Callout tone="crit" title="Not reporting">{s.status_reason}. The server, its network or the <span className="font-mono text-xs">vorzex-agent</span> service may be down.</Callout>}
          {s.agent_status === "pending_setup" && <Callout tone="info" title="Waiting for the agent">Install the agent with the setup instructions. This page updates by itself.</Callout>}
          {s.agent_error && <Callout tone="warn" title="The agent reported problems collecting some data">{s.agent_error}</Callout>}
          <KeyValue items={[
            ["Server ID", <span className="font-mono">{s.id}</span>],
            ["Agent version", s.agent_version || "—"],
            ["Last heartbeat", s.last_heartbeat ? `${timeAgo(s.last_heartbeat)} (${fmtTime(s.last_heartbeat)})` : "never"],
            ["Last metric report", s.last_report_at ? timeAgo(s.last_report_at) : "never"],
            ["Connected since", s.first_contact_at ? fmtTime(s.first_contact_at) : "—"],
            ["Monitoring interval", `${s.effective_interval_s / 60} min${s.uses_default_interval ? " (default)" : ""}`],
            ["Token", s.agent_token_hint ? <span className="font-mono">{s.agent_token_hint}</span> : "none"],
            ["Token created", s.agent_token_created_at ? fmtTime(s.agent_token_created_at) : "—"],
          ]} />
          {canEdit && <div className="flex flex-wrap gap-2 pt-1">
            <Button size="sm" icon={KeyRound} onClick={() => setConfirm("rotate")}>New token</Button>
            {s.agent_status !== "revoked" && <Button size="sm" variant="danger-outline" icon={Ban} onClick={() => setConfirm("revoke")}>Revoke token</Button>}
          </div>}
        </div>
      </Card>
      <Card>
        <CardHeader title="System" subtitle="Reported by the agent" />
        <div className="px-4 pb-5 pt-3 sm:px-5">
          {!s.os_name ? <p className="text-sm text-muted">Appears after the agent's first heartbeat.</p> : (
            <KeyValue items={[
              ["Operating system", s.os_name], ["Kernel", <span className="font-mono text-xs">{s.kernel}</span>],
              ["Architecture", s.arch], ["Hostname", info.hostname || s.hostname || "—"],
              ["CPU", `${info.cpu_cores || s.cpu_cores || "?"} cores${info.cpu_model ? ` · ${info.cpu_model}` : ""}`],
              ["Memory", fmtBytes(info.mem_total)], ["Disk (root)", fmtBytes(info.disk_total)], ["Uptime", fmtUptime(info.boot_time)],
              ["Network", (info.interfaces || []).map((i) => `${i.name} (${i.state})`).join(", ") || "—"],
              ["System events", info.events_supported ? "Read from the systemd journal" : "Not available on this server"],
            ]} />
          )}
        </div>
      </Card>
      <Modal open={setupOpen} onClose={() => setSetupOpen(false)} size="lg" title={`Install the agent on ${s.name}`}
        description="Run these on the Linux server. You need the token: if you no longer have it, create a new one."
        footer={<Button onClick={() => setSetupOpen(false)}>Close</Button>}>
        {setup.isLoading ? <LoadingBlock rows={4} /> : <AgentSetup setup={setup.data} />}
      </Modal>
      <Modal open={!!fresh} onClose={() => setFresh(null)} size="lg" title="New agent token"
        description="Put it on the server by running the installer again (it keeps everything else)."
        footer={<Button variant="primary" onClick={() => setFresh(null)}>Done</Button>}>
        {fresh && <AgentSetup setup={fresh.setup} token={fresh.agent_token} />}
      </Modal>
      <ConfirmDialog open={confirm === "rotate"} onClose={() => setConfirm(null)} onConfirm={() => rotate.mutate()} loading={rotate.isPending}
        title="Create a new agent token?" description="The current token stops working immediately. The agent reconnects after you install the new token on the server." confirmLabel="Create new token" />
      <ConfirmDialog open={confirm === "revoke"} onClose={() => setConfirm(null)} onConfirm={() => revoke.mutate()} loading={revoke.isPending} danger
        title="Revoke the agent token?" description="The agent on this server can no longer send data until you create a new token." confirmLabel="Revoke" />
    </div>
  );
}

function ProcTable({ rows, sortKey }) {
  if (!rows?.length) return <p className="px-4 py-3 text-sm text-muted sm:px-5">No data.</p>;
  return (
    <div className="overflow-x-auto scroll-thin">
      <table className="w-full text-sm">
        <thead><tr className="border-b border-line text-left text-2xs uppercase tracking-wide text-muted">
          <th className="px-4 py-2 font-medium sm:pl-5">Process</th><th className="px-2 py-2 font-medium">PID</th>
          <th className="px-2 py-2 text-right font-medium">CPU</th><th className="px-2 py-2 text-right font-medium">Memory</th>
          <th className="px-4 py-2 text-right font-medium sm:pr-5">Started</th></tr></thead>
        <tbody>
          {rows.map((p) => (
            <tr key={p.pid} className="border-b border-line last:border-0">
              <td className="max-w-40 truncate px-4 py-2 font-medium text-fg sm:pl-5">{p.name}</td>
              <td className="px-2 py-2 font-mono text-xs text-muted">{p.pid}</td>
              <td className={`px-2 py-2 text-right tabular ${sortKey === "cpu" ? "font-semibold text-fg" : "text-muted"}`}>{p.cpu_pct.toFixed(1)}%</td>
              <td className={`px-2 py-2 text-right tabular ${sortKey === "mem" ? "font-semibold text-fg" : "text-muted"}`}>{fmtBytes(p.rss)}</td>
              <td className="whitespace-nowrap px-4 py-2 text-right text-xs text-muted sm:pr-5">{p.started_at ? timeAgo(new Date(p.started_at * 1000).toISOString()) : "—"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** Busiest processes from the latest agent report. CPU % is of one core (200% = two full cores). */
export function ProcessesCard({ server: s }) {
  const q = useApi(["processes", s.id], `/api/servers/${s.id}/processes`, { refetchInterval: 60000 });
  const snap = q.data?.snapshot;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      {q.isLoading ? <Card className="lg:col-span-2"><LoadingBlock rows={3} /></Card> : !snap ? (
        <Card className="lg:col-span-2"><EmptyState icon={Cpu} title="No process data yet" description="Process lists come with the agent's metric reports." /></Card>
      ) : <>
        <Card><CardHeader icon={Cpu} title="Top CPU processes" subtitle={`${snap.total ?? "?"} processes · ${timeAgo(snap.ts)} · % of one core`} /><div className="mt-2"><ProcTable rows={snap.top_cpu} sortKey="cpu" /></div></Card>
        <Card><CardHeader icon={MemoryStick} title="Top memory processes" subtitle={`reported ${timeAgo(snap.ts)}`} /><div className="mt-2"><ProcTable rows={snap.top_mem} sortKey="mem" /></div></Card>
      </>}
    </div>
  );
}
