import { describe, expect, it } from "vitest";
import { formatBytes, formatDate, kindLabel } from "./format";

describe("format helpers", () => {
  it("formats bytes", () => {
    expect(formatBytes(0)).toBe("0 B");
    expect(formatBytes(1024)).toBe("1.0 KB");
    expect(formatBytes(1536)).toBe("1.5 KB");
    expect(formatBytes(5 * 1024 * 1024)).toBe("5.0 MB");
    expect(formatBytes(1024 ** 4)).toBe("1.0 TB");
    expect(formatBytes(1024 ** 5)).toBe("1024.0 TB");
    expect(formatBytes(null)).toBe("-");
    expect(formatBytes(Number.NaN)).toBe("-");
    expect(formatBytes(Number.POSITIVE_INFINITY)).toBe("-");
  });
  it("formats dates", () => {
    expect(formatDate("2026-12-23T10:05:00")).toBe("2026-12-23 10:05");
    expect(formatDate(null)).toBe("");
  });
  it("maps kind labels", () => {
    expect(kindLabel("detail")).toBe("单作品");
    expect(kindLabel("account")).toBe("博主主页");
    expect(kindLabel("mix")).toBe("合集");
    expect(kindLabel("unknown")).toBe("unknown");
  });
});
