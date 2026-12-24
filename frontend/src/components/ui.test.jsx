import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import DataTable from "./DataTable";
import { DemoBadge, StatusBadge } from "./ui";

describe("ui", () => {
  it("status badges always carry a text label (never colour alone)", () => {
    render(<StatusBadge status="critical" />);
    expect(screen.getByText("Critical")).toBeInTheDocument();
  });
  it("demo badge is explicit", () => {
    render(<DemoBadge />);
    expect(screen.getByText("DEMO DATA")).toBeInTheDocument();
  });
  it("data table renders rows", () => {
    render(<DataTable rows={[{ id: 1, name: "web-01" }]} columns={[{ key: "name", header: "Name" }]} />);
    expect(screen.getAllByText("web-01").length).toBeGreaterThan(0);
  });
});
