import { useEffect, useId, useRef, useState } from "react";
import { createPortal } from "react-dom";
import clsx from "clsx";
import {
  AlertTriangle, CheckCircle2, Crown, Eye, ChevronLeft, ChevronRight, CircleAlert, CircleDashed, CircleHelp, Inbox, Info,
  Loader2, RefreshCw, Search, ShieldAlert, ShieldCheck, WifiOff, X, XCircle,
} from "lucide-react";

export const cx = clsx;

/* ---------- layout primitives ---------- */
export function Card({ className, children, ...rest }) {
  return <section className={cx("card", className)} {...rest}>{children}</section>;
}

export function CardHeader({ title, subtitle, action, icon: Icon, className }) {
  return (
    <div className={cx("flex items-start justify-between gap-3 px-4 pt-4 sm:px-5", className)}>
      <div className="min-w-0">
        <h2 className="flex items-center gap-2 text-sm font-semibold text-fg">
          {Icon && <Icon className="size-4 text-muted" aria-hidden />}
          {title}
        </h2>
        {subtitle && <p className="mt-0.5 text-xs text-muted">{subtitle}</p>}
      </div>
      {action && <div className="flex shrink-0 items-center gap-2">{action}</div>}
    </div>
  );
}

export function PageHeader({ title, description, actions, children }) {
  return (
    <div className="mb-5 flex flex-col gap-3 sm:mb-6 md:flex-row md:items-end md:justify-between">
      <div className="min-w-0">
        <h1 className="text-xl font-semibold tracking-tight text-fg sm:text-2xl">{title}</h1>
        {description && <p className="mt-1 max-w-3xl text-sm text-muted">{description}</p>}
        {children}
      </div>
      {actions && <div className="flex flex-wrap items-center gap-2">{actions}</div>}
    </div>
  );
}

/* ---------- buttons & inputs ---------- */
const BTN = {
  primary: "bg-accent text-accent-fg hover:brightness-110 shadow-sm",
  secondary: "bg-surface border border-line-strong text-fg hover:bg-surface-3",
  ghost: "text-muted hover:text-fg hover:bg-surface-3",
  danger: "bg-crit text-white hover:brightness-110",
  "danger-outline": "border border-crit/40 text-crit-fg hover:bg-crit-soft",
};

export function Button({ variant = "secondary", size = "md", loading, icon: Icon, className, children, disabled, ...rest }) {
  return (
    <button
      type="button"
      disabled={disabled || loading}
      className={cx(
        "inline-flex select-none items-center justify-center gap-2 whitespace-nowrap rounded-lg font-medium transition disabled:cursor-not-allowed disabled:opacity-50",
        size === "sm" ? "h-9 px-3 text-xs sm:h-8 sm:px-2.5" : size === "icon" ? "size-10 sm:size-9" : "h-11 px-4 text-sm sm:h-9 sm:px-3.5",
        BTN[variant], className,
      )}
      {...rest}
    >
      {loading ? <Loader2 className="size-4 animate-spin" aria-hidden /> : Icon && <Icon className="size-4" aria-hidden />}
      {children}
    </button>
  );
}

export function IconButton({ label, icon: Icon, className, ...rest }) {
  return (
    <button type="button" aria-label={label} title={label}
      className={cx("inline-flex size-10 sm:size-9 items-center justify-center rounded-lg text-muted transition hover:bg-surface-3 hover:text-fg", className)} {...rest}>
      <Icon className="size-[18px]" aria-hidden />
    </button>
  );
}

const inputCls = "h-11 sm:h-9 w-full rounded-lg border border-line-strong bg-surface px-3 text-sm text-fg placeholder:text-faint transition focus:border-accent focus:outline-none focus:ring-2 focus:ring-accent/25 disabled:opacity-60";

export function Field({ label, hint, error, children, className, required }) {
  const id = useId();
  return (
    <div className={cx("space-y-1.5", className)}>
      {label && (
        <label htmlFor={id} className="block text-xs font-medium text-muted">
          {label} {required && <span className="text-crit-fg">*</span>}
        </label>
      )}
      {typeof children === "function" ? children(id) : children}
      {error ? <p className="text-xs text-crit-fg">{error}</p> : hint ? <p className="text-xs text-faint">{hint}</p> : null}
    </div>
  );
}

