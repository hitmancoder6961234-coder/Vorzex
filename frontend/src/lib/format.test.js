import { describe, expect, it } from "vitest";
import { fmtBytes, fmtMs, fmtPct, metricLabel } from "./format";

describe("format helpers", () => {
  it("formats bytes", () => { expect(fmtBytes(1536)).toBe("1.5 KB"); expect(fmtBytes(null)).toBe("—"); });
  it("formats percentages and ms", () => { expect(fmtPct(12.345)).toBe("12.3%"); expect(fmtMs(1500)).toBe("1.50 s"); expect(fmtMs(12)).toBe("12 ms"); });
  it("labels metrics", () => { expect(metricLabel("cpu_pct")).toBe("CPU utilisation"); expect(metricLabel("foo_bar")).toBe("Foo Bar"); });
});
