import { fireEvent, screen } from "@testing-library/react";
import { useLocation, useNavigate } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import TimeRange, { alertEvents, useTimeRange, useZoom } from "../components/TimeRange";
import { CALENDAR, canShiftForward, fromSearch, label, shift } from "../lib/timerange";
import { renderApp } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); });

const NOW = new Date(2026, 11, 25, 12, 0).getTime(); // 25 Dec 2026, 12:00 local
const iso = (...a) => new Date(...a).toISOString();

describe("time range helpers", () => {
  it("labels relative and absolute ranges", () => {
    const now = new Date(NOW);
    expect(label({ range: "24h" }, now)).toBe("Last 24 hours");
    expect(label({ start: iso(2026, 11, 24, 14, 0), end: iso(2026, 11, 25, 9, 30) }, now)).toBe("24 Dec 14:00 – 25 Dec 09:30");
    expect(label({ start: iso(2026, 11, 25, 9, 0), end: iso(2026, 11, 25, 11, 0) }, now)).toBe("25 Dec, 09:00 – 11:00");
    expect(label({ start: iso(2026, 11, 1), end: iso(2026, 11, 8) }, now)).toBe("1 Dec – 7 Dec");
    expect(label({ start: iso(2026, 11, 24), end: iso(2026, 11, 25) }, now)).toBe("24 Dec");
  });

  it("moves back by the window length and never forward past now", () => {
    const back = shift({ range: "24h" }, -1, NOW);
    expect(new Date(back.end).getTime()).toBe(NOW - 86400000);
    expect(new Date(back.start).getTime()).toBe(NOW - 2 * 86400000);
    expect(canShiftForward(back, NOW)).toBe(true);
    expect(shift(back, 1, NOW)).toEqual({ range: "24h" }); // reaching now goes back to live
    expect(canShiftForward({ range: "24h" }, NOW)).toBe(false);
  });

  it("resolves calendar shortcuts", () => {
    const [s, e] = CALENDAR.find((c) => c.value === "yesterday").get(new Date(NOW));
    expect(s).toEqual(new Date(2026, 11, 24));
    expect(e).toEqual(new Date(2026, 11, 25));
    const [ws] = CALENDAR.find((c) => c.value === "this-week").get(new Date(NOW));
    expect(ws.getDay()).toBe(1); // weeks start on Monday
  });

  it("reads only valid ranges from the address", () => {
    expect(fromSearch(new URLSearchParams("range=7d"))).toEqual({ range: "7d" });
    expect(fromSearch(new URLSearchParams("range=2y"))).toBeNull();
    expect(fromSearch(new URLSearchParams("from=2026-12-25T00:00:00Z&to=2026-12-24T00:00:00Z"))).toBeNull();
    expect(fromSearch(new URLSearchParams("from=2026-12-24T00:00:00Z&to=2026-12-25T00:00:00Z")).start).toBe("2026-12-24T00:00:00.000Z");
  });
});

function Harness() {
  const [range, setRange] = useTimeRange("24h");
  const loc = useLocation();
  return <><TimeRange value={range} onChange={setRange} /><p data-testid="url">{loc.search}</p></>;
}

describe("time range picker", () => {
  it("keeps the chosen range in the page address", async () => {
    renderApp(<Harness />, { path: "/servers/1?tab=metrics" });
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    fireEvent.click(await screen.findByRole("button", { name: "Last 7 days" }));
    expect(screen.getByTestId("url").textContent).toBe("?tab=metrics&range=7d");
    fireEvent.click(screen.getByRole("button", { name: "Previous period" }));
    const url = new URLSearchParams(screen.getByTestId("url").textContent);
    expect(url.get("tab")).toBe("metrics");
    expect(url.get("from")).toBeTruthy();
    expect(url.get("to")).toBeTruthy();
  });

  it("applies a custom day range from the calendar", async () => {
    renderApp(<Harness />, { path: "/" });
    fireEvent.click(screen.getByRole("button", { expanded: false }));
    const days = await screen.findAllByRole("button", { pressed: false });
    const enabled = days.filter((d) => d.getAttribute("aria-label")?.match(/\d{4}$/) && !d.disabled);
    fireEvent.click(enabled[0]);
    fireEvent.click(enabled[1]);
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    const url = new URLSearchParams(screen.getByTestId("url").textContent);
    const s = new Date(url.get("from")), e = new Date(url.get("to"));
    expect(s.getHours()).toBe(0);
    expect(e - s).toBeGreaterThan(0);
    expect(e - s).toBeLessThanOrEqual(2 * 86400000);
  });
});

function ZoomHarness() {
  const [range, setRange] = useTimeRange("24h");
  const zoom = useZoom(setRange);
  const nav = useNavigate();
  const loc = useLocation();
  return (
    <>
      <button type="button" onClick={() => zoom(Date.UTC(2026, 11, 24, 10), Date.UTC(2026, 11, 24, 12))}>zoom</button>
      <button type="button" onClick={() => nav(-1)}>back</button>
      <p data-testid="url">{loc.search}</p>
      <p data-testid="label">{range.range || range.start}</p>
    </>
  );
}

describe("drag to zoom", () => {
  it("selects the dragged period and Back returns to the previous one", async () => {
    renderApp(<ZoomHarness />, { path: "/?range=7d" });
    fireEvent.click(screen.getByRole("button", { name: "zoom" }));
    const url = new URLSearchParams(screen.getByTestId("url").textContent);
    expect(url.get("from")).toBe("2026-12-24T10:00:00.000Z");
    expect(url.get("to")).toBe("2026-12-24T12:00:00.000Z");
    fireEvent.click(screen.getByRole("button", { name: "back" }));
    expect(await screen.findByText("7d")).toBeInTheDocument();
  });

  it("turns alerts into chart markers", () => {
    const ev = alertEvents([{ ts: "2026-12-24T10:00:00Z", severity: "critical", title: "CPU critical", server_name: "web-01" }], true);
    expect(ev).toEqual([{ t: Date.UTC(2026, 11, 24, 10), severity: "critical", label: "CPU critical · web-01" }]);
  });
});