export const Input = ({ className, ...rest }) => <input className={cx(inputCls, className)} {...rest} />;
export const Textarea = ({ className, ...rest }) => (
  <textarea className={cx(inputCls, "h-auto min-h-24 py-2 font-mono text-xs leading-relaxed", className)} {...rest} />
);
export function Select({ className, options, ...rest }) {
  return (
    <select className={cx(inputCls, "cursor-pointer pr-8", className)} {...rest}>
      {options.map((o) => (
        <option key={String(o.value)} value={o.value}>{o.label}</option>
      ))}
    </select>
  );
}

export function SearchInput({ value, onChange, placeholder = "Search…", className }) {
  return (
    <div className={cx("relative", className)}>
      <Search className="pointer-events-none absolute left-2.5 top-1/2 size-4 -translate-y-1/2 text-faint" aria-hidden />
      <input type="search" value={value} onChange={(e) => onChange(e.target.value)} placeholder={placeholder}
        aria-label={placeholder} className={cx(inputCls, "pl-8")} />
    </div>
  );
}

export function Toggle({ checked, onChange, label, disabled }) {
  return (
    <label className={cx("inline-flex cursor-pointer items-center gap-2.5 text-sm", disabled && "opacity-50")}>
      <button type="button" role="switch" aria-checked={checked} disabled={disabled} onClick={() => onChange(!checked)}
        className={cx("relative h-5 w-9 rounded-full transition", checked ? "bg-accent" : "bg-line-strong")}>
        <span className={cx("absolute top-0.5 size-4 rounded-full bg-white shadow transition", checked ? "left-[18px]" : "left-0.5")} />
      </button>
      {label}
    </label>
  );
}

export function Segmented({ value, onChange, options, className, size = "md" }) {
  return (
    <div role="radiogroup" className={cx("inline-flex rounded-lg border border-line bg-surface-2 p-0.5", className)}>
      {options.map((o) => (
        <button key={o.value} type="button" role="radio" aria-checked={value === o.value} onClick={() => onChange(o.value)}
          className={cx("rounded-md font-medium transition", size === "sm" ? "px-2 py-1 text-xs" : "px-3 py-1.5 text-xs sm:text-sm",
            value === o.value ? "bg-surface text-fg shadow-sm ring-1 ring-line" : "text-muted hover:text-fg")}>
          {o.label}
        </button>
      ))}
    </div>
  );
}

export function Tabs({ value, onChange, tabs }) {
  return (
    <div className="scroll-thin -mx-1 mb-4 flex gap-1 overflow-x-auto border-b border-line px-1">
      {tabs.map((t) => (
        <button key={t.value} type="button" onClick={() => onChange(t.value)}
          className={cx("relative whitespace-nowrap px-3 py-2.5 text-sm font-medium transition",
            value === t.value ? "text-fg" : "text-muted hover:text-fg")}>
          {t.label}
          {t.count != null && <span className="ml-1.5 rounded-full bg-surface-3 px-1.5 py-0.5 text-2xs tabular text-muted">{t.count}</span>}
          {value === t.value && <span className="absolute inset-x-2 -bottom-px h-0.5 rounded-full bg-accent" />}
        </button>
      ))}
    </div>
  );
}

/* ---------- status language (icon + label, never colour alone) ---------- */
const TONE = {
  good: "bg-good-soft text-good-fg ring-good/25",
  warn: "bg-warn-soft text-warn-fg ring-warn/30",
  crit: "bg-crit-soft text-crit-fg ring-crit/30",
  info: "bg-accent-soft text-accent ring-accent/25",
  neutral: "bg-surface-3 text-muted ring-line-strong",
  demo: "bg-demo-soft text-demo ring-demo/30",
};

