import { render, screen, waitFor } from "@testing-library/react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { MemoryRouter } from "react-router-dom";
import { afterEach, describe, expect, it, vi } from "vitest";
import { AuthProvider, useAuth } from "../lib/auth";
import SearchPalette from "../components/SearchPalette";
import { NAV } from "../components/Layout";
import { adminWith, mockApi, OWNER, VIEWER } from "./utils";

afterEach(() => { vi.unstubAllGlobals(); document.body.style.cssText = ""; });

function Probe() {
  const { user, can, isOwner } = useAuth();
  if (!user) return null;
  return <p>{["servers", "data", "users", "audit"].filter(can).join(",") || "none"}|{String(isOwner)}</p>;
}

const wrap = (ui) => (
  <QueryClientProvider client={new QueryClient()}><MemoryRouter><AuthProvider>{ui}</AuthProvider></MemoryRouter></QueryClientProvider>
);

describe("permissions in the browser", () => {
  it.each([
    [OWNER, "servers,data,users,audit|true"],
    [adminWith("servers", "data"), "servers,data|false"],
    [VIEWER, "none|false"],
  ])("can() for %o", async (user, expected) => {
    mockApi({}, user);
    render(wrap(<Probe />));
    expect(await screen.findByText(expected)).toBeInTheDocument();
  });

  it("search hides owner-only and ungranted pages", async () => {
    mockApi({ "GET /api/search": { items: [] } }, adminWith("servers"));
    render(wrap(<><Probe /><SearchPalette nav={NAV} /></>));
    await screen.findByText("servers|false");
    window.dispatchEvent(new Event("vorzex:open-search"));
    const box = await screen.findByRole("combobox");
    const { fireEvent } = await import("@testing-library/react");
    fireEvent.change(box, { target: { value: "admin" } });
    await waitFor(() => expect(screen.queryByText("Administrators")).toBeNull());
    fireEvent.change(box, { target: { value: "audit" } });
    await waitFor(() => expect(screen.queryByText("Audit Logs")).toBeNull());
    fireEvent.change(box, { target: { value: "backup" } });
    expect(await screen.findByText("Data Management")).toBeInTheDocument();
  });
});
