import { describe, it, expect } from "@jest/globals";

import type { Region } from "../../plan/index.js";
import { makeWorkbook } from "../../workbook/helpers.js";
import { detectRegionDrift, rollUpDrift } from "../drift.js";

function contactsRegion(overrides: Partial<Region> = {}): Region {
  return {
    id: "r1",
    sheet: "Sheet1",
    bounds: { startRow: 1, startCol: 1, endRow: 4, endCol: 3 },
    targetEntityDefinitionId: "contacts",
    headerAxes: ["row"],
    segmentsByAxis: {
      row: [{ kind: "field", positionCount: 3 }],
    },
    headerStrategyByAxis: {
      row: {
        kind: "row",
        locator: { kind: "row", sheet: "Sheet1", row: 1 },
        confidence: 0.9,
      },
    },
    identityStrategy: {
      kind: "column",
      sourceLocator: { kind: "column", sheet: "Sheet1", col: 1 },
      confidence: 0.9,
    },
    columnBindings: [
      {
        sourceLocator: { kind: "byHeaderName", axis: "row", name: "email" },
        columnDefinitionId: "col-email",
        confidence: 0.9,
      },
      {
        sourceLocator: { kind: "byHeaderName", axis: "row", name: "name" },
        columnDefinitionId: "col-name",
        confidence: 0.9,
      },
      {
        sourceLocator: { kind: "byHeaderName", axis: "row", name: "age" },
        columnDefinitionId: "col-age",
        confidence: 0.8,
      },
    ],
    skipRules: [],
    drift: {
      headerShiftRows: 0,
      addedColumns: "halt",
      removedColumns: { max: 0, action: "halt" },
    },
    confidence: { region: 0.9, aggregate: 0.9 },
    warnings: [],
    ...overrides,
  };
}

const baselineWorkbook = () =>
  makeWorkbook({
    sheets: [
      {
        name: "Sheet1",
        dimensions: { rows: 4, cols: 3 },
        cells: [
          { row: 1, col: 1, value: "email" },
          { row: 1, col: 2, value: "name" },
          { row: 1, col: 3, value: "age" },
          { row: 2, col: 1, value: "a@x.com" },
          { row: 2, col: 2, value: "alice" },
          { row: 2, col: 3, value: 30 },
          { row: 3, col: 1, value: "b@x.com" },
          { row: 3, col: 2, value: "bob" },
          { row: 3, col: 3, value: 25 },
          { row: 4, col: 1, value: "c@x.com" },
          { row: 4, col: 2, value: "carol" },
          { row: 4, col: 3, value: 40 },
        ],
      },
    ],
  });