export function Badge({ tone = "neutral", icon: Icon, children, className, title }) {
  return (
    <span title={title} className={cx("inline-flex items-center gap-1 whitespace-nowrap rounded-md px-1.5 py-0.5 text-2xs font-medium ring-1 ring-inset", TONE[tone], className)}>
      {Icon && <Icon className="size-3" aria-hidden />}
      {children}
    </span>
  );
}

const STATUS = {
  healthy: ["good", CheckCircle2, "Healthy"], up: ["good", CheckCircle2, "Up"], online: ["good", CheckCircle2, "Online"],
  ok: ["good", CheckCircle2, "OK"], resolved: ["good", CheckCircle2, "Resolved"], approved: ["good", CheckCircle2, "Approved"],
  done: ["good", CheckCircle2, "Done"], confirmed: ["good", CheckCircle2, "Confirmed by Admin"], completed: ["good", CheckCircle2, "Completed"],
  warning: ["warn", AlertTriangle, "Warning"], degraded: ["warn", AlertTriangle, "Degraded"], medium: ["warn", AlertTriangle, "Medium"],
  acknowledged: ["info", CircleDashed, "Acknowledged"], pending: ["neutral", CircleDashed, "Pending"],
  collecting_evidence: ["info", Loader2, "Collecting Evidence"], probable_cause: ["warn", CircleAlert, "Probable Cause Identified"],
  unresolved: ["warn", CircleHelp, "Unresolved"], open: ["warn", CircleAlert, "Open"],
  critical: ["crit", XCircle, "Critical"], high: ["crit", ShieldAlert, "High"], down: ["crit", XCircle, "Down"],
  offline: ["crit", WifiOff, "Offline"], failed: ["crit", XCircle, "Failed"], error: ["crit", XCircle, "Error"],
  rejected: ["neutral", XCircle, "Rejected"], dismissed: ["neutral", X, "Dismissed"], expired: ["neutral", CircleDashed, "Expired"],
  low: ["neutral", Info, "Low"], info: ["info", Info, "Info"], unknown: ["neutral", CircleHelp, "Unknown"],
  disconnected: ["neutral", WifiOff, "Disconnected"], not_used: ["neutral", CircleDashed, "Not in use"], active: ["info", CircleAlert, "Active"],
  probable: ["warn", CircleAlert, "Probable"], suspected: ["neutral", CircleHelp, "Suspected"],
  // agent connection
  pending_setup: ["neutral", CircleDashed, "Pending Setup"], connecting: ["info", Loader2, "Connecting"],
  connected: ["good", CheckCircle2, "Connected"], auth_failed: ["crit", ShieldAlert, "Authentication Failed"],
  agent_error: ["warn", AlertTriangle, "Agent Error"], revoked: ["neutral", X, "Token Revoked"],
  // AI diagnosis
  investigating: ["info", Loader2, "Investigating"], identified: ["good", CheckCircle2, "Identified"],
  monitoring: ["info", Eye, "Monitoring"], unconfirmed: ["neutral", CircleHelp, "Unconfirmed"],
};

const ROLE = { owner: ["demo", Crown, "Owner"], admin: ["info", ShieldCheck, "Administrator"], viewer: ["neutral", Eye, "Viewer"] };
export function RoleBadge({ role, className }) {
  const [tone, Icon, text] = ROLE[role] || ["neutral", Eye, role || "—"];
  return <Badge tone={tone} icon={Icon} className={className}>{text}</Badge>;
}

export function StatusBadge({ status, label, className }) {
  const [tone, Icon, text] = STATUS[status] || ["neutral", CircleHelp, status || "—"];
  return <Badge tone={tone} icon={Icon} className={className}>{label || text}</Badge>;
}

export function StatusDot({ status, pulse }) {
  const tone = (STATUS[status] || ["neutral"])[0];
  const color = { good: "bg-good", warn: "bg-warn", crit: "bg-crit", info: "bg-accent", neutral: "bg-faint", demo: "bg-demo" }[tone];
  return (
    <span className="relative inline-flex size-2.5 shrink-0" aria-hidden>
      {pulse && tone === "crit" && <span className={cx("absolute inline-flex size-full animate-ping rounded-full opacity-60", color)} />}
      <span className={cx("relative inline-flex size-2.5 rounded-full", color)} />
    </span>
  );
}

