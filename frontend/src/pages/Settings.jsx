import { useEffect, useState } from "react";
import { useSearchParams } from "react-router-dom";
import { Mail, RefreshCw } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { timeAgo } from "../lib/format";
import { Button, Callout, Card, CardHeader, Field, Input, LoadingBlock, PageHeader, Select, StatusBadge, StatusDot, Tabs, Toggle } from "../components/ui";

function Monitoring({ s, isAdmin }) {
  const [v, setV] = useState(s.monitoring_interval_s);
  const save = useAction((b) => api.put("/api/settings/monitoring", b), { success: (d) => `Interval saved — applied ${d.applied}`, invalidate: ["settings", "servers"] });
  return (
    <Card>
      <CardHeader title="Monitoring interval" subtitle="Global default for routine metric collection. Servers can override it in Server Management." />
      <div className="space-y-4 px-4 pb-5 pt-4 sm:px-5">
        <div role="radiogroup" className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">
          {s.interval_options.map((o) => (
            <label key={o.value} className={`flex cursor-pointer items-center gap-3 rounded-lg border p-3 text-sm transition ${v === o.value ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong"} ${!isAdmin && "cursor-not-allowed opacity-60"}`}>
              <input type="radio" name="interval" className="accent-[var(--accent)]" checked={v === o.value} disabled={!isAdmin} onChange={() => setV(o.value)} />
              <span><span className="font-medium text-fg">{o.label.split(" — ")[0]}</span><span className="block text-xs text-muted">{o.label.split(" — ")[1]}</span></span>
            </label>
          ))}
        </div>
        <Callout tone="neutral">Routine collection follows this interval. Lightweight health checks and critical-event detection run every minute independently, and critical events start an investigation immediately. Expensive ML inference runs once per routine cycle, never on every reading.</Callout>
        {isAdmin && <Button variant="primary" loading={save.isPending} disabled={v === s.monitoring_interval_s} onClick={() => save.mutate({ monitoring_interval_s: v })}>Save interval</Button>}
      </div>
    </Card>
  );
}

function Thresholds({ s, isAdmin }) {
  const [t, setT] = useState(s.thresholds);
  const save = useAction((b) => api.put("/api/settings/thresholds", b), { success: "Thresholds saved", invalidate: ["settings"] });
  const fields = [["cpu_warning", "CPU warning %"], ["cpu_critical", "CPU critical %"], ["mem_warning", "Memory warning %"], ["mem_critical", "Memory critical %"],
    ["disk_warning", "Disk warning %"], ["disk_critical", "Disk critical %"], ["resp_ms_warning", "Response time warning (ms)"], ["err_rate_warning", "Error rate warning %"]];
  return (
    <Card>
      <CardHeader title="Alert thresholds" subtitle="Static thresholds for alerts. Anomaly detection uses each server’s own baseline instead." />
      <div className="grid gap-4 px-4 pb-5 pt-4 sm:grid-cols-2 sm:px-5 lg:grid-cols-4">
        {fields.map(([k, l]) => <Field key={k} label={l}>{(id) => <Input id={id} type="number" value={t[k]} disabled={!isAdmin} onChange={(e) => setT({ ...t, [k]: Number(e.target.value) })} />}</Field>)}
        {isAdmin && <div className="sm:col-span-2 lg:col-span-4"><Button variant="primary" loading={save.isPending} onClick={() => save.mutate(t)}>Save thresholds</Button></div>}
      </div>
    </Card>
  );
}

function Notifications({ s, isAdmin }) {
  const [n, setN] = useState({ notify_min_level: s.notify_min_level, notify_email_enabled: s.notify_email_enabled, notify_email_min_level: s.notify_email_min_level });
  const save = useAction((b) => api.put("/api/settings/notifications", b), { success: "Notification settings saved", invalidate: ["settings"] });
  const test = useAction(() => api.post("/api/settings/notifications/test-email"), { success: "Test e-mail sent" });
  const levels = [{ value: "info", label: "Informational and above" }, { value: "warning", label: "Warning and above" }, { value: "critical", label: "Critical only" }];
  return (
    <Card>
      <CardHeader title="Notifications" subtitle="Choose which events create notifications. E-mail uses your own SMTP server (no paid service)." />
      <div className="space-y-4 px-4 pb-5 pt-4 sm:px-5">
        <Field label="In-app notifications">{(id) => <Select id={id} className="sm:w-72" value={n.notify_min_level} disabled={!isAdmin} onChange={(e) => setN({ ...n, notify_min_level: e.target.value })} options={levels} />}</Field>
        <Toggle checked={n.notify_email_enabled} disabled={!isAdmin || !s.email_configured} onChange={(v) => setN({ ...n, notify_email_enabled: v })} label="Send e-mail notifications" />
        {!s.email_configured && <Callout tone="neutral">E-mail is optional and not configured. Set SMTP_HOST, SMTP_FROM and SMTP_TO (plus credentials) in docker-compose.yml to enable it.</Callout>}
        {n.notify_email_enabled && <Field label="E-mail level">{(id) => <Select id={id} className="sm:w-72" value={n.notify_email_min_level} onChange={(e) => setN({ ...n, notify_email_min_level: e.target.value })} options={levels} />}</Field>}
        {isAdmin && <div className="flex flex-wrap gap-2">
          <Button variant="primary" loading={save.isPending} onClick={() => save.mutate(n)}>Save</Button>
          {s.email_configured && <Button icon={Mail} loading={test.isPending} onClick={() => test.mutate()}>Send test e-mail</Button>}
        </div>}
      </div>
    </Card>
  );
}

