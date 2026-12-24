import { useState } from "react";
import { Link } from "react-router-dom";
import { KeyRound, Plus, Trash2, UserCog } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { fmtTime, timeAgo } from "../lib/format";
import DataTable from "../components/DataTable";
import { Badge, Button, Callout, Card, ConfirmDialog, Field, IconButton, Input, Modal, PageHeader, QueryState, RoleBadge, Select, StatusBadge } from "../components/ui";

export default function Users() {
  const { user: me, can, isOwner } = useAuth();
  const isAdmin = can("users");
  const defaultRole = isOwner ? "admin" : "viewer";
  // Owner manages everyone; administrators manage viewers only; nobody but the owner touches the owner.
  const canManage = (u) => isAdmin && u.id !== me?.id && u.role !== "owner" && (isOwner || u.role === "viewer");
  const roleOptions = isOwner ? [{ value: "admin", label: "Administrator" }, { value: "viewer", label: "Viewer (read-only)" }] : [{ value: "viewer", label: "Viewer (read-only)" }];
  const q = useApi("users", "/api/users");
  const [create, setCreate] = useState(false);
  const [f, setF] = useState({ username: "", full_name: "", password: "", role: defaultRole });
  const [reset, setReset] = useState(null);
  const [pw, setPw] = useState("");
  const [del, setDel] = useState(null);
  const add = useAction((b) => api.post("/api/users", b), { success: "User created — they must change the password at first sign-in", invalidate: ["users"], onSuccess: () => { setCreate(false); setF({ username: "", full_name: "", password: "", role: defaultRole }); } });
  const patch = useAction(({ id, ...b }) => api.patch(`/api/users/${id}`, b), { success: "User updated", invalidate: ["users"], onSuccess: () => { setReset(null); setPw(""); } });
  const rm = useAction((id) => api.del(`/api/users/${id}`), { success: "User deleted", invalidate: ["users"], onSuccess: () => setDel(null) });
  return (
    <>
      <PageHeader title="User Management" description="Everyone who can sign in. The owner has full control, administrators manage the system and viewers can only look."
        actions={isAdmin && <Button variant="primary" icon={Plus} onClick={() => setCreate(true)}>Add user</Button>} />
      <Callout className="mb-4" tone="neutral">Passwords are hashed with bcrypt. Resetting a password or changing a role signs that user out everywhere.{isOwner && <> Administrators are managed on the <Link to="/admins" className="font-medium text-accent hover:underline">Administrators</Link> page.</>}</Callout>
      <Card>
        <QueryState query={q}>
          <DataTable rows={q.data || []} columns={[
            { key: "username", header: "User", mobile: "title", render: (u) => <div><p className="font-medium">{u.username} {u.id === me?.id && <Badge tone="info">you</Badge>}</p><p className="text-xs text-muted">{u.full_name}</p></div> },
            { key: "role", header: "Role", render: (u) => isOwner && canManage(u) ? (
              <Select aria-label={`Role of ${u.username}`} className="h-8 w-32 text-xs" value={u.role} onChange={(e) => patch.mutate({ id: u.id, role: e.target.value })} options={[{ value: "admin", label: "Administrator" }, { value: "viewer", label: "Viewer" }]} />
            ) : <RoleBadge role={u.role} /> },
            { key: "active", header: "Status", render: (u) => <StatusBadge status={u.is_active ? "active" : "disconnected"} label={u.is_active ? "Active" : "Disabled"} /> },
            { key: "pw", header: "Password", render: (u) => u.must_change_password ? <Badge tone="warn">Must change</Badge> : <Badge tone="good">Set</Badge> },
            { key: "login", header: "Last login", render: (u) => <span className="text-muted" title={fmtTime(u.last_login)}>{timeAgo(u.last_login)}</span> },
            ...(isAdmin ? [{ key: "a", header: <span className="sr-only">Actions</span>, align: "right", render: (u) => canManage(u) && (
              <div className="flex justify-end gap-1">
                <IconButton label="Reset password" icon={KeyRound} onClick={() => setReset(u)} />
                <IconButton label={u.is_active ? "Disable user" : "Enable user"} icon={UserCog} onClick={() => patch.mutate({ id: u.id, is_active: !u.is_active })} />
                <IconButton label="Delete user" icon={Trash2} className="hover:text-crit-fg" onClick={() => setDel(u)} />
              </div>) }] : []),
          ]} />
        </QueryState>
      </Card>
      <Modal open={create} onClose={() => setCreate(false)} title="Add user"
        footer={<><Button onClick={() => setCreate(false)}>Cancel</Button><Button variant="primary" loading={add.isPending} disabled={f.username.length < 3 || f.password.length < 10} onClick={() => add.mutate(f)}>Create</Button></>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <Field label="Username" required hint="Letters, digits, . _ - @">{(id) => <Input id={id} value={f.username} onChange={(e) => setF({ ...f, username: e.target.value })} autoComplete="off" />}</Field>
          <Field label="Full name">{(id) => <Input id={id} value={f.full_name} onChange={(e) => setF({ ...f, full_name: e.target.value })} />}</Field>
          <Field label="Initial password" required hint="At least 10 characters">{(id) => <Input id={id} type="password" autoComplete="new-password" value={f.password} onChange={(e) => setF({ ...f, password: e.target.value })} />}</Field>
          <Field label="Role">{(id) => <Select id={id} value={f.role} onChange={(e) => setF({ ...f, role: e.target.value })} options={roleOptions} />}</Field>
        </div>
      </Modal>
      <Modal open={!!reset} onClose={() => setReset(null)} title={`Reset password for ${reset?.username}`}
        footer={<><Button onClick={() => setReset(null)}>Cancel</Button><Button variant="primary" disabled={pw.length < 10} loading={patch.isPending} onClick={() => patch.mutate({ id: reset.id, password: pw })}>Reset</Button></>}>
        <Field label="New temporary password" hint="At least 10 characters. The user must change it after signing in.">{(id) => <Input id={id} type="password" autoComplete="new-password" value={pw} onChange={(e) => setPw(e.target.value)} />}</Field>
      </Modal>
      <ConfirmDialog open={!!del} onClose={() => setDel(null)} danger loading={rm.isPending} onConfirm={() => rm.mutate(del.id)} title={`Delete ${del?.username}?`} confirmLabel="Delete user" />
    </>
  );
}
