import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import { CheckCircle2, Cpu, Loader2, Radio, ShieldAlert } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { timeAgo } from "../lib/format";
import AgentSetup from "./AgentSetup";
import { Button, Callout, cx, Field, Input, Modal, Select, Textarea } from "./ui";

export const DISTROS = [
  { value: "ubuntu", label: "Ubuntu" }, { value: "debian", label: "Debian" }, { value: "fedora", label: "Fedora" },
  { value: "rhel", label: "Red Hat Enterprise Linux" }, { value: "rocky", label: "Rocky Linux" }, { value: "alma", label: "AlmaLinux" },
  { value: "centos", label: "CentOS Stream" }, { value: "opensuse", label: "openSUSE" }, { value: "other", label: "Other / not sure" },
];
const ENVS = ["production", "testing", "development", "other"].map((v) => ({ value: v, label: v[0].toUpperCase() + v.slice(1) }));
const EMPTY = { name: "", description: "", environment: "production", distro: "ubuntu", location: "", method: "agent",
  exporter_target: "", interval: "default" };
const STEPS = ["Server details", "Install the agent", "Verify connection"];

function Stepper({ step }) {
  return (
    <ol className="mb-5 flex items-center gap-2 text-xs" aria-label="Progress">
      {STEPS.map((s, i) => (
        <li key={s} className="flex min-w-0 flex-1 items-center gap-2" aria-current={i === step ? "step" : undefined}>
          <span className={cx("flex size-6 shrink-0 items-center justify-center rounded-full text-2xs font-semibold",
            i < step ? "bg-good text-white" : i === step ? "bg-accent text-white" : "bg-surface-3 text-muted")}>{i < step ? "✓" : i + 1}</span>
          <span className={cx("truncate", i === step ? "font-medium text-fg" : "text-muted")}>{s}</span>
          {i < STEPS.length - 1 && <span className="hidden h-px flex-1 bg-line sm:block" aria-hidden />}
        </li>
      ))}
    </ol>
  );
}

function MethodCard({ active, onClick, icon: Icon, title, text, badge }) {
  return (
    <button type="button" onClick={onClick} aria-pressed={active}
      className={cx("flex w-full gap-3 rounded-xl border-2 p-3 text-left transition", active ? "border-accent bg-accent-soft" : "border-line hover:border-line-strong")}>
      <Icon className={cx("mt-0.5 size-5 shrink-0", active ? "text-accent" : "text-muted")} aria-hidden />
      <span className="min-w-0">
        <span className="flex flex-wrap items-center gap-2 text-sm font-semibold text-fg">{title}{badge && <span className="rounded bg-good-soft px-1.5 py-0.5 text-2xs font-medium text-good-fg">{badge}</span>}</span>
        <span className="mt-0.5 block text-xs text-muted">{text}</span>
      </span>
    </button>
  );
}

/** Live connection check: polls the server until its agent has really reported in. */
export function ConnectionCheck({ serverId, onOpen }) {
  const q = useApi(["server", String(serverId)], `/api/servers/${serverId}`, { refetchInterval: (query) => (query.state.data?.agent_status === "connected" && query.state.data?.latest ? false : 3000) });
  const s = q.data;
  if (!s) return <div className="flex justify-center py-8 text-muted"><Loader2 className="size-6 animate-spin" aria-label="Loading" /></div>;
  const connected = s.agent_status === "connected";
  return (
    <div className="space-y-4" aria-live="polite">
      {connected ? (
        <div className="rounded-xl border border-good/40 bg-good-soft p-4">
          <p className="flex items-center gap-2 text-base font-semibold text-fg"><CheckCircle2 className="size-5 text-good-fg" aria-hidden />{s.name} is connected</p>
          <dl className="mt-3 grid grid-cols-2 gap-x-4 gap-y-2 text-sm">
            <div><dt className="text-2xs text-muted">Operating system</dt><dd className="text-fg">{s.os_name || "—"}</dd></div>
            <div><dt className="text-2xs text-muted">Kernel</dt><dd className="font-mono text-xs text-fg">{s.kernel || "—"}</dd></div>
            <div><dt className="text-2xs text-muted">Agent version</dt><dd className="text-fg">{s.agent_version || "—"}</dd></div>
            <div><dt className="text-2xs text-muted">Last contact</dt><dd className="text-fg">{timeAgo(s.last_heartbeat || s.last_report_at)}</dd></div>
          </dl>
          {!s.latest && <p className="mt-3 flex items-center gap-2 text-xs text-muted"><Loader2 className="size-3.5 animate-spin" aria-hidden />Waiting for the first metric report…</p>}
        </div>
      ) : s.agent_status === "auth_failed" ? (
        <Callout tone="crit" icon={ShieldAlert} title="The agent's token was rejected">
          The server ID or token was mistyped. Run the installer again and paste the token exactly, or create a new token from the server page.
        </Callout>
      ) : (
        <div className="flex items-center gap-3 rounded-xl border border-line bg-surface-2 p-4">
          <Loader2 className="size-5 shrink-0 animate-spin text-accent" aria-hidden />
          <div><p className="text-sm font-medium text-fg">Waiting for the agent to connect…</p>
            <p className="text-xs text-muted">Run the commands on the Linux server. This updates by itself — usually within a minute after the agent starts.</p></div>
        </div>
      )}
      {connected && <Button variant="primary" className="w-full" onClick={onOpen}>Open the server dashboard</Button>}
    </div>
  );
}

