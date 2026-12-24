import { useEffect, useState } from "react";
import { Link, useNavigate, useSearchParams } from "react-router-dom";
import {
  Briefcase, Building2, Download, CalendarDays, Clock, KeyRound, LogIn, Mail, MapPin, Pencil, Phone, ShieldCheck, UserRound,
} from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { useAuth } from "../lib/auth";
import { useInstallPrompt } from "../lib/pwa";
import { fmtTime, timeAgo, titleCase } from "../lib/format";
import {
  Badge, Button, Callout, Card, CardHeader, EmptyState, Field, Input, LoadingBlock, RoleBadge, StatusBadge, Tabs, Textarea,
} from "../components/ui";

const FIELDS = ["full_name", "email", "phone", "job_title", "organization", "location", "bio"];

const PERMISSIONS = {
  owner: ["Everything an administrator can do", "Add, remove and change administrators", "Cannot be removed or demoted by anyone"],
  // administrators: exactly what the owner granted (see GRANT below)
  viewer: ["View dashboards, alerts, investigations and reports", "Change your own profile and password"],
};

const GRANT = { servers: "Manage servers, services and dependencies", incidents: "Handle alerts, incidents and recommendations",
  settings: "Change monitoring and notification settings", ml: "Configure the AI model API", data: "Manage demo data, retention and exports",
  users: "Add and manage viewer accounts", audit: "View audit logs" };
const permissionsOf = (u) => u.role === "admin"
  ? ["View every dashboard, alert and report", ...(u.permissions || []).map((k) => GRANT[k] || k)]
  : PERMISSIONS[u.role] || [];

const initials = (u) => (u?.full_name || u?.username || "?").split(/[\s@._-]+/).filter((p) => /^[a-z]/i.test(p)).map((p) => p[0]).join("").slice(0, 2).toUpperCase();

function Avatar({ user, size = "lg" }) {
  return (
    <span aria-hidden className={size === "lg"
      ? "flex size-20 shrink-0 items-center justify-center rounded-2xl bg-accent text-2xl font-semibold text-white shadow-lg ring-4 ring-surface sm:size-24 sm:text-3xl"
      : "flex size-9 items-center justify-center rounded-full bg-accent text-xs font-semibold text-white"}>
      {initials(user)}
    </span>
  );
}

function InfoRow({ icon: Icon, label, value, href }) {
  return (
    <div className="flex items-start gap-3 py-2.5">
      <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-lg bg-surface-3 text-muted"><Icon className="size-4" aria-hidden /></span>
      <div className="min-w-0">
        <p className="text-xs text-muted">{label}</p>
        {value ? (href ? <a href={href} className="break-words text-sm font-medium text-accent hover:underline">{value}</a>
          : <p className="break-words text-sm font-medium text-fg">{value}</p>)
          : <p className="text-sm text-faint">Not set</p>}
      </div>
    </div>
  );
}

function Overview({ user, onEdit }) {
  return (
    <div className="grid gap-4 lg:grid-cols-3">
      <div className="space-y-4 lg:col-span-2">
        <Card>
          <CardHeader title="About" action={<Button size="sm" variant="ghost" icon={Pencil} onClick={onEdit}>Edit</Button>} />
          <div className="px-4 pb-5 pt-2 sm:px-5">
            {user.bio ? <p className="whitespace-pre-line text-sm leading-relaxed text-fg">{user.bio}</p>
              : <p className="text-sm text-faint">No bio yet. <button type="button" className="font-medium text-accent hover:underline" onClick={onEdit}>Add one</button>.</p>}
          </div>
        </Card>
        <div className="grid gap-4 sm:grid-cols-2">
          <Card>
            <CardHeader title="Contact" />
            <div className="divide-y divide-line px-4 pb-3 sm:px-5">
              <InfoRow icon={Mail} label="Email" value={user.email} href={user.email ? `mailto:${user.email}` : undefined} />
              <InfoRow icon={Phone} label="Phone" value={user.phone} href={user.phone ? `tel:${user.phone.replace(/\s/g, "")}` : undefined} />
              <InfoRow icon={MapPin} label="Location" value={user.location} />
            </div>
          </Card>
          <Card>
            <CardHeader title="Work" />
            <div className="divide-y divide-line px-4 pb-3 sm:px-5">
              <InfoRow icon={Briefcase} label="Job title" value={user.job_title} />
              <InfoRow icon={Building2} label="Organization" value={user.organization} />
              <InfoRow icon={UserRound} label="Username" value={user.username} />
            </div>
          </Card>
        </div>
      </div>
      <div className="space-y-4">
        <Card>
          <CardHeader title="Role & permissions" icon={ShieldCheck} />
          <div className="px-4 pb-5 pt-3 sm:px-5">
            <RoleBadge role={user.role} />
            <ul className="mt-3 space-y-2 text-sm text-muted">
              {permissionsOf(user).map((p) => (
                <li key={p} className="flex gap-2"><span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-accent" aria-hidden />{p}</li>
              ))}
            </ul>
            {user.role === "owner" && <Link to="/admins" className="mt-4 inline-flex text-sm font-medium text-accent hover:underline">Manage administrators →</Link>}
          </div>
        </Card>
        <Card>
          <CardHeader title="Account" />
          <div className="divide-y divide-line px-4 pb-3 sm:px-5">
            <InfoRow icon={CalendarDays} label="Member since" value={fmtTime(user.created_at)} />
            <InfoRow icon={LogIn} label="Last sign-in" value={user.last_login ? `${timeAgo(user.last_login)} · ${fmtTime(user.last_login)}` : ""} />
            <InfoRow icon={KeyRound} label="Password" value={user.must_change_password ? "Initial password — change it" : "Set by you"} />
          </div>
        </Card>
      </div>
    </div>
  );
}

