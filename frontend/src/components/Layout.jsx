import { useEffect, useRef, useState } from "react";
import { Link, Outlet, useLocation, useNavigate } from "react-router-dom";
import {
  Activity, BarChart3, Download, Bell, BellRing, Boxes, BrainCircuit, ChevronsLeft, ChevronsRight, ClipboardList, Database,
  FileBarChart, FlaskConical, GaugeCircle, GitBranch, History, KeyRound, LayoutDashboard, Lightbulb, LogOut, Menu, Moon,
  Plug, ScanSearch, Search as SearchIcon, Server, Settings, ShieldAlert, Siren, Sparkles, Sun, TestTubeDiagonal,
  ShieldCheck, TrendingUp, UserRound, Users, Waypoints, X,
} from "lucide-react";
import { useAuth } from "../lib/auth";
import { useApi } from "../lib/hooks";
import { useTheme } from "../lib/theme";
import { useInstallPrompt } from "../lib/pwa";
import SearchPalette, { SearchTrigger } from "./SearchPalette";
import { cx, IconButton, StatusDot, useLockScroll } from "./ui";

/**
 * Seven sections in the sidebar; each section's pages appear as tabs along the top of the page.
 * `group` is the section name, `label` the full page name (search, phone title), `tab` the short tab text.
 */
