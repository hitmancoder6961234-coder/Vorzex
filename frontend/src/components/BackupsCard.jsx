import { CloudOff, CloudUpload, Database, FileText, HardDriveDownload, Loader2, RefreshCw, Server } from "lucide-react";
import { api } from "../lib/api";
import { useAction, useApi } from "../lib/hooks";
import { fmtBytes, fmtTime, timeAgo } from "../lib/format";
import { Badge, Button, Callout, Card, CardHeader, EmptyState, LoadingBlock, StatusBadge } from "./ui";

/** "20:30" UTC -> the same time on the viewer's clock, e.g. "2:00 AM". */
export function localScheduleTime(hhmmUtc) {
  const [h, m] = String(hhmmUtc || "20:30").split(":").map(Number);
  const d = new Date();
  d.setUTCHours(h || 0, m || 0, 0, 0);
  return d.toLocaleTimeString(undefined, { hour: "numeric", minute: "2-digit" });
}

/** Files of one backup run (PDF + database) side by side, newest first. */
export function groupBackups(files = [], history = []) {
  const runs = new Map();
  for (const f of files) {
    const stem = f.name.replace(/\.(pdf|sql\.gz)$/, "");
    const run = runs.get(stem) || { stem, created_at: f.created_at, pdf: null, database: null };
    run[f.kind] = f;
    if (f.created_at < run.created_at) run.created_at = f.created_at;
    runs.set(stem, run);
  }
  const byStem = Object.fromEntries(history.map((h) => [h.stem, h]));
  return [...runs.values()].sort((a, b) => (a.stem < b.stem ? 1 : -1)).map((r) => ({ ...r, result: byStem[r.stem] || null }));
}

function DriveBadge({ result, pending }) {
  if (pending) return <Badge tone="info" icon={Loader2}>In progress</Badge>;
  if (!result) return <Badge tone="neutral">Waiting</Badge>;
  if (!result.ok) return <StatusBadge status="failed" />;
  if (result.drive === "uploaded") return <Badge tone="good" icon={CloudUpload}>On Google Drive</Badge>;
  if (result.drive === "failed") return <Badge tone="warn" icon={CloudOff}>Drive upload failed</Badge>;
  return <Badge tone="neutral" icon={Server}>Server only</Badge>;
}

export default function BackupsCard({ canRun = true }) {
  const q = useApi("backups", "/api/backups", {
    refetchInterval: (query) => (query.state.data?.pending?.length ? 4000 : 60000),
  });
  const run = useAction(() => api.post("/api/backups/run"), {
    success: "Backup started — the PDF is ready, the database copy and upload follow in a few seconds",
    invalidate: ["backups"],
  });
  const d = q.data;
  const runs = d ? groupBackups(d.files, d.history) : [];
  const pending = new Set(d?.pending || []);
  return (
    <Card className="lg:col-span-2">
      <CardHeader
        title="Backups"
        icon={HardDriveDownload}
        subtitle={d ? `Every day at ${localScheduleTime(d.schedule_utc)} (your time): a structured PDF report and a restorable database file.` : "Daily backups"}
        action={canRun && <Button size="sm" icon={RefreshCw} loading={run.isPending} disabled={!!d?.pending?.length} onClick={() => run.mutate()}>Back up now</Button>}
      />
      {q.isLoading ? <LoadingBlock rows={3} /> : q.isError ? (
        <div className="p-4 sm:p-5"><Callout tone="crit">{q.error.message}</Callout></div>
      ) : (
        <div className="space-y-4 px-4 pb-5 pt-4 sm:px-5">
          <div className="flex flex-wrap gap-2">
            <Badge tone={d.agent.online ? "good" : "crit"} icon={Server}>Backup service {d.agent.online ? "running" : "not running"}</Badge>
            <Badge tone={d.agent.drive_configured ? "good" : "warn"} icon={d.agent.drive_configured ? CloudUpload : CloudOff}>
              Google Drive {d.agent.drive_configured ? `connected · ${d.agent.drive_folder}` : "not connected"}
            </Badge>
            {d.last && <Badge tone="neutral">Last backup {timeAgo(d.last.finished)}</Badge>}
            <Badge tone="neutral">Kept {d.keep_days} days on the server</Badge>
          </div>
          {!d.agent.online && <Callout tone="warn" title="The backup service is not running">PDF reports are still written, but the database copy and the Google Drive upload wait until the <span className="font-mono text-xs">vorzex-backup</span> container is running again.</Callout>}
          {runs.length === 0 ? (
            <EmptyState icon={HardDriveDownload} title="No backups yet" description="The first one runs tonight, or press “Back up now”." />
          ) : (
            <ul className="divide-y divide-line overflow-hidden rounded-lg border border-line">
              {runs.slice(0, 8).map((r) => (
                <li key={r.stem} className="flex flex-col gap-2 px-3 py-2.5 sm:flex-row sm:items-center sm:gap-4">
                  <div className="min-w-0 flex-1">
                    <p className="truncate text-sm font-medium text-fg">{fmtTime(r.created_at)}</p>
                    <p className="truncate font-mono text-2xs text-faint">{r.stem}</p>
                  </div>
                  <DriveBadge result={r.result} pending={pending.has(r.stem)} />
                  <div className="flex flex-wrap gap-2">
                    {r.pdf && <a href={`/api/backups/files/${r.pdf.name}`} className="inline-flex"><Button size="sm" icon={FileText}>PDF · {fmtBytes(r.pdf.bytes)}</Button></a>}
                    {r.database && <a href={`/api/backups/files/${r.database.name}`} className="inline-flex"><Button size="sm" icon={Database}>Database · {fmtBytes(r.database.bytes)}</Button></a>}
                  </div>
                </li>
              ))}
            </ul>
          )}
          {runs[0]?.result?.error && <Callout tone="crit" title="Last backup problem">{runs[0].result.error}</Callout>}
        </div>
      )}
    </Card>
  );
}
