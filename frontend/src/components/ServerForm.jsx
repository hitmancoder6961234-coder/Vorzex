import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { Button, Field, Input, Modal, Select, Textarea } from "./ui";
import { DISTROS } from "./AddServerWizard";

const EMPTY = { name: "", hostname: "", kind: "linux", environment: "production", exporter_target: "", description: "", interval: "default", distro: "", location: "" };

export default function ServerForm({ open, onClose, server, onSaved }) {
  const settings = useApi("settings", "/api/settings");
  const [f, setF] = useState(EMPTY);
  const [err, setErr] = useState({});
  useEffect(() => {
    if (open) {
      setErr({});
      setF(server ? { ...EMPTY, ...server, interval: server.uses_default_interval ? "default" : String(server.monitoring_interval_s) } : EMPTY);
    }
  }, [open, server]);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const save = useAction(
    (body) => (server ? api.patch(`/api/servers/${server.id}`, body) : api.post("/api/servers", body)),
    { success: server ? "Server updated" : "Server registered — Prometheus picks it up automatically", invalidate: ["servers", "dashboard"],
      onSuccess: (d) => { onSaved?.(d); onClose(); } },
  );
  const submit = (e) => {
    e?.preventDefault();
    const e2 = {};
    if (f.name.trim().length < 2) e2.name = "At least 2 characters";
    if (f.exporter_target && !/^[A-Za-z0-9_.\-[\]:]+:\d{1,5}$/.test(f.exporter_target)) e2.exporter_target = "Use host:port, e.g. 10.0.0.12:9100";
    setErr(e2);
    if (Object.keys(e2).length) return;
    const body = { name: f.name.trim(), hostname: f.hostname, kind: f.kind, environment: f.environment, description: f.description, distro: f.distro || "", location: f.location || "" };
    if (server?.source !== "agent") body.exporter_target = f.exporter_target;
    if (f.interval === "default") { if (server) body.use_default_interval = true; } else body.monitoring_interval_s = Number(f.interval);
    save.mutate(body);
  };
  const defaultLabel = settings.data?.interval_options?.find((o) => o.value === settings.data?.monitoring_interval_s)?.label;
  return (
    <Modal open={open} onClose={onClose} size="lg" title={server ? `Edit ${server.name}` : "Register server"}
      description={server?.source === "agent" ? "Changes reach the agent automatically - no reinstall needed." : "Linux servers and Docker hosts are monitored through a Node Exporter endpoint."}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={submit}>{server ? "Save changes" : "Register"}</Button></>}>
      <form onSubmit={submit} className="grid gap-4 sm:grid-cols-2">
        <Field label="Display name" required error={err.name}>{(id) => <Input id={id} value={f.name} onChange={set("name")} placeholder="web-01" />}</Field>
        <Field label="Hostname / IP">{(id) => <Input id={id} value={f.hostname} onChange={set("hostname")} placeholder="web-01.internal" />}</Field>
        <Field label="Type">{(id) => <Select id={id} value={f.kind} onChange={set("kind")} options={[{ value: "linux", label: "Linux server" }, { value: "docker", label: "Docker host" }]} />}</Field>
        <Field label="Environment">{(id) => <Input id={id} value={f.environment} onChange={set("environment")} />}</Field>
        <Field label="Location or label">{(id) => <Input id={id} value={f.location || ""} onChange={set("location")} />}</Field>
        <Field label="Linux distribution">{(id) => <Select id={id} value={f.distro || ""} onChange={set("distro")} options={[{ value: "", label: "Not set" }, ...DISTROS]} />}</Field>
        {server?.source !== "agent" && <Field label="Node Exporter target" error={err.exporter_target} className="sm:col-span-2"
          hint="host:port reachable from the Prometheus container, e.g. 10.0.0.12:9100. Leave empty to register without metrics.">
          {(id) => <Input id={id} value={f.exporter_target} onChange={set("exporter_target")} placeholder="10.0.0.12:9100" className="font-mono" />}
        </Field>}
        <Field label="Monitoring interval" className="sm:col-span-2" hint="Only predefined intervals are allowed. Critical events are still detected within a minute.">
          {(id) => <Select id={id} value={f.interval} onChange={set("interval")}
            options={[{ value: "default", label: `Use global default (${defaultLabel || "5 minutes"})` },
              ...(settings.data?.interval_options || []).map((o) => ({ value: String(o.value), label: o.label }))]} />}
        </Field>
        <Field label="Description" className="sm:col-span-2">{(id) => <Textarea id={id} value={f.description} onChange={set("description")} className="font-sans text-sm" />}</Field>
        <button type="submit" className="hidden" />
      </form>
    </Modal>
  );
}
