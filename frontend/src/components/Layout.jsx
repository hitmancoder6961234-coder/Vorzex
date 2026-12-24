import { useEffect, useRef, useState } from "react";
import { Link, NavLink, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Activity, BarChart3, Download, Bell, BellRing, Boxes, BrainCircuit, ChevronsLeft, ChevronsRight, ClipboardList, Cpu, Database,
  FileBarChart, FlaskConical, GaugeCircle, GitBranch, History, KeyRound, LayoutDashboard, Lightbulb, LogOut, Menu, Moon,
  Plug, ScanSearch, Search as SearchIcon, Server, Settings, ShieldAlert, Siren, Sun, TestTubeDiagonal,
  ShieldCheck, TrendingUp, UserRound, Users, Waypoints, X,
} from "lucide-react";
import { useAuth } from "../lib/auth";
import { useApi } from "../lib/hooks";
import { useTheme } from "../lib/theme";
import { useInstallPrompt } from "../lib/pwa";
import { cx, IconButton, StatusDot } from "./ui";

export const NAV = [
  { group: "Overview", items: [
    { to: "/", label: "Dashboard", icon: LayoutDashboard, end: true },
    { to: "/infrastructure", label: "Infrastructure Overview", icon: Boxes },
    { to: "/monitoring", label: "Live Monitoring", icon: Activity },
  ] },
  { group: "Intelligence", items: [
    { to: "/anomalies", label: "Anomaly Detection", icon: ScanSearch },
    { to: "/predictions", label: "Failure Prediction", icon: TrendingUp },
    { to: "/rca", label: "Root Cause Analysis", icon: GitBranch },
    { to: "/dependencies", label: "Service Dependencies", icon: Waypoints },
    { to: "/recommendations", label: "Recommendations", icon: Lightbulb },
  ] },
  { group: "Operations", items: [
    { to: "/incidents", label: "Alerts & Incidents", icon: Siren },
    { to: "/timeline", label: "Incident Timeline", icon: History },
    { to: "/servers", label: "Server Management", icon: Server },
    { to: "/notifications", label: "Notifications", icon: Bell },
  ] },
  { group: "AI Management", items: [
    { to: "/ml/api", label: "AI Model API", icon: Plug },
    { to: "/ml/models", label: "Model Management", icon: BrainCircuit },
    { to: "/ml/testing", label: "API Testing", icon: TestTubeDiagonal },
    { to: "/ml/evaluation", label: "Model Evaluation", icon: FlaskConical },
  ] },
  { group: "Analytics", items: [
    { to: "/analytics", label: "Historical Analytics", icon: BarChart3 },
    { to: "/reports", label: "Performance Reports", icon: FileBarChart },
  ] },
  { group: "System", items: [
    { to: "/profile", label: "My Profile", icon: UserRound },
    { to: "/admins", label: "Administrators", icon: ShieldCheck, ownerOnly: true },
    { to: "/users", label: "User Management", icon: Users },
    { to: "/audit", label: "Audit Logs", icon: ClipboardList },
    { to: "/data", label: "Data Management", icon: Database },
    { to: "/settings", label: "Settings", icon: Settings },
  ] },
];
const ALL = NAV.flatMap((g) => g.items);

function Logo({ collapsed }) {
  return (
    <Link to="/" className="flex items-center gap-2.5 px-1" aria-label="Vorzex home">
      <img src="/icons/emblem-96.webp" width="32" height="32" alt="" className="size-8 shrink-0 rounded-lg" />
      {!collapsed && (
        <span className="min-w-0 leading-tight">
          <span className="block text-[15px] font-semibold tracking-tight text-fg">Vorzex</span>
          <span className="block truncate text-2xs text-faint">Infrastructure Intelligence</span>
        </span>
      )}
    </Link>
  );
}

const visible = (it, user) => !it.ownerOnly || user?.role === "owner";

