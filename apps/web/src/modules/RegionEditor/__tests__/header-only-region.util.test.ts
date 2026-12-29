import { isHeaderOnlyRegion } from "../utils/header-only-region.util";
import type { RegionDraft } from "../utils/region-editor.types";

const rowHeaderRegion = (
  overrides: Partial<RegionDraft> = {}
): RegionDraft => ({
  id: "region-a",
  sheetId: "sheet_a",
  targetEntityDefinitionId: "ent_contact",
  bounds: { startRow: 2, endRow: 2, startCol: 0, endCol: 3 },
  headerAxes: ["row"],
  segmentsByAxis: { row: [{ kind: "field", positionCount: 4 }] },
  ...overrides,
});

const columnHeaderRegion = (
  overrides: Partial<RegionDraft> = {}
): RegionDraft => ({
  id: "region-b",
  sheetId: "sheet_a",
  targetEntityDefinitionId: "ent_contact",
  bounds: { startRow: 0, endRow: 3, startCol: 1, endCol: 1 },
  headerAxes: ["column"],
  segmentsByAxis: { column: [{ kind: "field", positionCount: 4 }] },
  ...overrides,
});

describe("isHeaderOnlyRegion", () => {
  it("is true for a row-header region one row high", () => {
    expect(isHeaderOnlyRegion(rowHeaderRegion())).toBe(true);
  });

  it("is false when the region's Extent grows (a records terminator is set)", () => {
    expect(
      isHeaderOnlyRegion(
        rowHeaderRegion({
          recordAxisTerminator: { kind: "untilBlank", consecutiveBlanks: 2 },
        })
      )
    ).toBe(false);
  });

  it("is false for a row-header region two rows high", () => {
    expect(
      isHeaderOnlyRegion(
        rowHeaderRegion({
          bounds: { startRow: 2, endRow: 3, startCol: 0, endCol: 3 },
        })
      )
    ).toBe(false);
  });

  it("is true for a column-header region one column wide", () => {
    expect(isHeaderOnlyRegion(columnHeaderRegion())).toBe(true);
  });

  it("is false for a crosstab", () => {
    expect(
      isHeaderOnlyRegion(
        rowHeaderRegion({
          headerAxes: ["row", "column"],
          bounds: { startRow: 0, endRow: 0, startCol: 0, endCol: 0 },
        })
      )
    ).toBe(false);
  });

  it("is false for a headerless region", () => {
    expect(
      isHeaderOnlyRegion(
        rowHeaderRegion({ headerAxes: undefined, segmentsByAxis: undefined })
      )
    ).toBe(false);
  });

  it("is false for a pivoted region", () => {
    expect(
      isHeaderOnlyRegion(
        rowHeaderRegion({
          segmentsByAxis: {
            row: [
              {
                kind: "pivot",
                id: "p",
                axisName: "Month",
                axisNameSource: "user",
                positionCount: 4,
              },
            ],
          },
        })
      )
    ).toBe(false);
  });
});
