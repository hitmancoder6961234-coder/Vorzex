import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useNavigate } from "react-router-dom";
import {
  ArrowRight, Box, Clock, CornerDownLeft, FileText, GitBranch, Loader2, Search as SearchIcon, Server, Siren, TriangleAlert, X,
} from "lucide-react";
import { api } from "../lib/api";
import { useAuth } from "../lib/auth";
import { cx, DemoBadge, StatusBadge, useLockScroll } from "./ui";

// Extra words people type when they look for a page.
const KEYWORDS = {
  "/": "home overview summary start",
  "/infrastructure": "hosts fleet inventory topology",
  "/monitoring": "metrics graphs charts cpu memory disk network live realtime",
  "/diagnosis": "ai diagnosis root cause why explanation evidence investigation analysis",
  "/anomalies": "outliers isolation forest unusual spikes",
  "/predictions": "forecast risk failure capacity",
  "/rca": "root cause investigation evidence why",
  "/dependencies": "map graph topology services relations discover discovery suggestions",
  "/recommendations": "advice fixes suggestions actions",
  "/incidents": "alerts alarms problems outages issues",
  "/timeline": "history events chronology",
  "/servers": "hosts machines add server register exporter agent install connect linux ubuntu token",
  "/notifications": "inbox messages bell",
  "/ml/api": "machine learning laptop connect model endpoint ai",
  "/ml/models": "versions training models",
  "/ml/testing": "try endpoint request test",
  "/ml/evaluation": "accuracy precision recall metrics experiments",
  "/analytics": "history trends reports statistics",
  "/reports": "performance summary export pdf",
  "/profile": "account me password avatar personal",
  "/admins": "administrators owner add admin",
  "/users": "accounts people roles viewer",
  "/audit": "logs history who did security",
  "/data": "demo retention export cleanup delete backup backups google drive pdf restore",
  "/settings": "interval thresholds email smtp configuration preferences",
};

const SECTIONS = [
  ["servers", "Servers", Server],
  ["services", "Services", Box],
  ["incidents", "Incidents", Siren],
  ["alerts", "Alerts", TriangleAlert],
  ["investigations", "Root cause analyses", GitBranch],
];
const KIND_ICON = Object.fromEntries(SECTIONS.map(([k, , I]) => [k, I]));
const RECENT_KEY = "vorzex-search-recent";
const OPEN_EVENT = "vorzex:open-search";
const openSearch = () => window.dispatchEvent(new Event(OPEN_EVENT));

/** Header buttons. `wide` = desktop search field look, otherwise an icon button. */
export function SearchTrigger({ wide }) {
  return wide ? (
    <button type="button" onClick={openSearch}
      className="flex h-9 w-72 items-center gap-2 whitespace-nowrap rounded-lg border border-line bg-surface-2 px-3 text-sm text-faint transition hover:border-line-strong">
      <SearchIcon className="size-4 shrink-0" aria-hidden /> <span className="truncate">Search pages, servers…</span>
      <kbd className="ml-auto shrink-0 rounded border border-line bg-surface px-1.5 font-mono text-[10px]">Ctrl K</kbd>
    </button>
  ) : (
    <button type="button" onClick={openSearch} aria-label="Search"
      className="inline-flex size-10 items-center justify-center rounded-lg text-muted transition hover:bg-surface-3 hover:text-fg">
      <SearchIcon className="size-[18px]" aria-hidden />
    </button>
  );
}

function score(page, q) {
  const label = page.label.toLowerCase();
  if (label.startsWith(q)) return 4;
  if (label.split(/\s+/).some((w) => w.startsWith(q))) return 3;
  if (label.includes(q)) return 2;
  const extra = `${page.group} ${KEYWORDS[page.to] || ""}`.toLowerCase();
  return q.split(/\s+/).every((t) => extra.includes(t) || label.includes(t)) ? 1 : 0;
}

function Highlight({ text, q }) {
  if (!q) return text;
  const i = text.toLowerCase().indexOf(q.toLowerCase());
  if (i < 0) return text;
  return <>{text.slice(0, i)}<mark className="rounded-sm bg-accent-soft px-0.5 text-accent">{text.slice(i, i + q.length)}</mark>{text.slice(i + q.length)}</>;
}

const loadRecent = () => { try { return JSON.parse(localStorage.getItem(RECENT_KEY)) || []; } catch { return []; } };