function NavList({ collapsed, onNavigate, counts }) {
  const { user } = useAuth();
  return (
    <nav className="scroll-thin flex-1 space-y-5 overflow-y-auto px-3 pb-6 pt-2" aria-label="Main">
      {NAV.map((g) => (
        <div key={g.group}>
          {collapsed ? <div className="mx-2 mb-2 h-px bg-line" /> : (
            <p className="mb-1.5 px-2.5 text-2xs font-semibold uppercase tracking-[0.08em] text-faint">{g.group}</p>
          )}
          <ul className="space-y-0.5">
            {g.items.filter((it) => visible(it, user)).map((it) => (
              <li key={it.to}>
                <NavLink to={it.to} end={it.end} onClick={onNavigate} title={collapsed ? it.label : undefined}
                  className={({ isActive }) => cx(
                    "group flex items-center gap-2.5 rounded-lg px-2.5 py-[7px] text-nav font-medium transition",
                    collapsed && "justify-center px-0",
                    isActive ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-3 hover:text-fg")}>
                  <it.icon className="size-[17px] shrink-0" aria-hidden />
                  {!collapsed && <span className="truncate">{it.label}</span>}
                  {!collapsed && counts[it.to] > 0 && (
                    <span className="ml-auto rounded-full bg-crit px-1.5 text-2xs font-semibold tabular text-white">{counts[it.to]}</span>
                  )}
                </NavLink>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </nav>
  );
}

function UserMenu() {
  const { user, logout } = useAuth();
  const pwa = useInstallPrompt();
  const [open, setOpen] = useState(false);
  const ref = useRef(null);
  const nav = useNavigate();
  useEffect(() => {
    const h = (e) => ref.current && !ref.current.contains(e.target) && setOpen(false);
    document.addEventListener("mousedown", h);
    return () => document.removeEventListener("mousedown", h);
  }, []);
  const initials = (user?.full_name || user?.username || "?").split(/[\s@._-]+/).filter((p) => /^[a-z]/i.test(p)).map((p) => p[0]).join("").slice(0, 2).toUpperCase() || "?";
  return (
    <div className="relative" ref={ref}>
      <button type="button" onClick={() => setOpen(!open)} aria-haspopup="menu" aria-expanded={open}
        className="flex items-center gap-2 rounded-lg p-1 pr-2 transition hover:bg-surface-3">
        <span className="flex size-7 items-center justify-center rounded-full bg-accent text-2xs font-semibold text-white">{initials}</span>
        <span className="hidden text-left leading-tight md:block">
          <span className="block text-xs font-medium text-fg">{user?.username}</span>
          <span className="block text-2xs capitalize text-faint">{user?.role}</span>
        </span>
      </button>
      {open && (
        <div role="menu" className="card absolute right-0 top-11 z-40 w-60 p-1.5 shadow-xl">
          <div className="border-b border-line px-2.5 pb-2 pt-1.5">
            <p className="truncate text-sm font-medium text-fg">{user?.full_name || user?.username}</p>
            <p className="truncate text-xs text-faint">{user?.username}</p>
          </div>
          <button role="menuitem" type="button" onClick={() => { setOpen(false); nav("/profile"); }}
            className="mt-1 flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-fg hover:bg-surface-3"><UserRound className="size-4 text-muted" />My profile</button>
          <button role="menuitem" type="button" onClick={() => { setOpen(false); nav("/profile?tab=security"); }}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-fg hover:bg-surface-3"><KeyRound className="size-4 text-muted" />Change password</button>
          {pwa.canInstall && (
            <button role="menuitem" type="button" onClick={() => { setOpen(false); pwa.install(); }}
              className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-fg hover:bg-surface-3"><Download className="size-4 text-muted" />Install app</button>
          )}
          {pwa.iosHint && <p className="px-2.5 py-2 text-xs text-muted">To install: tap Share, then “Add to Home Screen”.</p>}
          <button role="menuitem" type="button" onClick={logout}
            className="flex w-full items-center gap-2 rounded-md px-2.5 py-2 text-sm text-crit-fg hover:bg-crit-soft"><LogOut className="size-4" />Sign out</button>
        </div>
      )}
    </div>
  );
}

function QuickFind() {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const nav = useNavigate();
  const { user } = useAuth();
  useEffect(() => {
    const h = (e) => { if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setOpen(true); } };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);
  const results = ALL.filter((i) => visible(i, user) && i.label.toLowerCase().includes(q.toLowerCase()));
  return (
    <>
      <button type="button" onClick={() => setOpen(true)}
        className="hidden h-9 w-60 items-center gap-2 rounded-lg border border-line bg-surface-2 px-3 text-sm text-faint transition hover:border-line-strong md:flex">
        <SearchIcon className="size-4" aria-hidden /> Jump to page…
        <kbd className="ml-auto rounded border border-line bg-surface px-1.5 font-mono text-[10px]">Ctrl K</kbd>
      </button>
      <IconButton label="Jump to page" icon={SearchIcon} onClick={() => setOpen(true)} className="md:hidden" />
      {open && (
        <div className="fixed inset-0 z-50 flex items-start justify-center bg-black/50 p-4 pt-[12vh]" onClick={() => setOpen(false)}>
          <div className="card w-full max-w-md overflow-hidden" onClick={(e) => e.stopPropagation()} role="dialog" aria-label="Jump to page">
            <div className="flex items-center gap-2 border-b border-line px-3">
              <SearchIcon className="size-4 text-faint" aria-hidden />
              <input autoFocus value={q} onChange={(e) => setQ(e.target.value)} placeholder="Type a page name…"
                onKeyDown={(e) => { if (e.key === "Enter" && results[0]) { nav(results[0].to); setOpen(false); setQ(""); } if (e.key === "Escape") setOpen(false); }}
                className="h-12 flex-1 bg-transparent text-sm text-fg outline-none placeholder:text-faint" />
            </div>
            <ul className="scroll-thin max-h-80 overflow-y-auto p-1.5">
              {results.map((r) => (
                <li key={r.to}>
                  <button type="button" onClick={() => { nav(r.to); setOpen(false); setQ(""); }}
                    className="flex w-full items-center gap-2.5 rounded-md px-2.5 py-2 text-sm text-fg hover:bg-surface-3">
                    <r.icon className="size-4 text-muted" aria-hidden />{r.label}
                  </button>
                </li>
              ))}
              {!results.length && <li className="px-3 py-6 text-center text-sm text-muted">No page matches “{q}”</li>}
            </ul>
          </div>
        </div>
      )}
    </>
  );
}

function MlPill() {
  const { data } = useApi("ml-config", "/api/ml/config", { refetchInterval: 30000 });
  if (!data) return null;
  const s = data.status;
  const label = s === "online" ? "ML online" : s === "disconnected" ? "ML disconnected" : "ML unavailable";
  return (
    <Link to="/ml/api" title={data.last_error || label}
      className="hidden items-center gap-2 rounded-full border border-line px-2.5 py-1 text-xs text-muted transition hover:border-line-strong hover:text-fg sm:flex">
      <StatusDot status={s === "online" ? "up" : s === "disconnected" ? "unknown" : "down"} />
      {label}
    </Link>
  );
}

export default function Layout() {
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("vorzex-nav") === "collapsed");
  const [drawer, setDrawer] = useState(false);
  const [theme, toggleTheme] = useTheme();
  const { user } = useAuth();
  const loc = useLocation();
  const notif = useApi("notif-count", "/api/notifications?unread=true&size=1", { refetchInterval: 30000 });
  const dash = useApi(["dashboard-badge"], "/api/dashboard?range=1h", { refetchInterval: 60000 });
  const unread = notif.data?.unread || 0;
  const counts = { "/notifications": unread, "/incidents": dash.data?.cards?.open_incidents || 0 };

  useEffect(() => { localStorage.setItem("vorzex-nav", collapsed ? "collapsed" : "expanded"); }, [collapsed]);
  useEffect(() => { setDrawer(false); window.scrollTo(0, 0); }, [loc.pathname]);
  const current = ALL.find((i) => (i.end ? loc.pathname === i.to : loc.pathname.startsWith(i.to)));

  return (
    <div className="min-h-full">
      {/* desktop sidebar */}
      <aside className={cx("fixed inset-y-0 left-0 z-30 hidden flex-col border-r border-line bg-surface transition-[width] lg:flex",
        collapsed ? "w-[68px]" : "w-64")}>
        <div className={cx("flex h-16 items-center border-b border-line", collapsed ? "justify-center px-2" : "px-4")}>
          <Logo collapsed={collapsed} />
        </div>
        <NavList collapsed={collapsed} counts={counts} />
        <div className="border-t border-line p-3">
          <button type="button" onClick={() => setCollapsed(!collapsed)}
            className={cx("flex w-full items-center gap-2 rounded-lg px-2.5 py-2 text-xs font-medium text-muted transition hover:bg-surface-3 hover:text-fg", collapsed && "justify-center")}
            aria-label={collapsed ? "Expand sidebar" : "Collapse sidebar"}>
            {collapsed ? <ChevronsRight className="size-4" /> : <><ChevronsLeft className="size-4" />Collapse</>}
          </button>
        </div>
      </aside>

      {/* mobile drawer */}
      {drawer && (
        <div className="fixed inset-0 z-50 lg:hidden">
          <div className="absolute inset-0 bg-black/50" onClick={() => setDrawer(false)} />
          <aside className="absolute inset-y-0 left-0 flex w-[84%] max-w-80 flex-col bg-surface shadow-2xl">
            <div className="flex h-16 items-center justify-between border-b border-line px-4">
              <Logo />
              <IconButton label="Close menu" icon={X} onClick={() => setDrawer(false)} />
            </div>
            <NavList counts={counts} onNavigate={() => setDrawer(false)} />
          </aside>
        </div>
      )}

      <div className={cx("transition-[padding]", collapsed ? "lg:pl-[68px]" : "lg:pl-64")}>
        <header className="sticky top-0 z-20 flex h-14 items-center gap-2 border-b border-line bg-bg/85 px-3 backdrop-blur-md sm:h-16 sm:px-6">
          <IconButton label="Open menu" icon={Menu} onClick={() => setDrawer(true)} className="lg:hidden" />
          <div className="min-w-0 flex-1">
            <p className="truncate text-sm font-semibold text-fg lg:hidden">{current?.label || "Vorzex"}</p>
            <div className="hidden lg:block"><QuickFind /></div>
          </div>
          <div className="lg:hidden"><QuickFind /></div>
          <MlPill />
          <Link to="/notifications" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}
            className="relative inline-flex size-9 items-center justify-center rounded-lg text-muted transition hover:bg-surface-3 hover:text-fg">
            {unread ? <BellRing className="size-[18px]" /> : <Bell className="size-[18px]" />}
            {unread > 0 && <span className="absolute right-1 top-1 min-w-4 rounded-full bg-crit px-1 text-center text-[10px] font-semibold leading-4 text-white">{unread > 99 ? "99+" : unread}</span>}
          </Link>
          <IconButton label={theme === "dark" ? "Switch to light theme" : "Switch to dark theme"} icon={theme === "dark" ? Sun : Moon} onClick={toggleTheme} />
          <UserMenu />
        </header>

        {user?.must_change_password && (
          <div className="border-b border-warn/40 bg-warn-soft px-4 py-2 text-center text-xs text-warn-fg sm:px-6">
            <ShieldAlert className="mr-1.5 inline size-3.5" aria-hidden />
            You are using an initial password. <Link to="/profile?tab=security" className="font-semibold underline">Change it now</Link>.
          </div>
        )}

        <main className="mx-auto w-full max-w-[1600px] px-3 pb-24 pt-4 sm:px-6 sm:pt-6 lg:pb-10">
          <Outlet />
        </main>
      </div>

      {/* mobile bottom bar */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="Quick">
        {[
          { to: "/", label: "Home", icon: LayoutDashboard, end: true },
          { to: "/monitoring", label: "Monitor", icon: Activity },
          { to: "/incidents", label: "Incidents", icon: Siren, count: counts["/incidents"] },
          { to: "/servers", label: "Servers", icon: Cpu },
        ].map((it) => (
          <NavLink key={it.to} to={it.to} end={it.end}
            className={({ isActive }) => cx("relative flex flex-col items-center gap-0.5 py-2 text-2xs font-medium", isActive ? "text-accent" : "text-muted")}>
            <it.icon className="size-5" aria-hidden />
            {it.label}
            {it.count > 0 && <span className="absolute right-[22%] top-1 min-w-4 rounded-full bg-crit px-1 text-center text-[9.5px] font-semibold leading-4 text-white">{it.count}</span>}
          </NavLink>
        ))}
        <button type="button" onClick={() => setDrawer(true)} className="flex flex-col items-center gap-0.5 py-2 text-2xs font-medium text-muted">
          <GaugeCircle className="size-5" aria-hidden />More
        </button>
      </nav>
    </div>
  );
}