describe("detectRegionDrift — added-columns", () => {
  it("flags added-columns as warn with addedColumns: 'halt'", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 4 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 1, col: 4, value: "unexpected" },
            { row: 2, col: 1, value: "a@x.com" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: 30 },
            { row: 2, col: 4, value: "x" },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 4 },
      segmentsByAxis: {
        row: [{ kind: "field", positionCount: 4 }],
      },
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.kinds).toContain("added-columns");
    expect(drift.withinTolerance).toBe(false);
    expect(await rollUpDrift([drift]).severity).toBe("warn");
    expect(await rollUpDrift([drift]).identityChanging).toBe(false);
  });

  it("does not flag pivot-segment header positions as added columns", async () => {
    // Pure-pivot region — header row contains only pivot label values
    // (Jan/Feb/Mar). Those positions belong to a `kind: "pivot"` segment
    // and have no place in `columnBindings`. Treating them as added
    // columns made any pivot region trip `LAYOUT_PLAN_DRIFT_HALT` on
    // commit unless the region carried `addedColumns: "auto-apply"`.
    // Drift now looks only at field-segment positions for the
    // addedColumns gate.
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 3 },
          cells: [
            { row: 1, col: 1, value: "Jan" },
            { row: 1, col: 2, value: "Feb" },
            { row: 1, col: 3, value: "Mar" },
            { row: 2, col: 1, value: 10 },
            { row: 2, col: 2, value: 20 },
            { row: 2, col: 3, value: 30 },
          ],
        },
      ],
    });
    const region: Region = {
      id: "r1",
      sheet: "Sheet1",
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 3 },
      targetEntityDefinitionId: "monthly",
      headerAxes: ["row"],
      segmentsByAxis: {
        row: [
          {
            kind: "pivot",
            id: "month",
            axisName: "month",
            axisNameSource: "user",
            positionCount: 3,
          },
        ],
      },
      cellValueField: { name: "revenue", nameSource: "user" },
      headerStrategyByAxis: {
        row: {
          kind: "row",
          locator: { kind: "row", sheet: "Sheet1", row: 1 },
          confidence: 0.95,
        },
      },
      identityStrategy: { kind: "rowPosition", confidence: 0.6 },
      columnBindings: [],
      skipRules: [],
      drift: {
        headerShiftRows: 0,
        addedColumns: "halt",
        removedColumns: { max: 0, action: "halt" },
      },
      confidence: { region: 0.9, aggregate: 0.9 },
      warnings: [],
    };
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.kinds).not.toContain("added-columns");
    expect(drift.withinTolerance).toBe(true);
  });

  it("silently drops added columns when addedColumns: 'auto-apply'", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 4 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 1, col: 4, value: "extra" },
            { row: 2, col: 1, value: "a@x.com" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: 30 },
            { row: 2, col: 4, value: "x" },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 4 },
      segmentsByAxis: {
        row: [{ kind: "field", positionCount: 4 }],
      },
      drift: {
        headerShiftRows: 0,
        addedColumns: "auto-apply",
        removedColumns: { max: 0, action: "halt" },
      },
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.withinTolerance).toBe(true);
    expect(await rollUpDrift([drift]).severity).toBe("info");
  });
});

describe("detectRegionDrift — field-segment overrides", () => {
  it("does not flag added-columns for a position bound by byPositionIndex (header-override case)", async () => {
    // The user supplied `headers[0] = "year"` against a blank header cell
    // that subsequently gained a value. The binding is byPositionIndex
    // (the override doesn't appear in the sheet) — drift should treat
    // that position as already bound, not as an added column.
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 3 },
          cells: [
            { row: 1, col: 1, value: "year" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 2, col: 1, value: 2024 },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: 30 },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 3 },
      segmentsByAxis: {
        row: [{ kind: "field", positionCount: 3, headers: ["year", "", ""] }],
      },
      columnBindings: [
        {
          sourceLocator: { kind: "byPositionIndex", axis: "row", index: 1 },
          columnDefinitionId: "col-year",
          confidence: 0.9,
          normalizedKey: "year",
        },
        {
          sourceLocator: { kind: "byHeaderName", axis: "row", name: "name" },
          columnDefinitionId: "col-name",
          confidence: 0.9,
        },
        {
          sourceLocator: { kind: "byHeaderName", axis: "row", name: "age" },
          columnDefinitionId: "col-age",
          confidence: 0.8,
        },
      ],
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.kinds).not.toContain("added-columns");
  });

  it("does not flag added-columns for a position the segment marks skipped[i] === true", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 3 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 1, col: 2, value: "ignore-me" },
            { row: 1, col: 3, value: "age" },
            { row: 2, col: 1, value: "a@x.com" },
            { row: 2, col: 2, value: "x" },
            { row: 2, col: 3, value: 30 },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 3 },
      segmentsByAxis: {
        row: [
          {
            kind: "field",
            positionCount: 3,
            skipped: [false, true, false],
          },
        ],
      },
      columnBindings: [
        {
          sourceLocator: { kind: "byHeaderName", axis: "row", name: "email" },
          columnDefinitionId: "col-email",
          confidence: 0.9,
        },
        {
          sourceLocator: { kind: "byHeaderName", axis: "row", name: "age" },
          columnDefinitionId: "col-age",
          confidence: 0.9,
        },
      ],
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.kinds).not.toContain("added-columns");
  });
});