function Health() {
  const q = useApi("system-health", "/api/system/health", { refetchInterval: 30000 });
  return (
    <Card>
      <CardHeader title="Platform self-monitoring" subtitle="Distinguishes a failure of Vorzex’s own components from a failure of your infrastructure."
        action={<Button size="sm" icon={RefreshCw} onClick={() => q.refetch()} loading={q.isFetching}>Refresh</Button>} />
      {q.isLoading ? <LoadingBlock /> : (
        <ul className="mt-3 divide-y divide-line">
          {q.data.components.map((c) => (
            <li key={c.name} className="flex flex-wrap items-center gap-3 px-4 py-3 sm:px-5">
              <StatusDot status={c.status === "not_used" ? "unknown" : c.status} pulse />
              <span className="w-44 font-medium text-fg">{c.name}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-muted" title={c.detail}>{c.detail}</span>
              {c.last_run && <span className="text-xs text-faint">{timeAgo(c.last_run)}</span>}
              <StatusBadge status={c.status} />
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function Account() {
  const { user, refresh } = useAuth();
  const [f, setF] = useState({ current_password: "", new_password: "", confirm: "" });
  const save = useAction((b) => api.post("/api/auth/change-password", b), { success: "Password changed — other sessions were signed out", onSuccess: () => { setF({ current_password: "", new_password: "", confirm: "" }); refresh(); } });
  const logoutAll = useAction(() => api.post("/api/auth/logout-all"), { success: "Signed out of all sessions", onSuccess: () => window.location.assign("/login") });
  const mismatch = f.confirm && f.confirm !== f.new_password;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Change password" subtitle={`Signed in as ${user?.username} (${user?.role})`} />
        <form className="space-y-4 px-4 pb-5 pt-4 sm:px-5" onSubmit={(e) => { e.preventDefault(); save.mutate({ current_password: f.current_password, new_password: f.new_password }); }}>
          <Field label="Current password">{(id) => <Input id={id} type="password" autoComplete="current-password" value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} />}</Field>
          <Field label="New password" hint="At least 10 characters">{(id) => <Input id={id} type="password" autoComplete="new-password" value={f.new_password} onChange={(e) => setF({ ...f, new_password: e.target.value })} />}</Field>
          <Field label="Confirm new password" error={mismatch ? "Passwords do not match" : ""}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />}</Field>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!f.current_password || f.new_password.length < 10 || mismatch || !f.confirm}>Change password</Button>
        </form>
      </Card>
      <Card>
        <CardHeader title="Sessions" />
        <div className="px-4 pb-5 pt-3 text-sm text-muted sm:px-5">
          <p>Sessions are stored in a secure httpOnly cookie and expire automatically. Signing out everywhere invalidates every existing session token.</p>
          <Button className="mt-4" variant="danger-outline" loading={logoutAll.isPending} onClick={() => logoutAll.mutate()}>Sign out of all sessions</Button>
        </div>
      </Card>
    </div>
  );
}

export default function Settings() {
  const { isAdmin } = useAuth();
  const [params, setParams] = useSearchParams();
  const tab = params.get("tab") || "monitoring";
  const q = useApi("settings", "/api/settings");
  const [key, setKey] = useState(0);
  useEffect(() => { setKey((k) => k + 1); }, [q.dataUpdatedAt]);
  return (
    <>
      <PageHeader title="Settings" description={q.data ? `Vorzex v${q.data.version}` : undefined} />
      <Tabs value={tab} onChange={(t) => setParams({ tab: t })} tabs={[{ value: "monitoring", label: "Monitoring" }, { value: "thresholds", label: "Thresholds" },
        { value: "notifications", label: "Notifications" }, { value: "health", label: "System health" }, { value: "account", label: "Account" }]} />
      {q.isLoading ? <Card><LoadingBlock /></Card> : q.data && (
        <div key={key}>
          {tab === "monitoring" && <Monitoring s={q.data} isAdmin={isAdmin} />}
          {tab === "thresholds" && <Thresholds s={q.data} isAdmin={isAdmin} />}
          {tab === "notifications" && <Notifications s={q.data} isAdmin={isAdmin} />}
          {tab === "health" && <Health />}
          {tab === "account" && <Account />}
        </div>
      )}
    </>
  );
}
