import { describe, it, expect } from "@jest/globals";

import { diffPreviewSamples } from "../utils/pin-preview-diff.util";

const side = (rows: Array<Record<string, unknown>>, truncated = false) => ({
  kind: "rows" as const,
  rows,
  truncated,
});

describe("diffPreviewSamples (#1248)", () => {
  it("marks rows in both, only after, and only now", () => {
    const diff = diffPreviewSamples(
      side([{ r: "West" }, { r: "East" }]),
      side([{ r: "West" }, { r: "North" }])
    );
    expect(diff.rows).toEqual([
      { row: { r: "West" }, presence: "both" },
      { row: { r: "North" }, presence: "after" },
      { row: { r: "East" }, presence: "now" },
    ]);
    expect(diff.partial).toBe(false);
  });

  it("matches by values whatever their key order, and counts duplicates", () => {
    const diff = diffPreviewSamples(
      side([
        { a: 1, b: 2 },
        { a: 1, b: 2 },
      ]),
      side([{ b: 2, a: 1 }])
    );
    expect(diff.rows.map((r) => r.presence)).toEqual(["both", "now"]);
  });

  it("treats a side that reads nothing as no rows", () => {
    expect(
      diffPreviewSamples(null, side([{ r: 1 }])).rows.map((r) => r.presence)
    ).toEqual(["after"]);
    expect(
      diffPreviewSamples(side([{ r: 1 }]), null).rows.map((r) => r.presence)
    ).toEqual(["now"]);
  });

  it("collects every column, and says when a sample was cut short", () => {
    const diff = diffPreviewSamples(
      side([{ a: 1 }], true),
      side([{ a: 1, b: 2 }])
    );
    expect(diff.columns).toEqual(["a", "b"]);
    expect(diff.partial).toBe(true);
  });
});