describe("detectRegionDrift — removed-columns", () => {
  it("is a blocker when removed-columns exceed removedColumns.max", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 2 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 2, col: 1, value: "a@x.com" },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 2 },
      segmentsByAxis: {
        row: [{ kind: "field", positionCount: 2 }],
      },
      drift: {
        headerShiftRows: 0,
        addedColumns: "halt",
        removedColumns: { max: 0, action: "halt" },
      },
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.kinds).toContain("removed-columns");
    expect(await rollUpDrift([drift]).severity).toBe("blocker");
  });

  it("is within tolerance when removed-columns count ≤ removedColumns.max", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 2 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 2, col: 1, value: "a@x.com" },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 2 },
      segmentsByAxis: {
        row: [{ kind: "field", positionCount: 2 }],
      },
      columnBindings: [
        {
          sourceLocator: { kind: "byHeaderName", axis: "row", name: "email" },
          columnDefinitionId: "col-email",
          confidence: 0.9,
        },
        {
          sourceLocator: { kind: "byHeaderName", axis: "row", name: "name" },
          columnDefinitionId: "col-name",
          confidence: 0.9,
        },
      ],
      drift: {
        headerShiftRows: 0,
        addedColumns: "halt",
        removedColumns: { max: 1, action: "halt" },
      },
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.withinTolerance).toBe(true);
  });
});

describe("detectRegionDrift — identity column", () => {
  it("emits identity-column-has-blanks when the identity column has null values in data rows", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 4, cols: 3 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: 30 },
            { row: 3, col: 1, value: "b@x.com" },
            { row: 3, col: 2, value: "bob" },
            { row: 3, col: 3, value: 25 },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 3, endCol: 3 },
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.kinds).toContain("identity-column-has-blanks");
  });

  it("emits duplicate-identity-values and marks identityChanging true / severity blocker", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 4, cols: 3 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 2, col: 1, value: "a@x.com" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: 30 },
            { row: 3, col: 1, value: "a@x.com" },
            { row: 3, col: 2, value: "bob" },
            { row: 3, col: 3, value: 25 },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 3, endCol: 3 },
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(drift.kinds).toContain("duplicate-identity-values");
    const roll = await rollUpDrift([drift]);
    expect(roll.severity).toBe("blocker");
    expect(roll.identityChanging).toBe(true);
  });
});

// #1458: a header-only region interprets to a rowPosition key (no values to
// test). When its sheet later gains rows, the key-change checks must not halt
// the first sync: they run only for a column key.
describe("detectRegionDrift — header-only rowPosition region gaining rows", () => {
  it("reports no identity drift, even over blank and repeated key cells", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 4, cols: 3 },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 2, col: 2, value: "alice" },
            { row: 3, col: 1, value: "b@x.com" },
            { row: 3, col: 2, value: "bob" },
            { row: 4, col: 1, value: "b@x.com" },
            { row: 4, col: 2, value: "bea" },
          ],
        },
      ],
    });
    const region = contactsRegion({
      bounds: { startRow: 1, startCol: 1, endRow: 1, endCol: 3 },
      identityStrategy: { kind: "rowPosition", confidence: 0.3 },
      recordAxisTerminator: { kind: "untilBlank", consecutiveBlanks: 2 },
    });
    const drift = await detectRegionDrift(region, wb.sheets[0]);
    expect(rollUpDrift([drift]).identityChanging).toBe(false);
    expect(drift.kinds).not.toContain("identity-column-has-blanks");
    expect(drift.kinds).not.toContain("duplicate-identity-values");
  });
});