export const NAV = [
  { group: "Overview", icon: LayoutDashboard, items: [
    { to: "/", label: "Dashboard", tab: "Dashboard", icon: LayoutDashboard, end: true },
    { to: "/monitoring", label: "Live Monitoring", tab: "Live monitoring", icon: Activity },
  ] },
  { group: "Servers", icon: Server, items: [
    { to: "/servers", label: "Server Management", tab: "Servers", icon: Server },
    { to: "/infrastructure", label: "Infrastructure Overview", tab: "Infrastructure", icon: Boxes },
    { to: "/dependencies", label: "Service Dependencies", tab: "Dependencies", icon: Waypoints },
  ] },
  { group: "Alerts", icon: Siren, items: [
    { to: "/incidents", label: "Alerts & Incidents", tab: "Alerts & incidents", icon: Siren, also: ["/alerts"] },
    { to: "/timeline", label: "Incident Timeline", tab: "Timeline", icon: History },
    { to: "/notifications", label: "Notifications", tab: "Notifications", icon: Bell },
  ] },
  { group: "AI Diagnosis", icon: Sparkles, items: [
    { to: "/diagnosis", label: "AI Diagnosis", tab: "Diagnosis", icon: Sparkles },
    { to: "/rca", label: "Root Cause Analysis", tab: "Root cause", icon: GitBranch },
    { to: "/anomalies", label: "Anomaly Detection", tab: "Anomalies", icon: ScanSearch },
    { to: "/predictions", label: "Failure Prediction", tab: "Predictions", icon: TrendingUp },
    { to: "/recommendations", label: "Recommendations", tab: "Recommendations", icon: Lightbulb },
  ] },
  { group: "Analytics", icon: BarChart3, items: [
    { to: "/analytics", label: "Historical Analytics", tab: "History", icon: BarChart3 },
    { to: "/reports", label: "Performance Reports", tab: "Reports", icon: FileBarChart },
  ] },
  { group: "AI Models", icon: BrainCircuit, secondary: true, items: [
    { to: "/ml/models", label: "Model Management", tab: "Models", icon: BrainCircuit },
    { to: "/ml/api", label: "AI Model API", tab: "Connection", icon: Plug },
    { to: "/ml/testing", label: "API Testing", tab: "Testing", icon: TestTubeDiagonal },
    { to: "/ml/evaluation", label: "Model Evaluation", tab: "Evaluation", icon: FlaskConical },
  ] },
  { group: "Settings", icon: Settings, secondary: true, items: [
    { to: "/settings", label: "Settings", tab: "General", icon: Settings },
    { to: "/profile", label: "My Profile", tab: "My profile", icon: UserRound },
    { to: "/admins", label: "Administrators", tab: "Administrators", icon: ShieldCheck, ownerOnly: true },
    { to: "/users", label: "User Management", tab: "Users", icon: Users },
    { to: "/audit", label: "Audit Logs", tab: "Audit log", icon: ClipboardList, perm: "audit" },
    { to: "/data", label: "Data Management", tab: "Data", icon: Database },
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

const visible = (it, user) => (!it.ownerOnly || user?.role === "owner")
  && (!it.perm || user?.role === "owner" || (user?.role === "admin" && (user.permissions || []).includes(it.perm)));
const matches = (it, path) => (it.end ? path === it.to
  : [it.to, ...(it.also || [])].some((p) => path === p || path.startsWith(`${p}/`)));
export const sectionOf = (path) => NAV.find((g) => g.items.some((it) => matches(it, path)));

function SectionLink({ g, collapsed, onNavigate, count, user, path }) {
  const items = g.items.filter((it) => visible(it, user));
  if (!items.length) return null;
  const active = items.some((it) => matches(it, path));
  return (
    <li>
      <Link to={items[0].to} onClick={onNavigate} title={collapsed ? g.group : undefined} aria-current={active ? "page" : undefined}
        className={cx("group relative flex items-center gap-3 rounded-lg px-2.5 py-2 text-nav font-medium transition",
          collapsed && "justify-center px-0",
          active ? "bg-accent-soft text-accent" : "text-muted hover:bg-surface-3 hover:text-fg")}>
        <g.icon className="size-[18px] shrink-0" aria-hidden />
        {!collapsed && <span className="truncate">{g.group}</span>}
        {count > 0 && (collapsed
          ? <span className="absolute right-1.5 top-1 size-2 rounded-full bg-crit ring-2 ring-surface" aria-label={`${count} open`} />
          : <span className="ml-auto rounded-full bg-crit px-1.5 text-2xs font-semibold tabular text-white">{count}</span>)}
      </Link>
    </li>
  );
}

function NavList({ collapsed, onNavigate, counts }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const props = { collapsed, onNavigate, user, path: pathname };
  return (
    <nav className="scroll-thin flex flex-1 flex-col overflow-y-auto overscroll-contain px-3 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3" aria-label="Main">
      <ul className="space-y-1">
        {NAV.filter((g) => !g.secondary).map((g) => <SectionLink key={g.group} g={g} count={counts[g.group]} {...props} />)}
      </ul>
      <div className="mt-6">
        {collapsed ? <div className="mx-2 mb-2 h-px bg-line" /> : (
          <p className="mb-1.5 px-2.5 text-2xs font-semibold uppercase tracking-[0.08em] text-faint">Manage</p>
        )}
        <ul className="space-y-1">
          {NAV.filter((g) => g.secondary).map((g) => <SectionLink key={g.group} g={g} count={counts[g.group]} {...props} />)}
        </ul>
      </div>
    </nav>
  );
}

/** The current section's pages as tabs (hidden when a section has only one page the user can open). */
function SectionTabs({ counts }) {
  const { user } = useAuth();
  const { pathname } = useLocation();
  const g = sectionOf(pathname);
  const items = g ? g.items.filter((it) => visible(it, user)) : [];
  if (items.length < 2) return null;
  return (
    <div className="sticky top-14 z-10 -mx-3 mb-4 border-b border-line bg-bg/85 px-3 backdrop-blur-md sm:top-16 sm:-mx-6 sm:mb-6 sm:px-6">
      <nav aria-label={`${g.group} pages`} className="scroll-thin -mb-px flex gap-1 overflow-x-auto">
        {items.map((it) => {
          const active = matches(it, pathname);
          return (
            <Link key={it.to} to={it.to} aria-current={active ? "page" : undefined}
              className={cx("relative flex items-center gap-1.5 whitespace-nowrap px-3 py-2.5 text-sm font-medium transition",
                active ? "text-fg" : "text-muted hover:text-fg")}>
              {it.tab}
              {counts[it.to] > 0 && <span className="rounded-full bg-crit px-1.5 text-2xs font-semibold tabular text-white">{counts[it.to]}</span>}
              {active && <span className="absolute inset-x-2 bottom-0 h-0.5 rounded-full bg-accent" />}
            </Link>
          );
        })}
      </nav>
    </div>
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
  const swipe = useRef(null);
  useLockScroll(drawer);
  const [theme, toggleTheme] = useTheme();
  const { user } = useAuth();
  const loc = useLocation();
  const notif = useApi("notif-count", "/api/notifications?unread=true&size=1", { refetchInterval: 30000 });
  const dash = useApi(["dashboard-badge"], "/api/dashboard?range=1h", { refetchInterval: 60000 });
  const unread = notif.data?.unread || 0;
  const openIncidents = dash.data?.cards?.open_incidents || 0;
  const counts = { "/notifications": unread, "/incidents": openIncidents, Alerts: openIncidents };

  useEffect(() => { localStorage.setItem("vorzex-nav", collapsed ? "collapsed" : "expanded"); }, [collapsed]);
  useEffect(() => { setDrawer(false); window.scrollTo(0, 0); }, [loc.pathname]);
  const current = ALL.find((i) => matches(i, loc.pathname));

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
        <div className="fixed inset-0 z-50 lg:hidden" role="dialog" aria-modal="true" aria-label="Menu"
          onKeyDown={(e) => e.key === "Escape" && setDrawer(false)}
          onTouchStart={(e) => { swipe.current = { x: e.touches[0].clientX, y: e.touches[0].clientY }; }}
          onTouchEnd={(e) => {
            // swipe left closes the menu
            const t = e.changedTouches[0], s0 = swipe.current;
            if (s0 && s0.x - t.clientX > 60 && Math.abs(s0.x - t.clientX) > Math.abs(s0.y - t.clientY)) setDrawer(false);
            swipe.current = null;
          }}>
          <div className="vz-fade absolute inset-0 touch-none bg-black/50 backdrop-blur-sm" onClick={() => setDrawer(false)} />
          <aside className="vz-slide absolute inset-y-0 left-0 flex w-[84%] max-w-80 flex-col overscroll-contain bg-surface pt-[env(safe-area-inset-top)] shadow-2xl">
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
            <p className="truncate text-sm font-semibold text-fg lg:hidden">{sectionOf(loc.pathname)?.group || current?.label || "Vorzex"}</p>
            <div className="hidden lg:block"><SearchTrigger wide /></div>
          </div>
          <div className="lg:hidden"><SearchTrigger /></div>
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

        <main className="mx-auto w-full max-w-[1600px] overflow-x-clip px-3 pb-24 pt-4 sm:px-6 sm:pt-6 lg:pb-10">
          <SectionTabs counts={counts} />
          <Outlet />
          <SearchPalette nav={NAV} />
        </main>
      </div>

      {/* mobile bottom bar */}
      <nav className="fixed inset-x-0 bottom-0 z-30 grid grid-cols-5 border-t border-line bg-surface/95 pb-[env(safe-area-inset-bottom)] backdrop-blur lg:hidden" aria-label="Quick">
        {[
          { to: "/", label: "Home", icon: LayoutDashboard, section: "Overview" },
          { to: "/servers", label: "Servers", icon: Server, section: "Servers" },
          { to: "/incidents", label: "Alerts", icon: Siren, section: "Alerts", count: counts.Alerts },
          { to: "/diagnosis", label: "Diagnosis", icon: Sparkles, section: "AI Diagnosis" },
        ].map((it) => (
          <Link key={it.to} to={it.to} aria-current={sectionOf(loc.pathname)?.group === it.section ? "page" : undefined}
            className={cx("relative flex flex-col items-center gap-0.5 py-2 text-2xs font-medium", sectionOf(loc.pathname)?.group === it.section ? "text-accent" : "text-muted")}>
            <it.icon className="size-5" aria-hidden />
            {it.label}
            {it.count > 0 && <span className="absolute right-[22%] top-1 min-w-4 rounded-full bg-crit px-1 text-center text-[9.5px] font-semibold leading-4 text-white">{it.count}</span>}
          </Link>
        ))}
        <button type="button" onClick={() => setDrawer(true)} className="flex flex-col items-center gap-0.5 py-2 text-2xs font-medium text-muted">
          <GaugeCircle className="size-5" aria-hidden />More
        </button>
      </nav>
    </div>
  );
}
