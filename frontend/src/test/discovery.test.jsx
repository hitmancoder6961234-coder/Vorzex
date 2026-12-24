import { fireEvent, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import DiscoveryCard, { confidenceTone } from "../components/DiscoveryCard";
import { calls, mockApi, renderApp } from "./utils";

afterEach(() => vi.unstubAllGlobals());

const suggestion = {
  id: 7, source_id: 1, target_id: 2, source_name: "Shop App", target_name: "Shop DB", method: "health_check",
  confidence: 0.9, evidence: "Shop App's health check reports on \"shopdb\".", last_seen: new Date().toISOString(), is_demo: false,
};

describe("dependency discovery", () => {
  it("lists suggestions with how they were found", async () => {
    mockApi({ "GET /api/dependencies/suggestions": [suggestion] });
    renderApp(<DiscoveryCard canEdit />);
    expect(await screen.findByText("Shop App")).toBeInTheDocument();
    expect(screen.getByText("Health check")).toBeInTheDocument();
    expect(screen.getByText("90% confidence")).toBeInTheDocument();
    expect(screen.getByText("1 to review")).toBeInTheDocument();
  });

  it("accepts and dismisses through the API", async () => {
    const api = mockApi({
      "GET /api/dependencies/suggestions": [suggestion],
      "POST /api/dependencies/suggestions/7/accept": { id: 99 },
      "POST /api/dependencies/suggestions/7/dismiss": { ok: true },
    });
    renderApp(<DiscoveryCard canEdit />);
    fireEvent.click(await screen.findByRole("button", { name: "Accept" }));
    await waitFor(() => expect(calls(api, "POST", "/api/dependencies/suggestions/7/accept")).toHaveLength(1));
    fireEvent.click(screen.getByRole("button", { name: /Dismiss Shop App/ }));
    await waitFor(() => expect(calls(api, "POST", "/api/dependencies/suggestions/7/dismiss")).toHaveLength(1));
  });

  it("people without the servers permission only read", async () => {
    mockApi({ "GET /api/dependencies/suggestions": [suggestion] });
    renderApp(<DiscoveryCard canEdit={false} />);
    await screen.findByText("Shop App");
    expect(screen.queryByRole("button", { name: "Accept" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Scan now" })).toBeNull();
  });

  it("colours confidence by strength", () => {
    expect(confidenceTone(0.9)).toBe("good");
    expect(confidenceTone(0.6)).toBe("info");
    expect(confidenceTone(0.35)).toBe("neutral");
  });
});