function EditProfile({ user, onDone }) {
  const { refresh } = useAuth();
  const [f, setF] = useState(() => Object.fromEntries(FIELDS.map((k) => [k, user[k] || ""])));
  const save = useAction((b) => api.patch("/api/auth/profile", b), { success: "Profile saved", invalidate: ["users", "my-activity"], onSuccess: async () => { await refresh(); onDone(); } });
  const set = (k) => (e) => setF({ ...f, [k]: e.target.value });
  const dirty = FIELDS.some((k) => (user[k] || "") !== f[k]);
  const badEmail = f.email && !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(f.email);
  return (
    <Card>
      <CardHeader title="Edit profile" subtitle="This information is visible to other users of this Vorzex installation." />
      <form className="grid gap-4 px-4 pb-5 pt-4 sm:grid-cols-2 sm:px-5" onSubmit={(e) => { e.preventDefault(); save.mutate(f); }}>
        <Field label="Full name">{(id) => <Input id={id} value={f.full_name} maxLength={120} onChange={set("full_name")} autoComplete="name" />}</Field>
        <Field label="Username" hint="Used to sign in. It cannot be changed here.">{(id) => <Input id={id} value={user.username} disabled />}</Field>
        <Field label="Email" error={badEmail ? "Enter a valid email address" : ""}>{(id) => <Input id={id} type="email" value={f.email} maxLength={254} onChange={set("email")} autoComplete="email" />}</Field>
        <Field label="Phone">{(id) => <Input id={id} type="tel" value={f.phone} maxLength={40} onChange={set("phone")} autoComplete="tel" />}</Field>
        <Field label="Job title">{(id) => <Input id={id} value={f.job_title} maxLength={120} onChange={set("job_title")} autoComplete="organization-title" />}</Field>
        <Field label="Organization">{(id) => <Input id={id} value={f.organization} maxLength={120} onChange={set("organization")} autoComplete="organization" />}</Field>
        <Field label="Location" className="sm:col-span-2">{(id) => <Input id={id} value={f.location} maxLength={120} onChange={set("location")} placeholder="City, country" />}</Field>
        <Field label="Bio" hint={`${f.bio.length}/1000`} className="sm:col-span-2">{(id) => <Textarea id={id} rows={4} className="font-sans text-sm" value={f.bio} maxLength={1000} onChange={set("bio")} placeholder="A few words about you and what you look after." />}</Field>
        <div className="flex flex-wrap gap-2 sm:col-span-2">
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!dirty || badEmail}>Save changes</Button>
          <Button type="button" onClick={onDone}>Cancel</Button>
        </div>
      </form>
    </Card>
  );
}

function Security() {
  const { user, refresh } = useAuth();
  const [f, setF] = useState({ current_password: "", new_password: "", confirm: "" });
  const save = useAction((b) => api.post("/api/auth/change-password", b), { success: "Password changed — other sessions were signed out", invalidate: ["my-activity"], onSuccess: () => { setF({ current_password: "", new_password: "", confirm: "" }); refresh(); } });
  const logoutAll = useAction(() => api.post("/api/auth/logout-all"), { success: "Signed out of all sessions", onSuccess: () => window.location.assign("/login") });
  const mismatch = f.confirm && f.confirm !== f.new_password;
  return (
    <div className="grid gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader title="Change password" subtitle="Changing it signs you out on every other device." icon={KeyRound} />
        {user?.must_change_password && <Callout className="mx-4 mt-3 sm:mx-5" tone="warn">You are still using an initial password.</Callout>}
        <form className="space-y-4 px-4 pb-5 pt-4 sm:px-5" onSubmit={(e) => { e.preventDefault(); save.mutate({ current_password: f.current_password, new_password: f.new_password }); }}>
          <input type="text" name="username" autoComplete="username" value={user?.username || ""} readOnly hidden />
          <Field label="Current password">{(id) => <Input id={id} type="password" autoComplete="current-password" value={f.current_password} onChange={(e) => setF({ ...f, current_password: e.target.value })} />}</Field>
          <Field label="New password" hint="At least 10 characters">{(id) => <Input id={id} type="password" autoComplete="new-password" value={f.new_password} onChange={(e) => setF({ ...f, new_password: e.target.value })} />}</Field>
          <Field label="Confirm new password" error={mismatch ? "Passwords do not match" : ""}>{(id) => <Input id={id} type="password" autoComplete="new-password" value={f.confirm} onChange={(e) => setF({ ...f, confirm: e.target.value })} />}</Field>
          <Button type="submit" variant="primary" loading={save.isPending} disabled={!f.current_password || f.new_password.length < 10 || mismatch || !f.confirm}>Change password</Button>
        </form>
      </Card>
      <Card>
        <CardHeader title="Sessions" icon={Clock} />
        <div className="px-4 pb-5 pt-3 text-sm text-muted sm:px-5">
          <p>Your session is kept in a secure, httpOnly cookie and expires automatically. If you signed in on a device you no longer use, sign out everywhere.</p>
          <Button className="mt-4" variant="danger-outline" loading={logoutAll.isPending} onClick={() => logoutAll.mutate()}>Sign out of all sessions</Button>
        </div>
      </Card>
    </div>
  );
}

