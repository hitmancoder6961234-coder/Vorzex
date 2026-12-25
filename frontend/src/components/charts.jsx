import { createContext, useContext, useMemo, useRef, useState } from "react";
import {
  Area, AreaChart, Bar, BarChart, CartesianGrid, Line, LineChart, ReferenceArea, ReferenceDot, ReferenceLine,
  ResponsiveContainer, Tooltip, XAxis, YAxis,
} from "recharts";
import { LineChart as LineIcon, Table2 } from "lucide-react";
import { usePhone } from "../lib/hooks";
import { Card, CardHeader, cx, DemoBadge, EmptyState, IconButton, Skeleton } from "./ui";

/**
 * Charts inside a <ChartGroup> share one behaviour:
 *  - onZoom(startMs, endMs): dragging across any chart selects that period (desktop),
 *  - events: [{ t(ms), severity, label }] drawn as markers (alerts) on every chart,
 *  - syncId: hovering one chart shows the same moment on all of them.
 */
const ChartCtx = createContext({});
export function ChartGroup({ onZoom, events, syncId, children }) {
  const value = useMemo(() => ({ onZoom, events, syncId }), [onZoom, events, syncId]);
  return <ChartCtx.Provider value={value}>{children}</ChartCtx.Provider>;
}
const SEV_COLOR = { critical: "var(--crit)", high: "var(--serious)", medium: "var(--warn)", warning: "var(--warn)", low: "var(--faint)", info: "var(--faint)" };
const SEV_RANK = { critical: 0, high: 1, medium: 2, warning: 2, low: 3, info: 4 };

/** Alerts as chart markers: within the visible span, at most ~40, the most severe kept when they crowd together. */
function visibleEvents(events, rows) {
  if (!events?.length || rows.length < 2) return [];
  const t0 = rows[0].t, t1 = rows[rows.length - 1].t;
  const slot = Math.max((t1 - t0) / 60, 1);
  const bySlot = new Map();
  const edge = Math.max(slot * 2, 5 * 60000); // an alert just past either end (common when data stops) is pinned to that edge
  for (const raw of events) {
    if (raw.t < t0 - edge || raw.t > t1 + edge) continue;
    const e = { ...raw, t: Math.min(Math.max(raw.t, t0), t1) };
    const k = Math.floor((e.t - t0) / slot);
    const cur = bySlot.get(k);
    if (!cur) bySlot.set(k, { ...e, count: 1, labels: [e.label] });
    else {
      cur.count += 1;
      cur.labels.push(e.label);
      if ((SEV_RANK[e.severity] ?? 5) < (SEV_RANK[cur.severity] ?? 5)) Object.assign(cur, { severity: e.severity, t: e.t });
    }
  }
  return [...bySlot.values()].slice(0, 40);
}

/** Synchronised hover: snap to this chart's closest point in time (charts on a page may differ slightly). */
function nearestTick(ticks, data) {
  const v = Number(data?.activeLabel);
  if (!ticks?.length || Number.isNaN(v)) return -1;
  let best = 0;
  for (let i = 1; i < ticks.length; i += 1) if (Math.abs(ticks[i].value - v) < Math.abs(ticks[best].value - v)) best = i;
  return best;
}

function EventFlag({ viewBox, color }) {
  if (!viewBox) return null;
  const { x, y } = viewBox;
  return <path d={`M${x - 4.5},${y} L${x + 4.5},${y} L${x},${y + 6} Z`} fill={color} stroke="var(--surface)" strokeWidth={1} />;
}

// Categorical slots in fixed order (validated palette; colour follows the entity, never its rank).
export const SERIES = Array.from({ length: 8 }, (_, i) => `var(--series-${i + 1})`);
const AXIS = { fontSize: 11, fill: "var(--faint)" };

function tickTime(ms, spanMs) {
  const d = new Date(ms);
  if (spanMs > 2 * 86400000) return d.toLocaleDateString(undefined, { month: "short", day: "numeric" });
  return d.toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
}

/** Merge several [{ts, value}] series into rows aligned on a common time grid. */
export function mergeSeries(list, field) {
  const all = list.flatMap((s) => s.points.map((p) => new Date(p.ts).getTime()));
  if (!all.length) return [];
  const first = list.find((s) => s.points.length > 1)?.points;
  let w = 60000;
  if (first) {
    const diffs = first.slice(1).map((p, i) => new Date(p.ts) - new Date(first[i].ts)).sort((a, b) => a - b);
    w = Math.max(60000, diffs[Math.floor(diffs.length / 2)] || 60000);
  }
  const rows = new Map();
  list.forEach((s) => s.points.forEach((p) => {
    const t = Math.round(new Date(p.ts).getTime() / w) * w;
    const row = rows.get(t) || { t };
    row[s.key] = p[field];
    rows.set(t, row);
  }));
  return [...rows.values()].sort((a, b) => a.t - b.t);
}

