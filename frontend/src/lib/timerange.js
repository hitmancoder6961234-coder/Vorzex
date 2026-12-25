// Time ranges used by every chart and list.
// A value is either relative, { range: "24h" } (rolls forward with "now"), or absolute, { start, end } (ISO strings).
import { useCallback, useMemo } from "react";
import { useSearchParams } from "react-router-dom";

const MIN = 60_000, HOUR = 60 * MIN, DAY = 24 * HOUR;

// Relative windows the backend accepts (backend/app/routers/util.py RANGES).
export const RELATIVE = [
  { value: "15m", label: "Last 15 minutes", short: "15m", ms: 15 * MIN },
  { value: "1h", label: "Last 1 hour", short: "1h", ms: HOUR },
  { value: "3h", label: "Last 3 hours", short: "3h", ms: 3 * HOUR },
  { value: "6h", label: "Last 6 hours", short: "6h", ms: 6 * HOUR },
  { value: "12h", label: "Last 12 hours", short: "12h", ms: 12 * HOUR },
  { value: "24h", label: "Last 24 hours", short: "24h", ms: DAY },
  { value: "7d", label: "Last 7 days", short: "7d", ms: 7 * DAY },
  { value: "30d", label: "Last 30 days", short: "30d", ms: 30 * DAY },
  { value: "90d", label: "Last 90 days", short: "90d", ms: 90 * DAY },
];
const REL = Object.fromEntries(RELATIVE.map((r) => [r.value, r]));
export const isRelative = (v) => !!v?.range && !!REL[v.range];

const startOfDay = (d) => { const x = new Date(d); x.setHours(0, 0, 0, 0); return x; };
const addDays = (d, n) => { const x = new Date(d); x.setDate(x.getDate() + n); return x; };
const startOfWeek = (d) => { const x = startOfDay(d); return addDays(x, -((x.getDay() + 6) % 7)); }; // Monday

/** Calendar shortcuts: resolved to fixed start/end when picked. */
export const CALENDAR = [
  { value: "today", label: "Today", get: (n) => [startOfDay(n), n] },
  { value: "yesterday", label: "Yesterday", get: (n) => [addDays(startOfDay(n), -1), startOfDay(n)] },
  { value: "this-week", label: "This week", get: (n) => [startOfWeek(n), n] },
  { value: "last-week", label: "Last week", get: (n) => [addDays(startOfWeek(n), -7), startOfWeek(n)] },
  { value: "this-month", label: "This month", get: (n) => [new Date(n.getFullYear(), n.getMonth(), 1), n] },
  { value: "last-month", label: "Last month", get: (n) => [new Date(n.getFullYear(), n.getMonth() - 1, 1), new Date(n.getFullYear(), n.getMonth(), 1)] },
];

export const absolute = (s, e) => ({ start: new Date(s).toISOString(), end: new Date(e).toISOString() });

export function toParams(v) {
  return v.range ? { range: v.range } : { start: v.start, end: v.end };
}

/** The window a value covers right now, as [startMs, endMs]. */
export function bounds(v, now = Date.now()) {
  if (isRelative(v)) return [now - REL[v.range].ms, now];
  return [new Date(v.start).getTime(), new Date(v.end).getTime()];
}

/** Move the window back (-1) or forward (+1) by its own length. Forward never passes "now". */
export function shift(v, dir, now = Date.now()) {
  const [s, e] = bounds(v, now);
  const len = e - s;
  if (dir > 0 && e + len >= now - MIN) return isRelative(v) ? v : { range: closestRelative(len) };
  return absolute(s + dir * len, e + dir * len);
}
const closestRelative = (len) => RELATIVE.reduce((b, r) => (Math.abs(r.ms - len) < Math.abs(b.ms - len) ? r : b)).value;

export const canShiftForward = (v, now = Date.now()) => !isRelative(v) && bounds(v, now)[1] < now - MIN;

const MONTHS = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const two = (n) => String(n).padStart(2, "0");
const hm = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const dayLabel = (d, withYear) => `${d.getDate()} ${MONTHS[d.getMonth()]}${withYear ? ` ${d.getFullYear()}` : ""}`;
const isMidnight = (d) => d.getHours() === 0 && d.getMinutes() === 0;

/** Human label: "Last 24 hours", "24 Dec 14:00 – 25 Dec 09:30", "Mon 1 – 7 Dec" … */
export function label(v, now = new Date()) {
  if (isRelative(v)) return REL[v.range].label;
  const s = new Date(v.start), e = new Date(v.end);
  const yr = s.getFullYear() !== now.getFullYear() || e.getFullYear() !== now.getFullYear();
  if (isMidnight(s) && isMidnight(e)) {
    const last = addDays(e, -1);
    return last.getTime() === s.getTime() ? dayLabel(s, yr) : `${dayLabel(s, yr)} – ${dayLabel(last, yr)}`;
  }
  if (startOfDay(s).getTime() === startOfDay(e).getTime()) return `${dayLabel(s, yr)}, ${hm(s)} – ${hm(e)}`;
  return `${dayLabel(s, yr)} ${hm(s)} – ${dayLabel(e, yr)} ${hm(e)}`;
}

/** Short label for the trigger button on phones. */
export function shortLabel(v) {
  if (isRelative(v)) return REL[v.range].short;
  const s = new Date(v.start), e = new Date(v.end);
  return `${dayLabel(s)} – ${dayLabel(isMidnight(e) ? addDays(e, -1) : e)}`;
}

/** Drag-to-zoom handler for charts: selects that period, and the browser's Back button returns to the previous one. */
export function useZoom(setRange) {
  return useCallback((s, e) => setRange(absolute(s, e), { push: true }), [setRange]);
}

/** Alerts as chart markers. */
export const alertEvents = (list, withServer = false) => (list || []).map((a) => ({
  t: new Date(a.ts || a.first_seen).getTime(), severity: a.severity,
  label: withServer && a.server_name ? `${a.title} · ${a.server_name}` : a.title,
}));

/** Parse a value from URL search params, or null. */
export function fromSearch(sp) {
  const r = sp.get("range");
  if (r && REL[r]) return { range: r };
  const f = sp.get("from"), t = sp.get("to");
  if (f && t) {
    const s = new Date(f), e = new Date(t);
    if (!isNaN(s) && !isNaN(e) && s < e) return { start: s.toISOString(), end: e.toISOString() };
  }
  return null;
}

/**
 * Time range state kept in the page address (?range=24h or ?from=…&to=…), so a view can be bookmarked,
 * shared and survives a reload. Other query parameters (tabs, filters) are left alone.
 */
export function useTimeRange(defaultRange = "24h") {
  const [sp, setSp] = useSearchParams();
  const key = `${sp.get("range") || ""}|${sp.get("from") || ""}|${sp.get("to") || ""}`;
  // eslint-disable-next-line react-hooks/exhaustive-deps
  const value = useMemo(() => fromSearch(sp) || { range: defaultRange }, [key, defaultRange]);
  const set = useCallback((v, { push = false } = {}) => {
    setSp((prev) => {
      const n = new URLSearchParams(prev);
      n.delete("range"); n.delete("from"); n.delete("to");
      if (v.range) { if (v.range !== defaultRange) n.set("range", v.range); }
      else { n.set("from", v.start); n.set("to", v.end); }
      n.delete("page");
      return n;
    }, { replace: !push });
  }, [setSp, defaultRange]);
  return [value, set];
}
