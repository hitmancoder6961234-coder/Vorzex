import { useEffect, useState } from "react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { Button, Field, Input, Modal, Select } from "./ui";

export const SERVICE_KINDS = ["application", "backend", "database", "container", "storage", "infrastructure"];

export default function ServiceForm({ open, onClose, service, defaultServerId }) {
  const servers = useApi("servers", "/api/servers");
  const [f, setF] = useState({});
  const [error, setError] = useState("");
  useEffect(() => {
    if (open) { setError(""); setF(service ? { ...service, server_id: service.server_id ?? "" } : { name: "", kind: "application", health_url: "", server_id: defaultServerId ?? "" }); }
  }, [open, service, defaultServerId]);
  const save = useAction((b) => (service ? api.patch(`/api/services/${service.id}`, b) : api.post("/api/services", b)),
    { success: service ? "Service updated" : "Service added", invalidate: ["services", "dependencies", "server", "servers"], onSuccess: onClose });
  const submit = () => {
    if ((f.name || "").trim().length < 2) return setError("Name must have at least 2 characters");
    if (f.health_url && !/^https?:\/\/\S+$/.test(f.health_url)) return setError("Health URL must start with http:// or https://");
    save.mutate({ name: f.name.trim(), kind: f.kind, health_url: f.health_url || "", server_id: f.server_id ? Number(f.server_id) : null });
  };
  return (
    <Modal open={open} onClose={onClose} title={service ? "Edit service" : "Add service"}
      footer={<><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={save.isPending} onClick={submit}>Save</Button></>}>
      <div className="grid gap-4 sm:grid-cols-2">
        <Field label="Name" required>{(id) => <Input id={id} value={f.name || ""} onChange={(e) => setF({ ...f, name: e.target.value })} />}</Field>
        <Field label="Type">{(id) => <Select id={id} value={f.kind} onChange={(e) => setF({ ...f, kind: e.target.value })} options={SERVICE_KINDS.map((k) => ({ value: k, label: k[0].toUpperCase() + k.slice(1) }))} />}</Field>
        <Field label="Runs on server" className="sm:col-span-2">{(id) => <Select id={id} value={f.server_id ?? ""} onChange={(e) => setF({ ...f, server_id: e.target.value })}
          options={[{ value: "", label: "— Not attached —" }, ...(servers.data || []).map((s) => ({ value: s.id, label: s.name }))]} />}</Field>
        <Field label="Health check URL" className="sm:col-span-2" hint="Optional. Probed every minute; drives response time, error rate and availability.">
          {(id) => <Input id={id} value={f.health_url || ""} onChange={(e) => setF({ ...f, health_url: e.target.value })} placeholder="http://10.0.0.12:8080/health" className="font-mono" />}
        </Field>
      </div>
      {error && <p className="mt-3 text-sm text-crit-fg">{error}</p>}
    </Modal>
  );
}