function ChartTooltip({ active, payload, label, format, series, events, near, zoomable }) {
  if (!active || !payload?.length) return null;
  const byKey = Object.fromEntries(payload.map((p) => [p.dataKey, p.value]));
  const close = (events || []).filter((e) => Math.abs(e.t - label) <= near);
  return (
    <div className="min-w-44 rounded-lg border border-line-strong bg-surface px-3 py-2 text-xs shadow-xl">
      <p className="mb-1.5 font-medium text-muted">{new Date(label).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</p>
      <ul className="space-y-1">
        {series.filter((s) => s.key in byKey).map((s) => (
          <li key={s.key} className="flex items-center justify-between gap-4">
            <span className="flex min-w-0 items-center gap-1.5 text-muted">
              <span className="h-0.5 w-3 shrink-0 rounded-full" style={{ background: s.color }} />
              <span className="truncate">{s.label}</span>
            </span>
            <span className="tabular font-medium text-fg">{format(byKey[s.key])}</span>
          </li>
        ))}
      </ul>
      {close.length > 0 && (
        <ul className="mt-2 space-y-1 border-t border-line pt-1.5">
          {close.slice(0, 3).map((e) => e.labels.slice(0, 3).map((l) => (
            <li key={`${e.t}-${l}`} className="flex items-start gap-1.5 text-fg">
              <span className="mt-1 size-2 shrink-0 rounded-full" style={{ background: SEV_COLOR[e.severity] || "var(--faint)" }} />
              <span className="line-clamp-2">{l}</span>
            </li>
          )))}
          {close.reduce((n, e) => n + e.labels.length, 0) > close.slice(0, 3).reduce((n, e) => n + Math.min(e.labels.length, 3), 0) && (
            <li className="pl-3.5 text-muted">+{close.reduce((n, e) => n + e.labels.length, 0) - close.slice(0, 3).reduce((n, e) => n + Math.min(e.labels.length, 3), 0)} more</li>
          )}
        </ul>
      )}
      {zoomable && <p className="mt-1.5 text-2xs text-faint">Drag across the chart to zoom</p>}
    </div>
  );
}

function Legend({ series }) {
  if (series.length < 2) return null;
  return (
    <ul className="flex flex-wrap gap-x-4 gap-y-1 px-4 pt-2 text-xs text-muted sm:px-5">
      {series.map((s) => (
        <li key={s.key} className="flex items-center gap-1.5">
          <span className="h-0.5 w-3.5 rounded-full" style={{ background: s.color }} aria-hidden />
          {s.label}
        </li>
      ))}
    </ul>
  );
}

function DataTableView({ rows, series, format }) {
  const last = rows.slice(-60).reverse();
  return (
    <div className="scroll-thin max-h-64 overflow-auto px-4 sm:px-5">
      <table className="w-full text-xs">
        <thead className="sticky top-0 bg-surface text-muted">
          <tr><th className="py-1.5 text-left font-medium">Time</th>{series.map((s) => <th key={s.key} className="py-1.5 text-right font-medium">{s.label}</th>)}</tr>
        </thead>
        <tbody className="tabular">
          {last.map((r) => (
            <tr key={r.t} className="border-t border-line">
              <td className="py-1.5 text-muted">{new Date(r.t).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" })}</td>
              {series.map((s) => <td key={s.key} className="py-1.5 text-right text-fg">{format(r[s.key])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/**
 * Time-series chart card. series: [{ key, label, color? }], rows: [{ t(ms), [key]: value }]
 */
export function TimeSeriesCard({
  title, subtitle, rows, series, format = (v) => v, height = 220, area = false, loading, yMax, thresholds = [],
  markers = [], demo, emptyText = "No samples in this time range", icon, className, action, events: ownEvents, onZoom: ownZoom,
}) {
  const ctx = useContext(ChartCtx);
  const onZoom = ownZoom ?? ctx.onZoom;
  const [table, setTable] = useState(false);
  const [drag, setDrag] = useState(null); // { a, b } while selecting
  const dragging = useRef(false);
  const phone = usePhone();
  const zoomable = !!onZoom && !phone;
  const flags = useMemo(() => visibleEvents(ownEvents ?? ctx.events, rows), [ownEvents, ctx.events, rows]);
  const near = rows.length > 1 ? Math.max((rows[rows.length - 1].t - rows[0].t) / 80, 60000) : 60000;
  const zoomHandlers = zoomable ? {
    onMouseDown: (e) => { const t = Number(e?.activeLabel); if (!Number.isNaN(t) && e?.activeLabel != null) { dragging.current = true; setDrag({ a: t, b: t }); } },
    onMouseMove: (e) => { const t = Number(e?.activeLabel); if (dragging.current && e?.activeLabel != null && !Number.isNaN(t)) setDrag((d) => (d ? { ...d, b: t } : d)); },
    onMouseUp: () => {
      if (dragging.current && drag) {
        const s = Math.min(drag.a, drag.b), en = Math.max(drag.a, drag.b);
        if (en - s >= 120000) onZoom(s, en);
      }
      dragging.current = false;
      setDrag(null);
    },
    onMouseLeave: () => { dragging.current = false; setDrag(null); },
  } : {};
  const colored = series.map((s, i) => ({ ...s, color: s.color || SERIES[i % SERIES.length] }));
  const span = rows.length > 1 ? rows[rows.length - 1].t - rows[0].t : 0;
  const latest = rows.length && series.length === 1 ? rows[rows.length - 1][series[0].key] : undefined;
  const id = useMemo(() => Math.random().toString(36).slice(2, 8), []);
  const Chart = area ? AreaChart : LineChart;
  return (
    <Card className={cx("flex flex-col", className)}>
      <CardHeader icon={icon} title={<span className="flex items-center gap-2">{title} <DemoBadge show={!!demo} /></span>}
        subtitle={subtitle ?? (latest != null ? <>Latest <span className="tabular font-medium text-fg">{format(latest)}</span></> : null)}
        action={<>
          {action}
          <IconButton label={table ? "Show chart" : "Show data table"} icon={table ? LineIcon : Table2} onClick={() => setTable(!table)} className="size-8" />
        </>} />
      <Legend series={colored} />
      <div className="mt-2 flex-1 pb-3">
        {loading ? <div className="px-5"><Skeleton className="w-full" style={{ height }} /></div>
          : !rows.length ? <EmptyState title={emptyText} className="py-8" />
          : table ? <DataTableView rows={rows} series={colored} format={format} />
          : (
            <div style={{ height }} className="pr-3">
              <ResponsiveContainer width="100%" height="100%">
                <Chart data={rows} margin={{ top: 10, right: phone ? 18 : 6, bottom: 0, left: 0 }} syncId={ctx.syncId} syncMethod={nearestTick}
                  className={zoomable ? "cursor-crosshair select-none" : undefined} {...zoomHandlers}>
                  {area && (
                    <defs>
                      {colored.map((s) => (
                        <linearGradient key={s.key} id={`g-${id}-${s.key}`} x1="0" y1="0" x2="0" y2="1">
                          <stop offset="0%" stopColor={s.color} stopOpacity={0.22} />
                          <stop offset="100%" stopColor={s.color} stopOpacity={0} />
                        </linearGradient>
                      ))}
                    </defs>
                  )}
                  <CartesianGrid stroke="var(--grid)" vertical={false} />
                  <XAxis dataKey="t" type="number" scale="time" domain={["dataMin", "dataMax"]} tick={AXIS} tickLine={false}
                    axisLine={{ stroke: "var(--line)" }} tickFormatter={(v) => tickTime(v, span)} minTickGap={phone ? 44 : 36} />
                  <YAxis tick={AXIS} tickLine={false} axisLine={false} width={phone ? 50 : 66} tickCount={5} tickFormatter={(v) => String(format(v)).replace(/\.0+(?=\s|%|$)/, "").replace(/(\.\d)\d+/, "$1")}
                    domain={[0, yMax ?? "auto"]} allowDataOverflow={false} />
                  <Tooltip content={<ChartTooltip format={format} series={colored} events={flags} near={near} zoomable={zoomable && !drag} />}
                    cursor={{ stroke: "var(--muted)", strokeWidth: 1, strokeDasharray: "3 3" }} isAnimationActive={false} />
                  {flags.map((e) => (
                    <ReferenceLine key={`ev-${e.t}`} x={e.t} stroke={SEV_COLOR[e.severity] || "var(--faint)"} strokeOpacity={0.45} strokeWidth={1}
                      strokeDasharray="2 3" ifOverflow="hidden" label={<EventFlag color={SEV_COLOR[e.severity] || "var(--faint)"} />} />
                  ))}
                  {drag && drag.a !== drag.b && (
                    <ReferenceArea x1={Math.min(drag.a, drag.b)} x2={Math.max(drag.a, drag.b)} fill="var(--accent)" fillOpacity={0.12}
                      stroke="var(--accent)" strokeOpacity={0.5} />
                  )}
                  {thresholds.map((th) => (
                    <ReferenceLine key={th.label} y={th.value} stroke={th.tone === "crit" ? "var(--crit)" : "var(--warn)"} strokeDasharray="4 4"
                      label={{ value: th.label, position: "insideTopRight", fontSize: 10, fill: "var(--muted)" }} />
                  ))}
                  {markers.map((m, i) => m.end
                    ? <ReferenceArea key={i} x1={m.t} x2={m.end} fill="var(--crit)" fillOpacity={0.06} />
                    : <ReferenceDot key={i} x={m.t} y={m.y} r={4} fill="var(--crit)" stroke="var(--surface)" strokeWidth={2} />)}
                  {colored.map((s) => area ? (
                    <Area key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={1.75}
                      fill={`url(#g-${id}-${s.key})`} dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }}
                      connectNulls isAnimationActive={false} />
                  ) : (
                    <Line key={s.key} type="monotone" dataKey={s.key} name={s.label} stroke={s.color} strokeWidth={1.75}
                      dot={false} activeDot={{ r: 4, strokeWidth: 2, stroke: "var(--surface)" }} connectNulls isAnimationActive={false} />
                  ))}
                </Chart>
              </ResponsiveContainer>
            </div>
          )}
      </div>
    </Card>
  );
}

/** Simple vertical bar chart (counts per category/day). */
export function BarCard({ title, subtitle, data, xKey, bars, height = 220, loading, format = (v) => v, icon, stacked }) {
  const colored = bars.map((b, i) => ({ ...b, color: b.color || SERIES[i % SERIES.length] }));
  const [table, setTable] = useState(false);
  return (
    <Card className="flex flex-col">
      <CardHeader icon={icon} title={title} subtitle={subtitle}
        action={<IconButton label={table ? "Show chart" : "Show data table"} icon={table ? LineIcon : Table2} onClick={() => setTable(!table)} className="size-8" />} />
      <Legend series={colored} />
      <div className="mt-2 pb-3">
        {loading ? <div className="px-5"><Skeleton className="w-full" style={{ height }} /></div>
          : !data?.length ? <EmptyState title="No data in this range" className="py-8" />
          : table ? (
            <div className="scroll-thin max-h-64 overflow-auto px-5">
              <table className="w-full text-xs"><thead className="text-muted"><tr><th className="py-1.5 text-left font-medium">{xKey}</th>
                {colored.map((b) => <th key={b.key} className="py-1.5 text-right font-medium">{b.label}</th>)}</tr></thead>
                <tbody className="tabular">{data.map((r) => <tr key={r[xKey]} className="border-t border-line"><td className="py-1.5 text-muted">{r[xKey]}</td>
                  {colored.map((b) => <td key={b.key} className="py-1.5 text-right">{format(r[b.key])}</td>)}</tr>)}</tbody></table>
            </div>
          ) : (
            <div style={{ height }} className="pr-3">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={data} margin={{ top: 6, right: 6, bottom: 0, left: 0 }} barCategoryGap="25%">
                  <CartesianGrid stroke="var(--grid)" vertical={false} />
                  <XAxis dataKey={xKey} tick={AXIS} tickLine={false} axisLine={{ stroke: "var(--line)" }} minTickGap={12}
                    tickFormatter={(v) => (String(v).length === 10 ? String(v).slice(5) : String(v).slice(0, 14))} />
                  <YAxis tick={AXIS} tickLine={false} axisLine={false} width={40} allowDecimals={false} tickFormatter={format} />
                  <Tooltip cursor={{ fill: "var(--surface-3)" }} isAnimationActive={false}
                    content={({ active, payload, label }) => active && payload?.length ? (
                      <div className="rounded-lg border border-line-strong bg-surface px-3 py-2 text-xs shadow-xl">
                        <p className="mb-1 font-medium text-muted">{label}</p>
                        {payload.map((p) => <p key={p.dataKey} className="flex justify-between gap-4"><span className="text-muted">{p.name}</span><span className="tabular font-medium text-fg">{format(p.value)}</span></p>)}
                      </div>) : null} />
                  {colored.map((b) => (
                    <Bar key={b.key} dataKey={b.key} name={b.label} fill={b.color} radius={stacked ? 0 : [4, 4, 0, 0]}
                      stackId={stacked ? "s" : undefined} stroke="var(--surface)" strokeWidth={stacked ? 1 : 0} isAnimationActive={false} maxBarSize={28} />
                  ))}
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
      </div>
    </Card>
  );
}

/** Tiny inline trend for tables/cards (no axes). */
export function Sparkline({ values, color = "var(--series-1)", height = 28, width = 96 }) {
  const v = (values || []).filter((x) => x != null);
  if (v.length < 2) return <span className="text-xs text-faint">—</span>;
  const min = Math.min(...v), max = Math.max(...v), r = max - min || 1;
  const pts = v.map((x, i) => `${(i / (v.length - 1)) * width},${height - 2 - ((x - min) / r) * (height - 4)}`).join(" ");
  return (
    <svg width={width} height={height} viewBox={`0 0 ${width} ${height}`} aria-hidden className="overflow-visible">
      <polyline points={pts} fill="none" stroke={color} strokeWidth="1.75" strokeLinejoin="round" strokeLinecap="round" />
    </svg>
  );
}