export const DemoBadge = ({ show = true }) =>
  show ? <Badge tone="demo" title="Explicitly labelled demonstration data - not a real server">DEMO DATA</Badge> : null;

export function SeverityBadge({ severity }) {
  return <StatusBadge status={severity === "info" ? "info" : severity} />;
}

/* ---------- feedback states ---------- */
export function Skeleton({ className }) {
  return <div className={cx("animate-pulse rounded-md bg-surface-3", className)} />;
}

export function LoadingBlock({ rows = 4 }) {
  return (
    <div className="space-y-3 p-4 sm:p-5" aria-busy="true" aria-label="Loading">
      {Array.from({ length: rows }).map((_, i) => <Skeleton key={i} className="h-9 w-full" />)}
    </div>
  );
}

export function EmptyState({ icon: Icon = Inbox, title, description, action, className }) {
  return (
    <div className={cx("flex flex-col items-center justify-center px-6 py-10 text-center", className)}>
      <div className="mb-3 rounded-xl bg-surface-3 p-3 text-muted"><Icon className="size-5" aria-hidden /></div>
      <p className="text-sm font-medium text-fg">{title}</p>
      {description && <p className="mt-1 max-w-sm text-xs text-muted">{description}</p>}
      {action && <div className="mt-4">{action}</div>}
    </div>
  );
}

export function ErrorState({ error, onRetry, className }) {
  return (
    <div role="alert" className={cx("flex flex-col items-center justify-center px-6 py-10 text-center", className)}>
      <div className="mb-3 rounded-xl bg-crit-soft p-3 text-crit-fg"><AlertTriangle className="size-5" aria-hidden /></div>
      <p className="text-sm font-medium text-fg">Couldn’t load this data</p>
      <p className="mt-1 max-w-md text-xs text-muted">{error?.message || "Unexpected error"}</p>
      {onRetry && <Button className="mt-4" size="sm" icon={RefreshCw} onClick={onRetry}>Retry</Button>}
    </div>
  );
}

export function QueryState({ query, children, empty, emptyState, rows }) {
  if (query.isLoading) return <LoadingBlock rows={rows} />;
  if (query.isError) return <ErrorState error={query.error} onRetry={() => query.refetch()} />;
  if (empty) return emptyState;
  return children;
}

export function Callout({ tone = "info", title, children, icon: Icon = Info, className, action }) {
  const t = { info: "border-accent/30 bg-accent-soft", warn: "border-warn/40 bg-warn-soft", crit: "border-crit/40 bg-crit-soft",
    demo: "border-demo/40 bg-demo-soft", neutral: "border-line bg-surface-2" }[tone];
  const ic = { info: "text-accent", warn: "text-warn-fg", crit: "text-crit-fg", demo: "text-demo", neutral: "text-muted" }[tone];
  return (
    <div className={cx("flex flex-wrap gap-3 rounded-xl border px-4 py-3 text-sm sm:flex-nowrap", t, className)}>
      <Icon className={cx("mt-0.5 size-4 shrink-0", ic)} aria-hidden />
      <div className="min-w-0 flex-1">
        {title && <p className="font-medium text-fg">{title}</p>}
        {children && <div className="mt-0.5 text-muted">{children}</div>}
      </div>
      {action && <div className="basis-full pl-7 sm:basis-auto sm:shrink-0 sm:pl-0">{action}</div>}
    </div>
  );
}

