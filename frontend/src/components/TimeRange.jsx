import { useEffect, useMemo, useRef, useState } from "react";
import { CalendarRange, ChevronDown, ChevronLeft, ChevronRight, X } from "lucide-react";
import {
  absolute, CALENDAR, canShiftForward, isRelative, label, RELATIVE, shift, shortLabel,
} from "../lib/timerange";
import { Button, cx, useLockScroll } from "./ui";

export { alertEvents, toParams, useTimeRange, useZoom } from "../lib/timerange";

const two = (n) => String(n).padStart(2, "0");
const ymd = (d) => `${d.getFullYear()}-${two(d.getMonth() + 1)}-${two(d.getDate())}`;
const hm = (d) => `${two(d.getHours())}:${two(d.getMinutes())}`;
const parseDay = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
const WEEKDAYS = ["Mo", "Tu", "We", "Th", "Fr", "Sa", "Su"];
const MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const MAX_DAYS = 366;

/** Turn the form fields into a start/end pair. "23:59" as the end time means "to the end of that day". */
function compose(f, now) {
  if (!f.fromDate || !f.toDate) return { error: "Pick a start and an end day." };
  const s = parseDay(f.fromDate);
  const [sh, sm] = (f.fromTime || "00:00").split(":").map(Number);
  s.setHours(sh, sm, 0, 0);
  let e = parseDay(f.toDate);
  if ((f.toTime || "23:59") === "23:59") e.setDate(e.getDate() + 1);
  else { const [eh, em] = f.toTime.split(":").map(Number); e.setHours(eh, em, 0, 0); }
  if (e > now) e = now;
  if (s >= now) return { error: "The start is in the future." };
  if (s >= e) return { error: "The start must be before the end." };
  if (e - s > MAX_DAYS * 86400000) return { error: `Pick at most ${MAX_DAYS} days.` };
  return { start: s, end: e };
}

function fieldsFor(value, now) {
  const s = isRelative(value) ? new Date(now - (RELATIVE.find((r) => r.value === value.range)?.ms || 86400000)) : new Date(value.start);
  let e = isRelative(value) ? now : new Date(value.end);
  const endsAtMidnight = e.getHours() === 0 && e.getMinutes() === 0 && e > s;
  if (endsAtMidnight) e = new Date(e.getTime() - 60000);
  return { fromDate: ymd(s), fromTime: hm(s), toDate: ymd(e), toTime: endsAtMidnight ? "23:59" : hm(e) };
}

function Calendar({ fromDate, toDate, onPick, today }) {
  const init = toDate ? parseDay(toDate) : today;
  const [month, setMonth] = useState(new Date(init.getFullYear(), init.getMonth(), 1));
  const [hover, setHover] = useState(null);
  const days = useMemo(() => {
    const first = new Date(month);
    const lead = (first.getDay() + 6) % 7;
    const count = new Date(month.getFullYear(), month.getMonth() + 1, 0).getDate();
    return [...Array(lead).fill(null), ...Array.from({ length: count }, (_, i) => new Date(month.getFullYear(), month.getMonth(), i + 1))];
  }, [month]);
  const a = fromDate ? parseDay(fromDate).getTime() : null;
  const b = toDate ? parseDay(toDate).getTime() : null;
  const picking = a != null && b == null;
  const lo = picking && hover != null ? Math.min(a, hover) : a;
  const hi = picking && hover != null ? Math.max(a, hover) : b;
  const lastDay = new Date(today.getFullYear(), today.getMonth(), today.getDate()).getTime();
  const nextDisabled = new Date(month.getFullYear(), month.getMonth() + 1, 1).getTime() > lastDay;
  return (
    <div className="select-none">
      <div className="mb-2 flex items-center justify-between">
        <button type="button" aria-label="Previous month" onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() - 1, 1))}
          className="inline-flex size-8 items-center justify-center rounded-md text-muted hover:bg-surface-3 hover:text-fg"><ChevronLeft className="size-4" /></button>
        <p className="text-sm font-semibold text-fg" aria-live="polite">{MONTHS[month.getMonth()]} {month.getFullYear()}</p>
        <button type="button" aria-label="Next month" disabled={nextDisabled} onClick={() => setMonth(new Date(month.getFullYear(), month.getMonth() + 1, 1))}
          className="inline-flex size-8 items-center justify-center rounded-md text-muted hover:bg-surface-3 hover:text-fg disabled:opacity-30"><ChevronRight className="size-4" /></button>
      </div>
      <div className="grid grid-cols-7 text-center text-2xs font-medium text-faint">
        {WEEKDAYS.map((w) => <span key={w} className="py-1">{w}</span>)}
      </div>
      <div className="grid grid-cols-7" role="grid" aria-label="Choose days" onMouseLeave={() => setHover(null)}>
        {days.map((d, i) => {
          if (!d) return <span key={`x${i}`} />;
          const t = d.getTime();
          const future = t > lastDay;
          const edge = t === lo || t === hi;
          const inside = lo != null && hi != null && t > lo && t < hi;
          return (
            <button key={t} type="button" disabled={future} aria-pressed={edge}
              aria-label={d.toDateString()}
              onMouseEnter={() => setHover(t)} onClick={() => onPick(ymd(d))}
              className={cx("relative h-9 text-sm tabular transition disabled:cursor-not-allowed disabled:text-faint/50",
                inside && "bg-accent-soft text-fg",
                t === lo && hi != null && hi !== lo && "rounded-l-lg bg-accent-soft",
                t === hi && lo != null && hi !== lo && "rounded-r-lg bg-accent-soft")}>
              <span className={cx("mx-auto flex size-9 items-center justify-center rounded-lg",
                edge ? "bg-accent font-semibold text-accent-fg" : !future && "hover:bg-surface-3",
                !edge && t === lastDay && "font-semibold text-accent")}>{d.getDate()}</span>
            </button>
          );
        })}
      </div>
    </div>
  );
}

