import { useMemo, useState } from "react";
import { Check, Crown, KeyRound, ShieldCheck, ShieldMinus, ShieldPlus, SlidersHorizontal, Trash2, UserCog, Wand2 } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtTime, timeAgo } from "../lib/format";
import DataTable from "../components/DataTable";
import {
  Badge, Button, Callout, Card, CardHeader, ConfirmDialog, EmptyState, Field, IconButton, Input, Modal, PageHeader, QueryState,
  RoleBadge, Segmented, Select, StatusBadge, cx,
} from "../components/ui";

const EMPTY = { username: "", full_name: "", email: "", password: "" };

// Short names for the permission keys the server defines (descriptions come from /api/auth/permissions).
export const PERM_LABEL = { servers: "Servers & services", incidents: "Alerts & incidents", settings: "Settings", ml: "AI model API",
  data: "Data management", users: "Viewer accounts", audit: "Audit logs" };
const PRESETS = [
  ["Full access", ["servers", "incidents", "settings", "ml", "data", "users", "audit"]],
  ["Operations", ["servers", "incidents"]],
  ["Read-only", []],
];
const DEFAULT_PERMS = ["servers", "incidents"];

function PermissionPicker({ value, onChange, catalogue }) {
  const toggle = (k) => onChange(value.includes(k) ? value.filter((x) => x !== k) : [...value, k]);
  const same = (a, b) => a.length === b.length && a.every((x) => b.includes(x));
  return (
    <div>
      <div className="mb-3 flex flex-wrap gap-2">
        {PRESETS.map(([label, perms]) => (
          <button key={label} type="button" onClick={() => onChange(perms)}
            className={cx("h-9 rounded-lg border px-3 text-xs font-medium transition",
              same(value, perms) ? "border-accent bg-accent-soft text-accent" : "border-line-strong text-muted hover:bg-surface-3")}>{label}</button>
        ))}
      </div>
      <ul className="divide-y divide-line overflow-hidden rounded-xl border border-line">
        {(catalogue || []).map((c) => {
          const on = value.includes(c.key);
          return (
            <li key={c.key}>
              <label className="flex min-h-14 cursor-pointer items-start gap-3 px-3 py-2.5 hover:bg-surface-2">
                <input type="checkbox" className="sr-only" checked={on} onChange={() => toggle(c.key)} />
                <span aria-hidden className={cx("mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-md border transition",
                  on ? "border-accent bg-accent text-white" : "border-line-strong bg-surface")}>{on && <Check className="size-3.5" />}</span>
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-fg">{PERM_LABEL[c.key] || c.key}</span>
                  <span className="block text-xs text-muted">{c.description}</span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>
      <p className="mt-2 text-xs text-muted">Every administrator can always view dashboards, alerts and reports. Adding or removing administrators stays with you, the owner.</p>
    </div>
  );
}

function randomPassword() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz23456789";
  const buf = new Uint32Array(16);
  crypto.getRandomValues(buf);
  return Array.from(buf, (n) => chars[n % chars.length]).join("");
}

function Person({ u, me }) {
  return (
    <div className="min-w-0">
      <p className="truncate font-medium">{u.full_name || u.username} {u.id === me?.id && <Badge tone="info">you</Badge>}</p>
      <p className="truncate text-xs text-muted">{u.username}{u.email && ` · ${u.email}`}</p>
    </div>
  );
}

export default function Admins() {
  const { user: me, isOwner } = useAuth();
  const q = useApi("users", "/api/users");
  const cat = useApi("perm-catalogue", "/api/auth/permissions", { staleTime: Infinity });
  const [perms, setPerms] = useState(DEFAULT_PERMS);
  const [permEdit, setPermEdit] = useState(null); // { user, perms }
  const users = q.data || [];
  const owner = users.find((u) => u.role === "owner");
  const admins = users.filter((u) => u.role === "admin");
  const viewers = users.filter((u) => u.role === "viewer" && u.is_active);

  const [open, setOpen] = useState(false);
  const [mode, setMode] = useState("new");
  const [f, setF] = useState(EMPTY);
  const [promoteId, setPromoteId] = useState("");
  const [reset, setReset] = useState(null);
  const [pw, setPw] = useState("");
  const [confirm, setConfirm] = useState(null); // { kind: "remove" | "demote", user }
  const close = () => { setOpen(false); setF(EMPTY); setPromoteId(""); setMode("new"); setPerms(DEFAULT_PERMS); };

  const create = useAction(async (b) => {
    const u = await api.post("/api/users", { username: b.username, full_name: b.full_name, password: b.password, role: "admin", permissions: perms });
    return u;
  }, { success: (u) => `${u.username} is now an administrator — they must change the password at first sign-in`, invalidate: ["users"], onSuccess: close });
  const patch = useAction(({ id, ...b }) => api.patch(`/api/users/${id}`, b), { success: "Administrator updated", invalidate: ["users"], onSuccess: () => { setReset(null); setPw(""); setConfirm(null); setPermEdit(null); close(); } });
  const rm = useAction((id) => api.del(`/api/users/${id}`), { success: "Administrator removed", invalidate: ["users"], onSuccess: () => setConfirm(null) });

  const validNew = /^[a-zA-Z0-9_.@-]{3,64}$/.test(f.username) && f.password.length >= 10;
  const columns = useMemo(() => [
    { key: "user", header: "Administrator", mobile: "title", render: (u) => <Person u={u} me={me} /> },
    { key: "status", header: "Status", render: (u) => <StatusBadge status={u.is_active ? "healthy" : "offline"} label={u.is_active ? "Active" : "Disabled"} /> },
    { key: "perms", header: "Can do", render: (u) => (u.permissions || []).length === 0 ? <Badge>View only</Badge>
      : (u.permissions || []).length === 7 ? <Badge tone="info">Full access</Badge>
      : <span className="flex flex-wrap gap-1">{u.permissions.map((k) => <Badge key={k}>{PERM_LABEL[k] || k}</Badge>)}</span> },
    { key: "pw", header: "Password", render: (u) => u.must_change_password ? <Badge tone="warn">Initial — not changed</Badge> : <Badge tone="good">Set by user</Badge> },
    { key: "created", header: "Added", render: (u) => <span className="text-muted">{fmtTime(u.created_at)}</span> },
    { key: "login", header: "Last sign-in", render: (u) => <span className="text-muted" title={fmtTime(u.last_login)}>{u.last_login ? timeAgo(u.last_login) : "Never"}</span> },
    ...(isOwner ? [{ key: "a", header: <span className="sr-only">Actions</span>, align: "right", render: (u) => (
      <div className="flex justify-end gap-1">
        <IconButton label={`Edit what ${u.username} can do`} icon={SlidersHorizontal} onClick={() => setPermEdit({ user: u, perms: u.permissions || [] })} />
        <IconButton label={`Reset password for ${u.username}`} icon={KeyRound} onClick={() => setReset(u)} />
        <IconButton label={u.is_active ? `Disable ${u.username}` : `Enable ${u.username}`} icon={UserCog} onClick={() => patch.mutate({ id: u.id, is_active: !u.is_active })} />
        <IconButton label={`Make ${u.username} a viewer`} icon={ShieldMinus} onClick={() => setConfirm({ kind: "demote", user: u })} />
        <IconButton label={`Remove ${u.username}`} icon={Trash2} className="hover:text-crit-fg" onClick={() => setConfirm({ kind: "remove", user: u })} />
      </div>) }] : []),
  ], [isOwner, me, patch]);

  return (
    <>
      <PageHeader title="Administrators"
        description="Administrators can change servers, monitoring settings, the AI model connection and data. Only the owner can add or remove them."
        actions={isOwner && <Button variant="primary" icon={ShieldPlus} onClick={() => setOpen(true)}>Add administrator</Button>} />

      {!isOwner && <Callout className="mb-4" tone="neutral" title="Read-only">Only the owner can add, change or remove administrators.</Callout>}

      {owner && (
        <Card className="mb-4">
          <div className="flex flex-col gap-3 px-4 py-4 sm:flex-row sm:items-center sm:px-5">
            <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-demo-soft text-demo"><Crown className="size-5" aria-hidden /></span>
            <div className="min-w-0 flex-1"><Person u={owner} me={me} /></div>
            <div className="flex flex-wrap items-center gap-2 text-xs text-muted">
              <RoleBadge role="owner" />
              <span>Last sign-in {owner.last_login ? timeAgo(owner.last_login) : "never"}</span>
            </div>
          </div>
        </Card>
      )}

      <Card>
        <CardHeader title={`Administrators (${admins.length})`} icon={ShieldCheck} subtitle="Changing a role, disabling an account or resetting a password signs that person out everywhere." />
        <div className="mt-3">
          <QueryState query={q}>
            {admins.length ? <DataTable rows={admins} columns={columns} /> : (
              <EmptyState icon={ShieldCheck} title="No administrators yet"
                description={isOwner ? "You are the only person with full access. Add an administrator to share the work." : "The owner has not added any administrators."}
                action={isOwner && <Button variant="primary" icon={ShieldPlus} onClick={() => setOpen(true)}>Add administrator</Button>} />
            )}
          </QueryState>
        </div>
      </Card>

      <Modal open={open} onClose={close} title="Add administrator" description="Create a new administrator account, or give an existing viewer administrator rights."
        footer={<>
          <Button onClick={close}>Cancel</Button>
          {mode === "new"
            ? <Button variant="primary" loading={create.isPending} disabled={!validNew} onClick={() => create.mutate(f)}>Create administrator</Button>
            : <Button variant="primary" loading={patch.isPending} disabled={!promoteId} onClick={() => patch.mutate({ id: Number(promoteId), role: "admin", permissions: perms })}>Make administrator</Button>}
        </>}>
        <Segmented className="mb-4" value={mode} onChange={setMode} options={[{ value: "new", label: "New account" }, { value: "promote", label: `Existing viewer (${viewers.length})` }]} />
        {mode === "new" ? (
          <div className="grid gap-4 sm:grid-cols-2">
            <Field label="Username" required hint="Used to sign in. Letters, digits and . _ - @">{(id) => <Input id={id} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value.trim() })} autoComplete="off" />}</Field>
            <Field label="Full name">{(id) => <Input id={id} value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} autoComplete="off" />}</Field>
            <Field label="Temporary password" required hint="At least 10 characters. They must change it at first sign-in." className="sm:col-span-2">{(id) => (
              <div className="flex gap-2">
                <Input id={id} type="text" spellCheck={false} className="font-mono" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} autoComplete="new-password" />
                <Button icon={Wand2} onClick={() => setF({ ...f, password: randomPassword() })}>Generate</Button>
              </div>
            )}</Field>
            <p className="text-xs text-muted sm:col-span-2">Share the username and temporary password with the person directly. Vorzex does not send it anywhere.</p>
          </div>
        ) : viewers.length ? (
          <Field label="Viewer">{(id) => <Select id={id} value={promoteId} onChange={(e) => setPromoteId(e.target.value)}
            options={[{ value: "", label: "Choose a viewer…" }, ...viewers.map((v) => ({ value: String(v.id), label: v.full_name ? `${v.full_name} (${v.username})` : v.username }))]} />}</Field>
        ) : <p className="text-sm text-muted">There are no active viewer accounts. Create a new administrator instead.</p>}
        <div className="mt-5">
          <p className="mb-2 text-sm font-semibold text-fg">What can this administrator do?</p>
          <PermissionPicker value={perms} onChange={setPerms} catalogue={cat.data} />
        </div>
      </Modal>

      <Modal open={!!permEdit} onClose={() => setPermEdit(null)} title={`What can ${permEdit?.user.full_name || permEdit?.user.username} do?`}
        description="Changes apply immediately, on the next action they take."
        footer={<><Button onClick={() => setPermEdit(null)}>Cancel</Button>
          <Button variant="primary" loading={patch.isPending} onClick={() => patch.mutate({ id: permEdit.user.id, permissions: permEdit.perms })}>Save permissions</Button></>}>
        {permEdit && <PermissionPicker value={permEdit.perms} onChange={(v) => setPermEdit({ ...permEdit, perms: v })} catalogue={cat.data} />}
      </Modal>

      <Modal open={!!reset} onClose={() => { setReset(null); setPw(""); }} title={`Reset password for ${reset?.username}`}
        footer={<><Button onClick={() => { setReset(null); setPw(""); }}>Cancel</Button><Button variant="primary" disabled={pw.length < 10} loading={patch.isPending} onClick={() => patch.mutate({ id: reset.id, password: pw })}>Reset password</Button></>}>
        <Field label="New temporary password" hint="At least 10 characters. They must change it after signing in.">{(id) => (
          <div className="flex gap-2">
            <Input id={id} type="text" spellCheck={false} className="font-mono" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />
            <Button icon={Wand2} onClick={() => setPw(randomPassword())}>Generate</Button>
          </div>
        )}</Field>
      </Modal>

      <ConfirmDialog open={!!confirm} onClose={() => setConfirm(null)} danger={confirm?.kind === "remove"}
        loading={rm.isPending || patch.isPending}
        title={confirm?.kind === "remove" ? `Remove ${confirm?.user.username}?` : `Make ${confirm?.user.username} a viewer?`}
        description={confirm?.kind === "remove" ? "The account is deleted and signed out. This cannot be undone." : "They keep their account but can only view. They are signed out everywhere."}
        confirmLabel={confirm?.kind === "remove" ? "Remove administrator" : "Make viewer"}
        onConfirm={() => confirm.kind === "remove" ? rm.mutate(confirm.user.id) : patch.mutate({ id: confirm.user.id, role: "viewer" })} />
    </>
  );
}