describe("detectRegionDrift — identity row (records-are-columns)", () => {
  // Records-are-columns shape: header column is col 1 (id, name, age),
  // each remaining column is a record. Identity is a row-locator at row 1
  // (the "id" row).
  function monthlyRegion(overrides: Partial<Region> = {}): Region {
    return {
      id: "r1",
      sheet: "Sheet1",
      bounds: { startRow: 1, startCol: 1, endRow: 3, endCol: 4 },
      targetEntityDefinitionId: "contacts",
      headerAxes: ["column"],
      segmentsByAxis: {
        column: [{ kind: "field", positionCount: 3 }],
      },
      headerStrategyByAxis: {
        column: {
          kind: "rowLabels",
          locator: { kind: "column", sheet: "Sheet1", col: 1 },
          confidence: 0.9,
        },
      },
      identityStrategy: {
        kind: "column",
        sourceLocator: { kind: "row", sheet: "Sheet1", row: 1 },
        confidence: 0.9,
      },
      columnBindings: [
        {
          sourceLocator: { kind: "byHeaderName", axis: "column", name: "id" },
          columnDefinitionId: "col-id",
          confidence: 0.9,
        },
        {
          sourceLocator: { kind: "byHeaderName", axis: "column", name: "name" },
          columnDefinitionId: "col-name",
          confidence: 0.9,
        },
        {
          sourceLocator: { kind: "byHeaderName", axis: "column", name: "age" },
          columnDefinitionId: "col-age",
          confidence: 0.8,
        },
      ],
      skipRules: [],
      drift: {
        headerShiftRows: 0,
        addedColumns: "halt",
        removedColumns: { max: 0, action: "halt" },
      },
      confidence: { region: 0.9, aggregate: 0.9 },
      warnings: [],
      ...overrides,
    };
  }

  it("emits identity-column-has-blanks when the identity row has null values in data columns", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 3, cols: 4 },
          cells: [
            { row: 1, col: 1, value: "id" },
            { row: 1, col: 2, value: "a-1" },
            // col 3 row 1 missing — blank id
            { row: 1, col: 4, value: "a-3" },
            { row: 2, col: 1, value: "name" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: "bob" },
            { row: 2, col: 4, value: "carol" },
            { row: 3, col: 1, value: "age" },
            { row: 3, col: 2, value: 30 },
            { row: 3, col: 3, value: 25 },
            { row: 3, col: 4, value: 40 },
          ],
        },
      ],
    });
    const drift = await detectRegionDrift(monthlyRegion(), wb.sheets[0]);
    expect(drift.kinds).toContain("identity-column-has-blanks");
  });

  it("emits duplicate-identity-values and marks identityChanging true / severity blocker", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 3, cols: 4 },
          cells: [
            { row: 1, col: 1, value: "id" },
            { row: 1, col: 2, value: "a-1" },
            { row: 1, col: 3, value: "a-1" },
            { row: 1, col: 4, value: "a-3" },
            { row: 2, col: 1, value: "name" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: "bob" },
            { row: 2, col: 4, value: "carol" },
            { row: 3, col: 1, value: "age" },
            { row: 3, col: 2, value: 30 },
            { row: 3, col: 3, value: 25 },
            { row: 3, col: 4, value: 40 },
          ],
        },
      ],
    });
    const drift = await detectRegionDrift(monthlyRegion(), wb.sheets[0]);
    expect(drift.kinds).toContain("duplicate-identity-values");
    const roll = await rollUpDrift([drift]);
    expect(roll.severity).toBe("blocker");
    expect(roll.identityChanging).toBe(true);
  });
});