function Activity() {
  const q = useApi("my-activity", "/api/auth/activity?limit=30");
  return (
    <Card>
      <CardHeader title="Recent activity" subtitle="Actions recorded in the audit log for your account." />
      <div className="px-4 pb-4 pt-2 sm:px-5">
        {q.isLoading ? <LoadingBlock /> : !q.data?.length ? <EmptyState title="No activity yet" /> : (
          <ol className="relative ml-2 border-l border-line">
            {q.data.map((a) => (
              <li key={a.id} className="ml-4 py-2.5">
                <span className="absolute -left-[5px] mt-1.5 size-2.5 rounded-full border-2 border-surface bg-accent" aria-hidden />
                <p className="text-sm font-medium text-fg">{titleCase(a.action)}{a.target && <span className="font-normal text-muted"> · {a.target}</span>}</p>
                <p className="text-xs text-faint" title={fmtTime(a.ts)}>{timeAgo(a.ts)}{a.ip && ` · ${a.ip}`}</p>
              </li>
            ))}
          </ol>
        )}
      </div>
    </Card>
  );
}

export default function Profile() {
  const { user } = useAuth();
  const [params, setParams] = useSearchParams();
  const nav = useNavigate();
  const pwa = useInstallPrompt();
  const tab = params.get("tab") || "overview";
  const setTab = (t) => setParams(t === "overview" ? {} : { tab: t });
  useEffect(() => { document.title = "My Profile · Vorzex"; }, []);
  if (!user) return null;
  const hour = new Date().getHours();
  const greet = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";
  return (
    <>
      <Card className="mb-5 overflow-hidden">
        <div className="h-24 bg-[linear-gradient(120deg,var(--accent-soft),color-mix(in_oklab,var(--series-3)_22%,transparent))] sm:h-28" aria-hidden />
        <div className="flex flex-col gap-4 px-4 pb-5 sm:flex-row sm:items-end sm:px-6">
          <div className="-mt-12 sm:-mt-14"><Avatar user={user} /></div>
          <div className="min-w-0 flex-1">
            <p className="text-xs text-muted">{greet},</p>
            <h1 className="truncate text-xl font-semibold tracking-tight text-fg sm:text-2xl">{user.full_name || user.username}</h1>
            <div className="mt-1.5 flex flex-wrap items-center gap-x-3 gap-y-1.5 text-sm text-muted">
              <span className="truncate">@{user.username}</span>
              <RoleBadge role={user.role} />
              {user.is_active !== false ? <StatusBadge status="healthy" label="Active" /> : <StatusBadge status="offline" label="Disabled" />}
              {user.must_change_password && <Badge tone="warn">Initial password</Badge>}
            </div>
            {(user.job_title || user.organization || user.location) && (
              <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1 text-sm text-muted">
                {(user.job_title || user.organization) && <span className="inline-flex items-center gap-1.5"><Briefcase className="size-3.5" aria-hidden />{[user.job_title, user.organization].filter(Boolean).join(" · ")}</span>}
                {user.location && <span className="inline-flex items-center gap-1.5"><MapPin className="size-3.5" aria-hidden />{user.location}</span>}
              </p>
            )}
          </div>
          <div className="flex flex-wrap gap-2">
            {pwa.canInstall && <Button icon={Download} onClick={pwa.install}>Install app</Button>}
            <Button icon={Pencil} onClick={() => setTab("edit")}>Edit profile</Button>
            <Button variant="primary" onClick={() => nav("/")}>Go to dashboard</Button>
          </div>
        </div>
      </Card>
      <Tabs value={tab} onChange={setTab} tabs={[{ value: "overview", label: "Overview" }, { value: "edit", label: "Edit profile" },
        { value: "security", label: "Security" }, { value: "activity", label: "Activity" }]} />
      {tab === "overview" && <Overview user={user} onEdit={() => setTab("edit")} />}
      {tab === "edit" && <EditProfile user={user} onDone={() => setTab("overview")} />}
      {tab === "security" && <Security />}
      {tab === "activity" && <Activity />}
    </>
  );
}
