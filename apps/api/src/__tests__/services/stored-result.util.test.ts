import { describe, it, expect } from "@jest/globals";

import { DataTableHandleContentSchema } from "@portalai/core/contracts";

import {
  describeStoredResult,
  isStoredResultSummary,
  stripStoredMessage,
  toStoredBlockContent,
  toStoredToolResult,
} from "../../services/stored-result.util.js";

// #1038: a stored portal message keeps the recipe that re-runs a result,
// never the result's rows. A result with no recipe isn't kept.

const pipeline = {
  sql: "SELECT name FROM contacts",
  stationId: "st-1",
  organizationId: "org-1",
};
const rows = [{ name: "Acme" }, { name: "Bolt" }, { name: "Cog" }];
const envelope = {
  queryHandle: "qh-1",
  rowCount: 3,
  schema: [{ name: "name", type: "text" }],
  samplePeek: rows,
  truncated: false,
  sql: "SELECT name FROM contacts",
};

describe("toStoredBlockContent", () => {
  it("keeps an inline table's recipe and columns, not its rows", () => {
    expect(
      toStoredBlockContent("data-table", {
        type: "data-table",
        columns: ["name"],
        rows,
        pipeline,
      })
    ).toEqual({ type: "data-table", columns: ["name"], pipeline });
  });

  it("keeps a handle table's recipe and metadata, not its handle or sample", () => {
    expect(
      toStoredBlockContent("data-table", {
        type: "data-table",
        ...envelope,
        pipeline,
      })
    ).toEqual({
      type: "data-table",
      rowCount: 3,
      schema: [{ name: "name", type: "text" }],
      truncated: false,
      sql: "SELECT name FROM contacts",
      pipeline,
    });
  });

  it("keeps a chart's program and recipe, not its rows", () => {
    expect(
      toStoredBlockContent("d3", {
        type: "d3",
        program: "api.d3;",
        title: "Names",
        rows,
        pipeline,
      })
    ).toEqual({ type: "d3", program: "api.d3;", title: "Names", pipeline });
  });

  it("keeps a map's spec and recipe, not its rows", () => {
    const spec = { layers: [] };
    expect(
      toStoredBlockContent("geo", { type: "geo", spec, rows, pipeline })
    ).toEqual({ type: "geo", spec, pipeline });
  });

  it("stores a table with no recipe as not kept, with columns from its columns", () => {
    expect(
      toStoredBlockContent("data-table", {
        type: "data-table",
        columns: ["name"],
        rows,
      })
    ).toEqual({
      type: "data-table",
      notKept: true,
      columns: ["name"],
      rowCount: 3,
    });
  });

  it("derives a not-kept result's columns from its schema, then its rows", () => {
    const { queryHandle: _handle, ...noHandle } = envelope;
    expect(
      toStoredBlockContent("data-table", { type: "data-table", ...noHandle })
    ).toEqual({
      type: "data-table",
      notKept: true,
      columns: ["name"],
      rowCount: 3,
    });
    expect(toStoredBlockContent("data-table", { rows })).toEqual({
      type: "data-table",
      notKept: true,
      columns: ["name"],
      rowCount: 3,
    });
  });

  // #1321: a custom tool's staged result has no query to re-run; its table
  // keeps the handle (whose reads re-check org and user), never rows.
  it("keeps a handle table with no recipe as its handle, without rows", () => {
    const stored = toStoredBlockContent("data-table", {
      type: "data-table",
      ...envelope,
      sql: undefined,
      truncated: true,
      matchedCount: 120_000,
      matchedCountExact: true,
    });
    expect(stored).toEqual({
      type: "data-table",
      queryHandle: "qh-1",
      rowCount: 3,
      matchedCount: 120_000,
      matchedCountExact: true,
      schema: [{ name: "name", type: "text" }],
      truncated: true,
      samplePeek: [],
      sql: null,
    });
    expect(JSON.stringify(stored)).not.toContain("Acme");
    expect(DataTableHandleContentSchema.safeParse(stored).success).toBe(true);
    expect(toStoredBlockContent("data-table", stored)).toEqual(stored);
  });

  it("still doesn't keep a chart or map with a handle and no recipe", () => {
    expect(toStoredBlockContent("d3", { type: "d3", ...envelope })).toEqual({
      type: "d3",
      notKept: true,
      columns: ["name"],
      rowCount: 3,
    });
    expect(toStoredBlockContent("geo", { type: "geo", ...envelope })).toEqual({
      type: "geo",
      notKept: true,
      columns: ["name"],
      rowCount: 3,
    });
  });

  it("treats a malformed pipeline as no recipe", () => {
    expect(
      toStoredBlockContent("data-table", {
        rows,
        pipeline: { sql: "" },
      })
    ).toMatchObject({ notKept: true });
  });

  it("is idempotent", () => {
    const stored = toStoredBlockContent("data-table", {
      type: "data-table",
      columns: ["name"],
      rows,
      pipeline,
    });
    expect(toStoredBlockContent("data-table", stored)).toEqual(stored);
    const notKept = toStoredBlockContent("data-table", { rows });
    expect(toStoredBlockContent("data-table", notKept)).toEqual(notKept);
  });
});