/* ---------- metric presentation ---------- */
export function StatCard({ label, value, sub, icon: Icon, tone, onClick, loading, badge }) {
  const ring = { crit: "before:bg-crit", warn: "before:bg-warn", good: "before:bg-good", info: "before:bg-accent" }[tone];
  const Comp = onClick ? "button" : "div";
  return (
    <Comp onClick={onClick}
      className={cx("card relative overflow-hidden p-4 text-left transition",
        ring && "before:absolute before:inset-y-3 before:left-0 before:w-[3px] before:rounded-r-full",
        ring, onClick && "hover:border-line-strong hover:shadow-md")}>
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-xs font-medium text-muted">{label}</span>
        {Icon && <Icon className="size-4 shrink-0 text-faint" aria-hidden />}
      </div>
      {loading ? <Skeleton className="mt-2 h-7 w-16" /> : (
        <div className="mt-1.5 flex items-baseline gap-2">
          <span className="text-2xl font-semibold tracking-tight tabular text-fg">{value}</span>
          {badge}
        </div>
      )}
      {sub && <div className="mt-1 truncate text-xs text-muted">{sub}</div>}
    </Comp>
  );
}

export function Meter({ value, max = 100, warn = 85, crit = 95, label, sub }) {
  const pct = value == null ? 0 : Math.max(0, Math.min(100, (value / max) * 100));
  const color = value == null ? "bg-faint" : value >= crit ? "bg-crit" : value >= warn ? "bg-warn" : "bg-accent";
  return (
    <div>
      {(label || sub) && (
        <div className="mb-1 flex items-baseline justify-between gap-2 text-xs">
          <span className="text-muted">{label}</span>
          <span className="tabular font-medium text-fg">{sub}</span>
        </div>
      )}
      <div className="h-1.5 overflow-hidden rounded-full bg-surface-3" role="meter" aria-valuenow={value ?? undefined} aria-valuemin={0} aria-valuemax={max} aria-label={label}>
        <div className={cx("h-full rounded-full transition-all", color)} style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

export function KeyValue({ items, cols = 2 }) {
  return (
    <dl className={cx("grid gap-x-6 gap-y-3 text-sm", cols === 3 ? "sm:grid-cols-3" : cols === 4 ? "sm:grid-cols-2 lg:grid-cols-4" : "sm:grid-cols-2")}>
      {items.filter(Boolean).map(([k, v]) => (
        <div key={k} className="min-w-0">
          <dt className="text-xs text-muted">{k}</dt>
          <dd className="mt-0.5 break-words font-medium text-fg">{v ?? "—"}</dd>
        </div>
      ))}
    </dl>
  );
}

export function Pagination({ page, pages, total, onPage }) {
  if (!pages || pages <= 1) return total != null ? <p className="px-4 py-3 text-xs text-muted sm:px-5">{total} item{total === 1 ? "" : "s"}</p> : null;
  return (
    <div className="flex items-center justify-between gap-2 border-t border-line px-4 py-2.5 sm:px-5">
      <p className="text-xs text-muted tabular">Page {page} of {pages} · {total} items</p>
      <div className="flex gap-1">
        <IconButton label="Previous page" icon={ChevronLeft} disabled={page <= 1} onClick={() => onPage(page - 1)} className="disabled:opacity-40" />
        <IconButton label="Next page" icon={ChevronRight} disabled={page >= pages} onClick={() => onPage(page + 1)} className="disabled:opacity-40" />
      </div>
    </div>
  );
}

/* ---------- overlays ---------- */
/**
 * Freeze the page behind an overlay. overflow:hidden alone does not stop touch scrolling in mobile
 * browsers, so the body is pinned with position:fixed at the current offset and restored afterwards.
 * Reference-counted, so stacked overlays (menu -> dialog) unlock only when the last one closes.
 */
let lockCount = 0;
let lockState = null;
export function useLockScroll(open) {
  useEffect(() => {
    if (!open) return undefined;
    if (lockCount++ === 0) {
      const b = document.body;
      lockState = { y: window.scrollY, style: b.getAttribute("style") || "", path: window.location.pathname };
      Object.assign(b.style, { position: "fixed", top: `-${lockState.y}px`, left: "0", right: "0", width: "100%", overflow: "hidden" });
      document.documentElement.style.overscrollBehavior = "none";
    }
    return () => {
      if (--lockCount > 0 || !lockState) return;
      document.body.setAttribute("style", lockState.style);
      document.documentElement.style.overscrollBehavior = "";
      // Back where the user was, unless the overlay navigated to another page.
      if (window.location.pathname === lockState.path) window.scrollTo(0, lockState.y);
      lockState = null;
    };
  }, [open]);
}

function useEscape(open, onClose) {
  useEffect(() => {
    if (!open) return;
    const h = (e) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", h);
    return () => window.removeEventListener("keydown", h);
  }, [open, onClose]);
}

export function Modal({ open, onClose, title, description, children, footer, size = "md" }) {
  useLockScroll(open);
  useEscape(open, onClose);
  const ref = useRef(null);
  useEffect(() => { if (open) ref.current?.querySelector("input,select,textarea,button")?.focus(); }, [open]);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50 flex items-end justify-center sm:items-center sm:p-4">
      <div className="absolute inset-0 bg-black/50 backdrop-blur-[2px]" onClick={onClose} />
      <div ref={ref} role="dialog" aria-modal="true" aria-label={title}
        className={cx("card relative flex max-h-[92dvh] w-full flex-col rounded-b-none sm:rounded-b-xl",
          size === "lg" ? "sm:max-w-2xl" : size === "xl" ? "sm:max-w-4xl" : "sm:max-w-lg")}>
        <div className="flex items-start justify-between gap-4 border-b border-line px-5 py-4">
          <div>
            <h2 className="text-base font-semibold text-fg">{title}</h2>
            {description && <p className="mt-0.5 text-sm text-muted">{description}</p>}
          </div>
          <IconButton label="Close" icon={X} onClick={onClose} className="-mr-2 -mt-1" />
        </div>
        <div className="scroll-thin overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-col-reverse gap-2 border-t border-line px-5 py-3 sm:flex-row sm:justify-end">{footer}</div>}
      </div>
    </div>,
    document.body,
  );
}