export default function SearchPalette({ nav: NAV }) {
  const [open, setOpen] = useState(false);
  const [q, setQ] = useState("");
  const [active, setActive] = useState(0);
  const [remote, setRemote] = useState(null);
  const [loading, setLoading] = useState(false);
  const [recent, setRecent] = useState(loadRecent);
  const inputRef = useRef(null);
  const listRef = useRef(null);
  const navigate = useNavigate();
  const { user } = useAuth();

  const pages = useMemo(() => NAV.flatMap((g) => g.items.filter((it) => (!it.ownerOnly || user?.role === "owner")
    && (!it.perm || user?.role === "owner" || (user?.role === "admin" && (user.permissions || []).includes(it.perm))))
    .map((it) => ({ ...it, group: g.group }))), [NAV, user]);

  const close = useCallback(() => { setOpen(false); setQ(""); setRemote(null); setActive(0); }, []);

  useEffect(() => {
    const o = () => setOpen(true);
    window.addEventListener(OPEN_EVENT, o);
    return () => window.removeEventListener(OPEN_EVENT, o);
  }, []);

  // Keyboard shortcuts: Ctrl/⌘+K anywhere, "/" when not typing in a field.
  useEffect(() => {
    const h = (e) => {
      const typing = /input|textarea|select/i.test(e.target.tagName) || e.target.isContentEditable;
      if (((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === "k") || (e.key === "/" && !typing)) { e.preventDefault(); setOpen(true); }
    };
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, []);

  // Lock page scroll and focus the field while open.
  useLockScroll(open);
  useEffect(() => {
    if (!open) return undefined;
    const t = setTimeout(() => inputRef.current?.focus(), 30);
    return () => clearTimeout(t);
  }, [open]);

  // Data search, debounced; stale responses are ignored.
  const term = q.trim();
  useEffect(() => {
    if (!open || term.length < 2) { setRemote(null); setLoading(false); return undefined; }
    let live = true;
    setLoading(true);
    const t = setTimeout(async () => {
      try {
        const r = await api.get(`/api/search?q=${encodeURIComponent(term)}`);
        if (live) setRemote(r);
      } catch { if (live) setRemote(null); } finally { if (live) setLoading(false); }
    }, 220);
    return () => { live = false; clearTimeout(t); };
  }, [term, open]);

  const groups = useMemo(() => {
    const lq = term.toLowerCase();
    if (!lq) {
      const out = [];
      if (recent.length) out.push({ key: "recent", title: "Recent", items: recent.map((r) => ({ ...r, icon: r.kind === "page" ? pages.find((p) => p.to === r.to)?.icon || FileText : KIND_ICON[r.kind] || FileText })) });
      for (const g of NAV) {
        const items = pages.filter((p) => p.group === g.group).map((p) => ({ kind: "page", to: p.to, label: p.label, icon: p.icon, hint: g.group }));
        if (items.length) out.push({ key: g.group, title: g.group, items });
      }
      return out;
    }
    const pageHits = pages.map((p) => [p, score(p, lq)]).filter(([, s]) => s > 0).sort((a, b) => b[1] - a[1]).slice(0, 6)
      .map(([p]) => ({ kind: "page", to: p.to, label: p.label, icon: p.icon, hint: p.group }));
    const out = pageHits.length ? [{ key: "pages", title: "Pages", items: pageHits }] : [];
    if (remote) {
      for (const [k, title, Icon] of SECTIONS) {
        const items = (remote[k] || []).map((r) => ({ kind: k, to: r.url, label: r.title, code: r.code, sub: r.subtitle, status: r.status, demo: r.is_demo, icon: Icon }));
        if (items.length) out.push({ key: k, title, items });
      }
    }
    return out;
  }, [term, pages, remote, recent, NAV]);

  const flat = useMemo(() => groups.flatMap((g) => g.items), [groups]);
  useEffect(() => { setActive(0); }, [term, remote]);
  useEffect(() => { listRef.current?.querySelector(`[data-idx="${active}"]`)?.scrollIntoView({ block: "nearest" }); }, [active]);

  const go = (item) => {
    if (!item) return;
    const entry = { kind: item.kind, to: item.to, label: item.label, code: item.code, sub: item.hint || item.sub };
    const next = [entry, ...recent.filter((r) => r.to !== item.to)].slice(0, 5);
    setRecent(next);
    try { localStorage.setItem(RECENT_KEY, JSON.stringify(next)); } catch { /* private mode */ }
    close();
    navigate(item.to);
  };

  const onKey = (e) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setActive((a) => Math.min(a + 1, flat.length - 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setActive((a) => Math.max(a - 1, 0)); }
    else if (e.key === "Home" && e.ctrlKey) { setActive(0); }
    else if (e.key === "Enter") { e.preventDefault(); go(flat[active]); }
    else if (e.key === "Escape") { e.preventDefault(); if (q) setQ(""); else close(); }
  };

  let idx = -1;
  const overlay = open && createPortal(
    <div className="fixed inset-0 z-[80] flex items-start justify-center sm:px-4 sm:pt-[10vh]" role="presentation">
      {/* Everything behind the search is dimmed and blurred. */}
      <div className="vz-fade absolute inset-0 touch-none bg-black/45 backdrop-blur-md" onClick={close} aria-hidden />
      <div role="dialog" aria-modal="true" aria-label="Search Vorzex"
        className="vz-drop relative flex max-h-[85dvh] w-full flex-col overflow-hidden rounded-b-2xl border-b border-line-strong bg-surface shadow-2xl sm:max-h-[min(640px,80vh)] sm:max-w-xl sm:rounded-2xl sm:border">
        <div className="flex items-center gap-2 border-b border-line px-3 pt-[env(safe-area-inset-top)] sm:px-4">
          {loading ? <Loader2 className="size-5 shrink-0 animate-spin text-accent" aria-hidden /> : <SearchIcon className="size-5 shrink-0 text-faint" aria-hidden />}
          <input ref={inputRef} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={onKey}
            placeholder="Search pages, servers, incidents, codes…" aria-label="Search" role="combobox" aria-expanded="true"
            aria-controls="search-results" aria-activedescendant={flat.length ? `sr-${active}` : undefined}
            autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} enterKeyHint="go"
            className="vz-search-input h-14 min-w-0 flex-1 bg-transparent text-base text-fg outline-none placeholder:text-faint" />
          {q && <button type="button" onClick={() => { setQ(""); inputRef.current?.focus(); }} aria-label="Clear search"
            className="flex size-9 items-center justify-center rounded-lg text-faint hover:bg-surface-3 hover:text-fg"><X className="size-4" /></button>}
          <button type="button" onClick={close} className="h-9 rounded-lg px-2 text-sm font-medium text-accent sm:hidden">Cancel</button>
          <kbd className="hidden rounded border border-line bg-surface-2 px-1.5 py-0.5 font-mono text-2xs text-faint sm:block">Esc</kbd>
        </div>

        <div ref={listRef} id="search-results" role="listbox" className="scroll-thin flex-1 overflow-y-auto overscroll-contain px-2 pb-3 pt-1 sm:pb-2">
          {groups.map((g) => (
            <div key={g.key} role="group" aria-label={g.title} className="pt-2">
              <p className="flex items-center gap-1.5 px-2.5 pb-1 text-2xs font-semibold uppercase tracking-wider text-faint">
                {g.key === "recent" && <Clock className="size-3" aria-hidden />}{g.title}
              </p>
              {g.items.map((it) => {
                idx += 1;
                const i = idx;
                const Icon = it.icon;
                return (
                  <button key={`${g.key}-${it.to}-${it.code || ""}`} type="button" id={`sr-${i}`} data-idx={i} role="option" aria-selected={i === active}
                    onMouseMove={() => i !== active && setActive(i)} onClick={() => go(it)}
                    className={cx("flex min-h-12 w-full items-center gap-3 rounded-xl px-2.5 py-2 text-left transition",
                      i === active ? "bg-accent-soft" : "hover:bg-surface-3")}>
                    <span className={cx("flex size-9 shrink-0 items-center justify-center rounded-lg", i === active ? "bg-accent text-white" : "bg-surface-3 text-muted")}>
                      <Icon className="size-[18px]" aria-hidden />
                    </span>
                    <span className="min-w-0 flex-1">
                      <span className="block truncate text-sm font-medium text-fg">
                        {it.code && <span className="mr-1.5 font-mono text-xs font-normal text-muted">{it.code}</span>}
                        <Highlight text={it.label} q={term} />
                      </span>
                      {(it.hint || it.sub || it.demo || it.status) && (
                        <span className="mt-0.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted">
                          {(it.hint || it.sub) && <span className="truncate">{it.hint || it.sub}</span>}
                          {it.status && <StatusBadge status={it.status} />}
                          {it.demo && <DemoBadge />}
                        </span>
                      )}
                    </span>
                    {i === active ? <CornerDownLeft className="hidden size-4 shrink-0 text-accent sm:block" aria-hidden /> : <ArrowRight className="size-4 shrink-0 text-faint sm:hidden" aria-hidden />}
                  </button>
                );
              })}
            </div>
          ))}
          {term && !flat.length && !loading && (
            <div className="px-4 py-12 text-center">
              <SearchIcon className="mx-auto size-8 text-faint" aria-hidden />
              <p className="mt-3 text-sm font-medium text-fg">No results for “{term}”</p>
              <p className="mt-1 text-xs text-muted">Try a server name, an incident title or a code like INC-12.</p>
            </div>
          )}
          {term.length === 1 && <p className="px-3 pt-3 text-xs text-muted">Type one more character to search servers, incidents and alerts.</p>}
        </div>

        <div className="hidden items-center gap-4 border-t border-line bg-surface-2 px-4 py-2 text-2xs text-faint sm:flex">
          <span><kbd className="font-mono">↑</kbd> <kbd className="font-mono">↓</kbd> to move</span>
          <span><kbd className="font-mono">↵</kbd> to open</span>
          <span><kbd className="font-mono">esc</kbd> to close</span>
          <span className="ml-auto">Tip: press <kbd className="font-mono">/</kbd> anywhere</span>
        </div>
      </div>
    </div>,
    document.body,
  );

  return overlay || null;
}