function Picker({ value, onApply, onClose }) {
  const now = useMemo(() => new Date(), []);
  const [f, setF] = useState(() => fieldsFor(value, now));
  const [pickingEnd, setPickingEnd] = useState(false);
  const res = compose(f, now);
  const set = (k) => (e) => setF((p) => ({ ...p, [k]: e.target.value }));
  const pick = (day) => {
    if (!pickingEnd) { setF((p) => ({ ...p, fromDate: day, toDate: "", fromTime: "00:00", toTime: "23:59" })); setPickingEnd(true); }
    else {
      setF((p) => (day < p.fromDate ? { ...p, fromDate: day, toDate: p.fromDate } : { ...p, toDate: day }));
      setPickingEnd(false);
    }
  };
  const quick = "rounded-full border border-line px-3 py-1.5 text-left text-sm transition sm:w-full sm:rounded-md sm:border-0 sm:px-2.5";
  return (
    <div className="scroll-thin flex max-h-[85dvh] flex-col overflow-y-auto overscroll-contain sm:max-h-none sm:flex-row sm:overflow-visible">
      <div className="flex shrink-0 flex-col gap-3 border-b border-line p-3 sm:w-48 sm:border-b-0 sm:border-r">
        <div>
          <p className="mb-1 px-2.5 text-2xs font-semibold uppercase tracking-wider text-faint">Relative</p>
          <ul className="flex flex-wrap gap-1.5 sm:block">
            {RELATIVE.map((r) => (
              <li key={r.value}>
                <button type="button" onClick={() => onApply({ range: r.value })}
                  className={cx(quick, value.range === r.value ? "bg-accent-soft font-medium text-accent" : "text-fg hover:bg-surface-3")}>{r.label}</button>
              </li>
            ))}
          </ul>
        </div>
        <div>
          <p className="mb-1 px-2.5 text-2xs font-semibold uppercase tracking-wider text-faint">Calendar</p>
          <ul className="flex flex-wrap gap-1.5 sm:block">
            {CALENDAR.map((c) => (
              <li key={c.value}>
                <button type="button" onClick={() => { const [s, e] = c.get(new Date()); onApply(absolute(s, e)); }}
                  className={cx(quick, "text-fg hover:bg-surface-3")}>{c.label}</button>
              </li>
            ))}
          </ul>
        </div>
      </div>
      <div className="flex-1 p-4 sm:w-[300px]">
        <Calendar fromDate={f.fromDate} toDate={f.toDate} onPick={pick} today={now} />
        <p className="mt-1 text-center text-2xs text-faint">{pickingEnd ? "Now pick the end day" : "Pick a start day, then an end day"}</p>
        <div className="mt-3 grid grid-cols-[1fr_auto] gap-2">
          <label className="col-span-2 -mb-1 text-2xs font-semibold uppercase tracking-wider text-faint" htmlFor="tr-from-d">From</label>
          <input id="tr-from-d" type="date" value={f.fromDate} max={ymd(now)} onChange={set("fromDate")} aria-label="Start day" className="tr-in" />
          <input type="time" value={f.fromTime} onChange={set("fromTime")} aria-label="Start time" className="tr-in w-[8.5rem]" />
          <label className="col-span-2 -mb-1 mt-1 text-2xs font-semibold uppercase tracking-wider text-faint" htmlFor="tr-to-d">To</label>
          <input id="tr-to-d" type="date" value={f.toDate} max={ymd(now)} onChange={set("toDate")} aria-label="End day" className="tr-in" />
          <input type="time" value={f.toTime} onChange={set("toTime")} aria-label="End time" className="tr-in w-[8.5rem]" />
        </div>
        <p className={cx("mt-2 min-h-4 text-xs", res.error ? "text-crit-fg" : "text-faint")} role={res.error ? "alert" : undefined}>
          {res.error || label(absolute(res.start, res.end))}
        </p>
        <div className="mt-3 flex justify-end gap-2">
          <Button size="sm" onClick={onClose}>Cancel</Button>
          <Button size="sm" variant="primary" disabled={!!res.error} onClick={() => onApply(absolute(res.start, res.end))}>Apply</Button>
        </div>
      </div>
    </div>
  );
}

