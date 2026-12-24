export const fmtPct = (v, d = 1) => (v == null || Number.isNaN(v) ? "—" : `${Number(v).toFixed(d)}%`);
export const fmtNum = (v, d = 0) =>
  v == null || Number.isNaN(v) ? "—" : Number(v).toLocaleString(undefined, { maximumFractionDigits: d, minimumFractionDigits: d });
export function fmtBytes(v, d = 1) {
  if (v == null || Number.isNaN(v)) return "—";
  const u = ["B", "KB", "MB", "GB", "TB"];
  let i = 0, n = Math.abs(v);
  while (n >= 1024 && i < u.length - 1) { n /= 1024; i++; }
  return `${(v < 0 ? -n : n).toFixed(i === 0 ? 0 : d)} ${u[i]}`;
}
export const fmtRate = (v) => (v == null ? "—" : `${fmtBytes(v)}/s`);
export const fmtMs = (v) => (v == null ? "—" : v >= 1000 ? `${(v / 1000).toFixed(2)} s` : `${Math.round(v)} ms`);
export function fmtDuration(sec) {
  if (sec == null) return "—";
  const d = Math.floor(sec / 86400), h = Math.floor((sec % 86400) / 3600), m = Math.floor((sec % 3600) / 60);
  if (d) return `${d}d ${h}h`;
  if (h) return `${h}h ${m}m`;
  return `${m}m`;
}
export function fmtMinutes(min) {
  if (min == null) return "—";
  if (min < 60) return `${Math.round(min)} min`;
  if (min < 1440) return `${(min / 60).toFixed(1)} h`;
  return `${(min / 1440).toFixed(1)} d`;
}
export function timeAgo(iso) {
  if (!iso) return "never";
  const s = (Date.now() - new Date(iso).getTime()) / 1000;
  if (s < 45) return "just now";
  if (s < 3600) return `${Math.round(s / 60)} min ago`;
  if (s < 86400) return `${Math.round(s / 3600)} h ago`;
  return `${Math.round(s / 86400)} d ago`;
}
export const fmtTime = (iso) => (iso ? new Date(iso).toLocaleString(undefined, { month: "short", day: "numeric", hour: "2-digit", minute: "2-digit" }) : "—");
export const fmtClock = (iso) => (iso ? new Date(iso).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" }) : "");
export const titleCase = (s) => (s || "").replace(/_/g, " ").replace(/\b\w/g, (c) => c.toUpperCase());

export const METRICS = {
  cpu_pct: { label: "CPU utilisation", fmt: (v) => fmtPct(v), unit: "%", max: 100 },
  mem_pct: { label: "Memory utilisation", fmt: (v) => fmtPct(v), unit: "%", max: 100 },
  swap_pct: { label: "Swap usage", fmt: (v) => fmtPct(v), unit: "%", max: 100 },
  disk_pct: { label: "Disk utilisation", fmt: (v) => fmtPct(v), unit: "%", max: 100 },
  load1: { label: "Load average (1m)", fmt: (v) => fmtNum(v, 2) },
  load5: { label: "Load average (5m)", fmt: (v) => fmtNum(v, 2) },
  load15: { label: "Load average (15m)", fmt: (v) => fmtNum(v, 2) },
  procs: { label: "Running processes", fmt: (v) => fmtNum(v) },
  disk_read_bps: { label: "Disk read", fmt: fmtRate },
  disk_write_bps: { label: "Disk write", fmt: fmtRate },
  net_in_bps: { label: "Inbound traffic", fmt: fmtRate },
  net_out_bps: { label: "Outbound traffic", fmt: fmtRate },
  net_err_ps: { label: "Packet errors", fmt: (v) => `${fmtNum(v, 2)}/s` },
  tcp_conns: { label: "TCP connections", fmt: (v) => fmtNum(v) },
  resp_ms: { label: "Response time", fmt: fmtMs },
  err_rate: { label: "Error rate", fmt: (v) => fmtPct(v, 2), unit: "%" },
  availability: { label: "Availability", fmt: (v) => fmtPct(v, 2), unit: "%" },
  req_count: { label: "Probe requests", fmt: (v) => fmtNum(v) },
  multivariate: { label: "Multivariate pattern", fmt: (v) => fmtNum(v, 2) },
};
export const metricLabel = (m) => METRICS[m]?.label || titleCase(m);
export const metricFmt = (m, v) => (METRICS[m]?.fmt || ((x) => fmtNum(x, 2)))(v);

export const CAUSE_LABEL = {
  memory_exhaustion: "Memory exhaustion", disk_saturation: "Disk saturation", cpu_saturation: "CPU saturation",
  db_connection_saturation: "DB connection saturation", dependency_failure: "Upstream dependency failure",
  network_issue: "Network problem", app_degradation: "Application latency degradation",
  host_unreachable: "Host unreachable", monitoring_failure: "Monitoring pipeline failure",
};