describe("detectRegionDrift — records-axis anchor rename", () => {
  it("emits records-axis-value-renamed when a pivot segment's anchor-cell axisName has changed in the workbook", async () => {
    const priorRegion: Region = {
      ...contactsRegion(),
      headerAxes: ["column"],
      segmentsByAxis: {
        column: [
          {
            kind: "pivot",
            id: "month",
            axisName: "Month",
            axisNameSource: "anchor-cell",
            positionCount: 2,
          },
        ],
      },
      cellValueField: { name: "Revenue", nameSource: "user" },
      axisAnchorCell: { row: 1, col: 1 },
      headerStrategyByAxis: {
        column: {
          kind: "rowLabels",
          locator: { kind: "column", sheet: "Sheet1", col: 1 },
          confidence: 0.9,
        },
      },
      bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 4 },
      columnBindings: [],
      drift: {
        headerShiftRows: 0,
        addedColumns: "auto-apply",
        removedColumns: { max: 10, action: "auto-apply" },
      },
    };
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 2, cols: 4 },
          cells: [
            // Anchor cell renamed — was "Month", now "Period"
            { row: 1, col: 1, value: "Period" },
            { row: 1, col: 2, value: "Jan" },
            { row: 1, col: 3, value: "Feb" },
            { row: 1, col: 4, value: "Mar" },
            { row: 2, col: 1, value: "Revenue" },
            { row: 2, col: 2, value: 100 },
            { row: 2, col: 3, value: 120 },
            { row: 2, col: 4, value: 130 },
          ],
        },
      ],
    });
    const drift = await detectRegionDrift(priorRegion, wb.sheets[0]);
    expect(drift.kinds).toContain("records-axis-value-renamed");
    const roll = await rollUpDrift([drift]);
    expect(roll.identityChanging).toBe(true);
  });
});

describe("detectRegionDrift — header normalization", () => {
  // Regression: xlsx files exported with a UTF-8 BOM carry U+FEFF into
  // the first cell. interpret-side header detection trims it (so
  // `binding.sourceLocator.name` lands as "email"); without a matching
  // trim in resolve-headers, drift saw the live header as "\uFEFFemail"
  // and flagged the same column as both removed and added — surfacing
  // as LAYOUT_PLAN_DRIFT_BLOCKER on real ~100MB uploads.
  it("does not flag drift when the header cell carries a UTF-8 BOM (U+FEFF)", async () => {
    const wb = makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows: 4, cols: 3 },
          cells: [
            { row: 1, col: 1, value: "\uFEFFemail" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 2, col: 1, value: "a@x.com" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: 30 },
            { row: 3, col: 1, value: "b@x.com" },
            { row: 3, col: 2, value: "bob" },
            { row: 3, col: 3, value: 25 },
            { row: 4, col: 1, value: "c@x.com" },
            { row: 4, col: 2, value: "carol" },
            { row: 4, col: 3, value: 40 },
          ],
        },
      ],
    });
    const drift = await detectRegionDrift(contactsRegion(), wb.sheets[0]);
    expect(drift.kinds).toEqual([]);
    const detail = drift.details as {
      addedColumns: string[];
      removedColumns: string[];
    };
    expect(detail.addedColumns).toEqual([]);
    expect(detail.removedColumns).toEqual([]);
  });
});