/**
 * The time range control used across the app: previous / range button / next.
 * value: { range: "24h" } | { start, end } (ISO). Pair with useTimeRange() to keep it in the page address.
 */
export default function TimeRange({ value, onChange, className }) {
  const [open, setOpen] = useState(false);
  const [phone, setPhone] = useState(() => typeof window !== "undefined" && window.matchMedia?.("(max-width: 639px)").matches);
  const ref = useRef(null);
  useLockScroll(open && phone);
  useEffect(() => {
    const mq = window.matchMedia?.("(max-width: 639px)");
    if (!mq) return undefined;
    const h = () => setPhone(mq.matches);
    mq.addEventListener?.("change", h);
    return () => mq.removeEventListener?.("change", h);
  }, []);
  useEffect(() => {
    if (!open) return undefined;
    const down = (e) => { if (!phone && ref.current && !ref.current.contains(e.target)) setOpen(false); };
    const key = (e) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", down);
    document.addEventListener("keydown", key);
    return () => { document.removeEventListener("mousedown", down); document.removeEventListener("keydown", key); };
  }, [open, phone]);
  const apply = (v) => { onChange(v); setOpen(false); };
  const live = isRelative(value);
  const fwd = canShiftForward(value);
  const seg = "inline-flex h-9 items-center justify-center border border-line-strong bg-surface text-muted transition hover:bg-surface-3 hover:text-fg sm:h-8";

  return (
    <div ref={ref} className={cx("relative inline-flex", className)}>
      <button type="button" aria-label="Previous period" title="Previous period" onClick={() => onChange(shift(value, -1))}
        className={cx(seg, "w-9 rounded-l-lg sm:w-8")}><ChevronLeft className="size-4" /></button>
      <button type="button" onClick={() => setOpen(!open)} aria-haspopup="dialog" aria-expanded={open}
        title={label(value)}
        className={cx(seg, "-ml-px gap-2 px-3 text-xs font-medium text-fg", open && "bg-surface-3")}>
        <CalendarRange className="size-4 text-muted" aria-hidden />
        <span className="hidden whitespace-nowrap md:inline">{label(value)}</span>
        <span className="whitespace-nowrap md:hidden">{shortLabel(value)}</span>
        {live && <span className="relative flex size-1.5" title="Updates automatically"><span className="absolute inline-flex size-full animate-ping rounded-full bg-good opacity-60" /><span className="relative inline-flex size-1.5 rounded-full bg-good" /></span>}
        <ChevronDown className="size-3.5 text-faint" aria-hidden />
      </button>
      <button type="button" aria-label="Next period" title={fwd ? "Next period" : "Already showing the latest data"} disabled={!fwd}
        onClick={() => onChange(shift(value, 1))}
        className={cx(seg, "-ml-px w-9 rounded-r-lg disabled:cursor-not-allowed disabled:opacity-40 disabled:hover:bg-surface sm:w-8")}><ChevronRight className="size-4" /></button>
      {!live && (
        <button type="button" onClick={() => onChange({ range: "24h" })} title="Back to live data (last 24 hours)"
          className="ml-2 hidden h-8 items-center gap-1 rounded-lg px-2 text-xs font-medium text-accent hover:bg-accent-soft sm:inline-flex">
          Live
        </button>
      )}

      {open && (phone ? (
        <div className="fixed inset-0 z-[70]" role="dialog" aria-modal="true" aria-label="Choose time range">
          <div className="vz-fade absolute inset-0 bg-black/50 backdrop-blur-sm" onClick={() => setOpen(false)} />
          <div className="vz-sheet absolute inset-x-0 bottom-0 rounded-t-2xl border-t border-line bg-surface pb-[env(safe-area-inset-bottom)] shadow-2xl">
            <div className="flex items-center justify-between border-b border-line px-4 py-3">
              <p className="text-sm font-semibold text-fg">Time range</p>
              <button type="button" aria-label="Close" onClick={() => setOpen(false)} className="inline-flex size-9 items-center justify-center rounded-lg text-muted hover:bg-surface-3"><X className="size-4" /></button>
            </div>
            <Picker value={value} onApply={apply} onClose={() => setOpen(false)} />
          </div>
        </div>
      ) : (
        <div role="dialog" aria-label="Choose time range" className="card vz-drop absolute right-0 top-full z-40 mt-2 overflow-hidden shadow-xl">
          <Picker value={value} onApply={apply} onClose={() => setOpen(false)} />
        </div>
      ))}
    </div>
  );
}
