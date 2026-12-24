import { useState } from "react";
import { CalendarRange } from "lucide-react";
import { Button, Input, Modal, Segmented } from "./ui";

export const RANGE_OPTIONS = [
  { value: "1h", label: "1h" }, { value: "6h", label: "6h" }, { value: "24h", label: "24h" }, { value: "7d", label: "7d" },
];

/** value: { range: "24h" } | { start, end } (ISO) */
export function toParams(v) {
  return v.range ? { range: v.range } : { start: v.start, end: v.end };
}

export default function TimeRange({ value, onChange, options = RANGE_OPTIONS }) {
  const [open, setOpen] = useState(false);
  const local = (d) => new Date(d.getTime() - d.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
  const [start, setStart] = useState(local(new Date(Date.now() - 86400000)));
  const [end, setEnd] = useState(local(new Date()));
  const custom = !value.range;
  return (
    <div className="flex items-center gap-2">
      <Segmented value={custom ? "" : value.range} onChange={(r) => onChange({ range: r })} options={options} />
      <Button size="sm" variant={custom ? "primary" : "secondary"} icon={CalendarRange} onClick={() => setOpen(true)} className="h-[34px]">
        <span className="hidden sm:inline">{custom ? "Custom" : "Custom range"}</span>
      </Button>
      <Modal open={open} onClose={() => setOpen(false)} title="Custom date range" footer={<>
        <Button onClick={() => setOpen(false)}>Cancel</Button>
        <Button variant="primary" disabled={!start || !end || start >= end}
          onClick={() => { onChange({ start: new Date(start).toISOString(), end: new Date(end).toISOString() }); setOpen(false); }}>
          Apply
        </Button>
      </>}>
        <div className="grid gap-4 sm:grid-cols-2">
          <label className="space-y-1.5 text-xs font-medium text-muted">From<Input type="datetime-local" value={start} onChange={(e) => setStart(e.target.value)} /></label>
          <label className="space-y-1.5 text-xs font-medium text-muted">To<Input type="datetime-local" value={end} onChange={(e) => setEnd(e.target.value)} /></label>
        </div>
        {start >= end && <p className="mt-3 text-xs text-crit-fg">The start must be before the end.</p>}
      </Modal>
    </div>
  );
}
