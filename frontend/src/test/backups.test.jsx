import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import BackupsCard, { groupBackups, localScheduleTime } from "../components/BackupsCard";
import { calls, mockApi, renderApp } from "./utils";

afterEach(() => vi.unstubAllGlobals());

const stem = "vorzex-2026-12-25_203000";
const overview = (over = {}) => ({
  agent: { online: true, drive_configured: true, drive_folder: "Vorzex Backups", last_heartbeat: new Date().toISOString() },
  files: [
    { name: `${stem}.pdf`, kind: "pdf", bytes: 70_000, created_at: "2026-12-25T20:30:02Z" },
    { name: `${stem}.sql.gz`, kind: "database", bytes: 2_500_000, created_at: "2026-12-25T20:30:09Z" },
  ],
  pending: [],
  history: [{ stem, ok: true, drive: "uploaded", error: "", finished: "2026-12-25T20:30:15Z" }],
  last: { stem, ok: true, drive: "uploaded", finished: "2026-12-25T20:30:15Z" },
  schedule_utc: "20:30",
  keep_days: 14,
  ...over,
});

describe("backup helpers", () => {
  it("pairs the PDF and database file of one run, newest first", () => {
    const runs = groupBackups([
      { name: "vorzex-2026-12-24_203000.pdf", kind: "pdf", created_at: "2026-12-24T20:30:00Z" },
      { name: `${stem}.sql.gz`, kind: "database", created_at: "2026-12-25T20:30:09Z" },
      { name: `${stem}.pdf`, kind: "pdf", created_at: "2026-12-25T20:30:02Z" },
    ], [{ stem, ok: true, drive: "uploaded" }]);
    expect(runs.map((r) => r.stem)).toEqual([stem, "vorzex-2026-12-24_203000"]);
    expect(runs[0].pdf.name).toBe(`${stem}.pdf`);
    expect(runs[0].database.name).toBe(`${stem}.sql.gz`);
    expect(runs[0].result.drive).toBe("uploaded");
    expect(runs[1].database).toBeNull();
  });
  it("shows the schedule on the viewer's own clock", () => {
    expect(localScheduleTime("20:30")).toMatch(/\d/);
  });
});

describe("backups card", () => {
  it("shows Drive status and download links", async () => {
    mockApi({ "GET /api/backups": overview() });
    renderApp(<BackupsCard />);
    expect(await screen.findByText(/Google Drive connected/)).toBeInTheDocument();
    expect(screen.getByText("On Google Drive")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: /PDF/ })).toHaveAttribute("href", `/api/backups/files/${stem}.pdf`);
    expect(screen.getByRole("link", { name: /Database/ })).toHaveAttribute("href", `/api/backups/files/${stem}.sql.gz`);
  });

  it("warns when the backup container is down and Drive is not connected", async () => {
    mockApi({ "GET /api/backups": overview({ agent: { online: false, drive_configured: false } }) });
    renderApp(<BackupsCard />);
    expect(await screen.findByText("The backup service is not running")).toBeInTheDocument();
    expect(screen.getByText(/Google Drive not connected/)).toBeInTheDocument();
  });

  it("starts a backup on request", async () => {
    const api = mockApi({ "GET /api/backups": overview(), "POST /api/backups/run": { stem, queued: true } });
    renderApp(<BackupsCard />);
    fireEvent.click(await screen.findByRole("button", { name: "Back up now" }));
    await waitFor(() => expect(calls(api, "POST", "/api/backups/run")).toHaveLength(1));
  });

  it("shows a failed run with its reason", async () => {
    const failed = { stem, ok: false, drive: "skipped", error: "pg_dump failed", finished: "2026-12-25T20:30:15Z" };
    mockApi({ "GET /api/backups": overview({ history: [failed], last: failed }) });
    renderApp(<BackupsCard />);
    expect(await screen.findByText("Failed")).toBeInTheDocument();
    expect(screen.getByText("pg_dump failed")).toBeInTheDocument();
  });
});
