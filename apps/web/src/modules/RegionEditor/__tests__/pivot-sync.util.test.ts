import { describe, expect, test } from "@jest/globals";

import { withPivotSync } from "../utils/pivot-sync.util";
import type { RegionDraft } from "../utils/region-editor.types";

const FIELD = { kind: "field" as const, positionCount: 3 };
const PIVOT = {
  kind: "pivot" as const,
  id: "p1",
  axisName: "Quarter",
  axisNameSource: "user" as const,
  positionCount: 3,
};

function region(overrides: Partial<RegionDraft> = {}): RegionDraft {
  return {
    id: "r1",
    sheetId: "s1",
    bounds: { startRow: 0, endRow: 2, startCol: 0, endCol: 2 },
    headerAxes: ["row"],
    segmentsByAxis: { row: [PIVOT] },
    cellValueField: { name: "Revenue", nameSource: "user" },
    axisAnchorCell: { row: 1, col: 0 },
    targetEntityDefinitionId: "ent_a",
    ...overrides,
  };
}

describe("withPivotSync", () => {
  test("removing the last pivot clears the anchor cell and the cell-value field (#1466)", () => {
    const next = {
      ...region(),
      ...withPivotSync(region(), { segmentsByAxis: { row: [FIELD] } }),
    };
    expect(next.axisAnchorCell).toBeUndefined();
    expect(next.cellValueField).toBeUndefined();
    expect(next.segmentsByAxis).toEqual({ row: [FIELD] });
  });

  test("a pivot left on either axis keeps both", () => {
    const updates = { segmentsByAxis: { row: [FIELD], column: [PIVOT] } };
    expect(withPivotSync(region(), updates)).toEqual(updates);
  });

  test("clears the anchor when there is no cell-value field to clear", () => {
    const updates = withPivotSync(region({ cellValueField: undefined }), {
      segmentsByAxis: { row: [FIELD] },
    });
    expect(updates).toHaveProperty("axisAnchorCell", undefined);
    expect(updates).not.toHaveProperty("cellValueField");
  });

  test("adds nothing when the region has no pivot settings", () => {
    const updates = { segmentsByAxis: { row: [FIELD] } };
    const plain = region({
      cellValueField: undefined,
      axisAnchorCell: undefined,
    });
    expect(Object.keys(withPivotSync(plain, updates))).toEqual([
      "segmentsByAxis",
    ]);
  });

  test("a first pivot gets the default cell-value field", () => {
    const plain = region({
      segmentsByAxis: { row: [FIELD] },
      cellValueField: undefined,
      axisAnchorCell: undefined,
    });
    expect(
      withPivotSync(plain, { segmentsByAxis: { row: [PIVOT] } }).cellValueField
    ).toEqual({ name: "value", nameSource: "user" });
  });
});