// #1009: a stored region past its sheet's last row or column replays the
// overhang as blank. Drift names it, at info, so nothing halts on it.
describe("detectRegionDrift — bounds-overflow", () => {
  function shrunk(rows: number, cols: number) {
    return makeWorkbook({
      sheets: [
        {
          name: "Sheet1",
          dimensions: { rows, cols },
          cells: [
            { row: 1, col: 1, value: "email" },
            { row: 1, col: 2, value: "name" },
            { row: 1, col: 3, value: "age" },
            { row: 2, col: 1, value: "a@x.com" },
            { row: 2, col: 2, value: "alice" },
            { row: 2, col: 3, value: 30 },
          ].filter((c) => c.row <= rows && c.col <= cols),
        },
      ],
    });
  }

  it("emits bounds-overflow when the region runs past the sheet's last row", async () => {
    const drift = await detectRegionDrift(
      contactsRegion(),
      shrunk(2, 3).sheets[0]
    );
    expect(drift.kinds).toContain("bounds-overflow");
    expect(drift.details).toMatchObject({
      boundsOverflow: {
        sheetLastRow: 2,
        sheetLastCol: 3,
        rowsPast: 2,
        colsPast: 0,
      },
    });
  });

  it("emits bounds-overflow when the region runs past the sheet's last column", async () => {
    const drift = await detectRegionDrift(
      contactsRegion({
        bounds: { startRow: 1, startCol: 1, endRow: 2, endCol: 5 },
        segmentsByAxis: { row: [{ kind: "field", positionCount: 5 }] },
      }),
      shrunk(2, 3).sheets[0]
    );
    expect(drift.details).toMatchObject({
      boundsOverflow: {
        sheetLastRow: 2,
        sheetLastCol: 3,
        rowsPast: 0,
        colsPast: 2,
      },
    });
  });

  it("counts both axes when the region runs past both", async () => {
    const drift = await detectRegionDrift(
      contactsRegion({
        bounds: { startRow: 1, startCol: 1, endRow: 4, endCol: 5 },
        segmentsByAxis: { row: [{ kind: "field", positionCount: 5 }] },
      }),
      shrunk(2, 3).sheets[0]
    );
    expect(drift.details).toMatchObject({
      boundsOverflow: { rowsPast: 2, colsPast: 2 },
    });
  });

  it("emits no bounds-overflow for a region inside its sheet", async () => {
    const drift = await detectRegionDrift(
      contactsRegion(),
      baselineWorkbook().sheets[0]
    );
    expect(drift.kinds).not.toContain("bounds-overflow");
    expect(
      (drift.details as { boundsOverflow?: unknown }).boundsOverflow
    ).toBeUndefined();
  });

  it("reports only bounds-overflow for a region wholly past the sheet", async () => {
    const drift = await detectRegionDrift(
      contactsRegion({
        bounds: { startRow: 5, startCol: 1, endRow: 8, endCol: 3 },
        headerStrategyByAxis: {
          row: {
            kind: "row",
            locator: { kind: "row", sheet: "Sheet1", row: 5 },
            confidence: 0.9,
          },
        },
      }),
      shrunk(2, 3).sheets[0]
    );
    expect(drift.kinds).toEqual(["bounds-overflow"]);
    expect(rollUpDrift([drift]).severity).toBe("info");
  });

  // A deleted identity column can't yield source ids: every record would
  // share an empty one and collapse together. That's real identity drift, so
  // it still halts the sync for the user to reconfirm the layout.
  it("still flags identity drift when the identity column itself is gone", async () => {
    const drift = await detectRegionDrift(
      contactsRegion({
        bounds: { startRow: 1, startCol: 1, endRow: 4, endCol: 3 },
        identityStrategy: {
          kind: "column",
          sourceLocator: { kind: "column", sheet: "Sheet1", col: 3 },
          confidence: 0.9,
        },
      }),
      shrunk(4, 2).sheets[0]
    );
    expect(drift.kinds).toContain("bounds-overflow");
    expect(rollUpDrift([drift]).identityChanging).toBe(true);
  });

  it("is info, not identity-changing, and leaves tolerance alone", async () => {
    const drift = await detectRegionDrift(
      contactsRegion(),
      shrunk(2, 3).sheets[0]
    );
    const report = rollUpDrift([drift]);
    expect(drift.kinds).toEqual(["bounds-overflow"]);
    expect(drift.withinTolerance).toBe(true);
    expect(report.severity).toBe("info");
    expect(report.identityChanging).toBe(false);
  });
});

describe("rollUpDrift", () => {
  it("returns severity 'none' when no drift kinds are reported", async () => {
    const wb = baselineWorkbook();
    const drift = await detectRegionDrift(contactsRegion(), wb.sheets[0]);
    expect(drift.kinds).toEqual([]);
    expect(await rollUpDrift([drift]).severity).toBe("none");
  });

  it("escalates to the highest severity across regions", async () => {
    const roll = await rollUpDrift([
      { regionId: "a", kinds: ["added-columns"], withinTolerance: false },
      {
        regionId: "b",
        kinds: ["duplicate-identity-values"],
        withinTolerance: false,
      },
    ]);
    expect(roll.severity).toBe("blocker");
  });
});