describe("toStoredToolResult", () => {
  it("keeps a row result's columns, count and query, not its rows", () => {
    expect(toStoredToolResult({ rows, pipeline })).toEqual({
      rowsNotKept: true,
      columns: ["name"],
      rowCount: 3,
      sql: pipeline.sql,
    });
  });

  // #1038 review: the handle's id is kept, not its data. Handle reads re-check
  // the reader's access, so a follow-up can reuse it while it's live.
  it("summarizes a handle envelope, keeping the handle's id", () => {
    expect(toStoredToolResult({ type: "data-table", ...envelope })).toEqual({
      rowsNotKept: true,
      columns: ["name"],
      rowCount: 3,
      sql: envelope.sql,
      queryHandle: "qh-1",
    });
  });

  // #1038 review: a bare array of ids or names isn't rows and passes through;
  // an array of objects is row-shaped (a custom tool may return its data
  // that way) and keeps only its shape.
  it("summarizes a bare array only when it's row-shaped", () => {
    const ids = ["v-1", "v-2"];
    expect(toStoredToolResult(ids)).toBe(ids);
    const mixed = [{ name: "Acme" }, "v-2"];
    expect(toStoredToolResult(mixed)).toBe(mixed);
    expect(toStoredToolResult([])).toEqual([]);
    expect(toStoredToolResult(rows)).toEqual({
      rowsNotKept: true,
      columns: ["name"],
      rowCount: 3,
    });
  });

  it("passes a scalar result through, and is idempotent", () => {
    const scalar = { success: true, entityId: "e-1" };
    expect(toStoredToolResult(scalar)).toBe(scalar);
    const summary = toStoredToolResult({ rows });
    expect(toStoredToolResult(summary)).toEqual(summary);
    expect(isStoredResultSummary(summary)).toBe(true);
    expect(isStoredResultSummary(scalar)).toBe(false);
  });

  it("describes a summary for the model with no row values", () => {
    const text = describeStoredResult(
      "sql_query",
      toStoredToolResult({ rows, pipeline }) as never
    );
    expect(text).toBe(
      "[Previous sql_query result: 3 rows, columns: [name]. Its rows aren't kept; re-run the query to see values.]"
    );
    expect(text).not.toContain("Acme");
  });

  it("names a live handle the model may reuse", () => {
    const text = describeStoredResult(
      "display_entity_records",
      toStoredToolResult({ type: "data-table", ...envelope }) as never
    );
    expect(text).toBe(
      "[Previous display_entity_records result: 3 rows, columns: [name]. Its rows aren't kept; pass its queryHandle qh-1 while it's still live, or re-run the query to see values.]"
    );
  });
  // #1267: a capped result says how much the saved copy holds, its true
  // total, and that figures come from SQL over the whole result.
  describe("a capped result (#1267)", () => {
    // A cut handle's rowCount is the saved count plus one.
    const capped = (over: Record<string, unknown> = {}) =>
      toStoredToolResult({
        type: "data-table",
        ...envelope,
        rowCount: 100_001,
        truncated: true,
        matchedCount: 1_234_567,
        matchedCountExact: true,
        ...over,
      }) as never;

    it("keeps the cap and the true total in the summary", () => {
      expect(capped()).toMatchObject({
        rowCount: 100_001,
        truncated: true,
        matchedCount: 1_234_567,
        matchedCountExact: true,
      });
    });

    it("names the first rows of the true total", () => {
      expect(describeStoredResult("sql_query", capped())).toBe(
        "[Previous sql_query result: the first 100,000 of 1,234,567 rows (capped; compute figures in SQL over the whole result), columns: [name]. Its rows aren't kept; pass its queryHandle qh-1 while it's still live, or re-run the query to see values.]"
      );
    });

    it('says "of at least" when the total is a lower bound', () => {
      expect(
        describeStoredResult("sql_query", capped({ matchedCountExact: false }))
      ).toContain("the first 100,000 of at least 1,234,567 rows (capped;");
    });

    it('says "of more than" with no total', () => {
      expect(
        describeStoredResult(
          "sql_query",
          capped({ matchedCount: undefined, matchedCountExact: undefined })
        )
      ).toContain("the first 100,000 of more than 100,000 rows (capped;");
    });

    it('says "of more than", not "at least 100,001", when the count fell back to the cap', () => {
      const text = describeStoredResult(
        "sql_query",
        capped({ matchedCount: 100_001, matchedCountExact: false })
      );
      expect(text).toContain("the first 100,000 of more than 100,000 rows");
      expect(text).not.toContain("100,001");
    });

    it("keeps an uncapped summary as it was", () => {
      expect(
        toStoredToolResult({ type: "data-table", ...envelope })
      ).not.toHaveProperty("truncated");
    });
  });
});

describe("stripStoredMessage", () => {
  it("strips every result block and tool result, leaving other blocks", () => {
    const message = {
      id: "m-1",
      blocks: [
        { type: "text", content: "Here are the contacts." },
        { type: "tool-result", toolName: "sql_query", content: { rows } },
        {
          type: "data-table",
          content: { type: "data-table", columns: ["name"], rows, pipeline },
        },
      ],
    };
    const stripped = stripStoredMessage(message);
    expect(stripped.blocks).toEqual([
      { type: "text", content: "Here are the contacts." },
      {
        type: "tool-result",
        toolName: "sql_query",
        content: { rowsNotKept: true, columns: ["name"], rowCount: 3 },
      },
      {
        type: "data-table",
        content: { type: "data-table", columns: ["name"], pipeline },
      },
    ]);
    expect(JSON.stringify(stripped)).not.toContain("Acme");
  });
});