export function ConfirmDialog({ open, onClose, onConfirm, title, description, confirmLabel = "Confirm", danger, loading, children }) {
  return (
    <Modal open={open} onClose={onClose} title={title} description={description}
      footer={<>
        <Button onClick={onClose}>Cancel</Button>
        <Button variant={danger ? "danger" : "primary"} loading={loading} onClick={onConfirm}>{confirmLabel}</Button>
      </>}>
      {children || <p className="text-sm text-muted">This action is recorded in the audit log.</p>}
    </Modal>
  );
}

export function Drawer({ open, onClose, title, subtitle, children, footer, width = "max-w-xl" }) {
  useLockScroll(open);
  useEscape(open, onClose);
  if (!open) return null;
  return createPortal(
    <div className="fixed inset-0 z-50">
      <div className="absolute inset-0 bg-black/50" onClick={onClose} />
      <aside role="dialog" aria-modal="true" aria-label={title}
        className={cx("absolute inset-y-0 right-0 flex w-full flex-col border-l border-line bg-surface shadow-2xl", width)}>
        <div className="flex items-start justify-between gap-3 border-b border-line px-5 py-4">
          <div className="min-w-0">
            <h2 className="truncate text-base font-semibold text-fg">{title}</h2>
            {subtitle && <div className="mt-1 text-sm text-muted">{subtitle}</div>}
          </div>
          <IconButton label="Close" icon={X} onClick={onClose} className="-mr-2" />
        </div>
        <div className="scroll-thin flex-1 overflow-y-auto px-5 py-4">{children}</div>
        {footer && <div className="flex flex-wrap justify-end gap-2 border-t border-line px-5 py-3">{footer}</div>}
      </aside>
    </div>,
    document.body,
  );
}

export function CodeBlock({ value, className }) {
  const text = typeof value === "string" ? value : JSON.stringify(value, null, 2);
  return (
    <pre className={cx("scroll-thin max-h-96 overflow-auto rounded-lg border border-line bg-surface-2 p-3 font-mono text-xs leading-relaxed text-fg", className)}>
      {text}
    </pre>
  );
}

export function useDebounced(value, ms = 300) {
  const [v, setV] = useState(value);
  useEffect(() => { const t = setTimeout(() => setV(value), ms); return () => clearTimeout(t); }, [value, ms]);
  return v;
}