export default function AddServerWizard({ open, onClose }) {
  const settings = useApi("settings", "/api/settings");
  const nav = useNavigate();
  const [f, setF] = useState(EMPTY);
  const [err, setErr] = useState({});
  const [step, setStep] = useState(0);
  const [created, setCreated] = useState(null);
  useEffect(() => { if (open) { setF(EMPTY); setErr({}); setStep(0); setCreated(null); } }, [open]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = useAction((body) => api.post("/api/servers", body), {
    success: (d) => (d.agent_token ? "Server registered - now install the agent" : "Server registered"),
    invalidate: ["servers", "dashboard"],
    onSuccess: (d) => { if (d.agent_token) { setCreated(d); setStep(1); } else { onClose(); nav(`/servers/${d.id}`); } },
  });
  const submit = (e) => {
    e?.preventDefault();
    const e2 = {};
    if (f.name.trim().length < 2) e2.name = "At least 2 characters";
    if (f.method === "prometheus" && f.exporter_target && !/^[A-Za-z0-9_.\-[\]:]+:\d{1,5}$/.test(f.exporter_target)) e2.exporter_target = "Use host:port, e.g. 10.0.0.12:9100";
    setErr(e2);
    if (Object.keys(e2).length) return;
    const body = { name: f.name.trim(), description: f.description, environment: f.environment, distro: f.distro,
      location: f.location, source: f.method, exporter_target: f.method === "prometheus" ? f.exporter_target : "", kind: "linux" };
    if (f.interval !== "default") body.monitoring_interval_s = Number(f.interval);
    save.mutate(body);
  };
  const close = () => { onClose(); setCreated(null); };
  const defaultLabel = settings.data?.interval_options?.find((o) => o.value === settings.data?.monitoring_interval_s)?.label;

  let footer;
  if (step === 0) footer = <><Button onClick={close}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={submit}>Register server</Button></>;
  else if (step === 1) footer = <><Button onClick={close}>Finish later</Button><Button variant="primary" onClick={() => setStep(2)}>I ran the commands</Button></>;
  else footer = <><Button onClick={() => setStep(1)}>Back to the commands</Button><Button onClick={close}>Close</Button></>;

  return (
    <Modal open={open} onClose={close} size="lg" title={created ? `Connect ${created.name}` : "Add a server"}
      description={step === 0 ? "Register a Linux server. Monitoring starts once the agent on that server reports in." : undefined} footer={footer}>
      <Stepper step={step} />
      {step === 0 && (
        <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
          <Field label="Server name" required error={err.name}>{(id) => <Input id={id} value={f.name} onChange={set("name")} placeholder="web-01" autoFocus />}</Field>
          <Field label="Environment">{(id) => <Select id={id} value={f.environment} onChange={set("environment")} options={ENVS} />}</Field>
          <Field label="Linux distribution" hint="Used to show the right install commands.">{(id) => <Select id={id} value={f.distro} onChange={set("distro")} options={DISTROS} />}</Field>
          <Field label="Location or label" hint="Optional, e.g. Mumbai VPS, home lab">{(id) => <Input id={id} value={f.location} onChange={set("location")} />}</Field>
          <div className="space-y-2 sm:col-span-2">
            <p className="text-xs font-medium text-muted">How should Vorzex get this server's data?</p>
            <div className="grid gap-2 sm:grid-cols-2">
              <MethodCard active={f.method === "agent"} onClick={() => setF({ ...f, method: "agent" })} icon={Radio} badge="Recommended"
                title="Vorzex agent" text="One command on the server. Works behind any firewall or NAT: no open port, public IP or tunnel." />
              <MethodCard active={f.method === "prometheus"} onClick={() => setF({ ...f, method: "prometheus" })} icon={Cpu}
                title="Prometheus Node Exporter" text="Advanced: Vorzex must be able to reach the exporter's host:port over the network." />
            </div>
          </div>
          {f.method === "prometheus" && (
            <Field label="Node Exporter target" error={err.exporter_target} className="sm:col-span-2" hint="host:port reachable from the Prometheus container, e.g. 10.0.0.12:9100">
              {(id) => <Input id={id} value={f.exporter_target} onChange={set("exporter_target")} placeholder="10.0.0.12:9100" className="font-mono" />}
            </Field>
          )}
          <Field label="Monitoring interval" className="sm:col-span-2" hint="How often metrics are collected and sent. Change it any time - the agent picks it up without reinstalling.">
            {(id) => <Select id={id} value={f.interval} onChange={set("interval")}
              options={[{ value: "default", label: `Use global default (${defaultLabel || "5 minutes"})` },
                ...(settings.data?.interval_options || []).map((o) => ({ value: String(o.value), label: o.label }))]} />}
          </Field>
          <Field label="Description" className="sm:col-span-2" hint="Optional">{(id) => <Textarea id={id} value={f.description} onChange={set("description")} className="font-sans text-sm" />}</Field>
          <button type="submit" className="hidden" />
        </form>
      )}
      {step === 1 && created && <AgentSetup setup={created.setup} token={created.agent_token} />}
      {step === 2 && created && <ConnectionCheck serverId={created.id} onOpen={() => { close(); nav(`/servers/${created.id}`); }} />}
    </Modal>
  );
}
