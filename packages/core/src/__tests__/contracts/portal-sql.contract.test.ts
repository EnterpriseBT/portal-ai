import {
  QUERY_HANDLE_SEARCH_MAX_LENGTH,
  QueryHandleSnapshotQuerySchema,
  QueryHandleSnapshotResponseSchema,
  QueryHandleEnvelopeFieldsSchema,
  QueryHandleEnvelopeSchema,
  WidgetRefreshResponseSchema,
} from "../../contracts/portal-sql.contract.js";

describe("QueryHandleEnvelopeSchema", () => {
  it("accepts an envelope", () => {
    const parsed = QueryHandleEnvelopeSchema.parse({
      queryHandle: "qh-abc123",
      rowCount: 13427,
      schema: [
        { name: "acreage", type: "numeric" },
        { name: "assessed_value", type: "numeric" },
      ],
      truncated: false,
      samplePeek: [],
      sql: "SELECT acreage, assessed_value FROM parcels",
    });
    expect(parsed.rowCount).toBe(13427);
  });

  // #1267: nothing was ever sampled; a capped result is `truncated`.
  it("carries no sampled or sampleSize field", () => {
    const parsed = QueryHandleEnvelopeSchema.parse({
      queryHandle: "qh-xyz",
      rowCount: 100_000,
      schema: [{ name: "x", type: "numeric" }],
      sampled: true,
      sampleSize: 50_000,
      truncated: true,
      samplePeek: [],
      sql: "SELECT x FROM huge",
    });
    expect(parsed).not.toHaveProperty("sampled");
    expect(parsed).not.toHaveProperty("sampleSize");
    expect(Object.keys(QueryHandleEnvelopeFieldsSchema.shape)).not.toEqual(
      expect.arrayContaining(["sampled"])
    );
  });

  // #129: `sql` is retained for cursor-tier re-execution; streamability is
  // decided at read time (no precomputed sortKey / cursor flag — decision B).
  it("retains the sql for cursor-tier re-execution", () => {
    const parsed = QueryHandleEnvelopeSchema.parse({
      queryHandle: "qh-cur",
      rowCount: 100_000,
      schema: [{ name: "_record_id", type: "uuid" }],
      truncated: true,
      samplePeek: [],
      sql: "SELECT _record_id, ts FROM big ORDER BY ts",
    });
    expect(parsed.sql).toBe("SELECT _record_id, ts FROM big ORDER BY ts");
  });

  it("caps samplePeek at 10 rows", () => {
    const elevenRows = Array.from({ length: 11 }, (_, i) => ({ x: i }));
    const result = QueryHandleEnvelopeSchema.safeParse({
      queryHandle: "qh-xyz",
      rowCount: 100,
      schema: [{ name: "x", type: "numeric" }],
      truncated: false,
      samplePeek: elevenRows,
      sql: null,
    });
    expect(result.success).toBe(false);
  });
});

// ── matchedCount / matchedCountExact (#340) ──────────────────────────

describe("matchedCount / matchedCountExact (#340)", () => {
  const base = {
    queryHandle: "qh-340",
    rowCount: 100_001,
    schema: [{ name: "x", type: "numeric" }],
    truncated: true,
    samplePeek: [],
    sql: "SELECT x FROM big",
  };

  it("accepts the true total + exact flag", () => {
    const parsed = QueryHandleEnvelopeFieldsSchema.parse({
      ...base,
      matchedCount: 413_311,
      matchedCountExact: true,
    });
    expect(parsed.matchedCount).toBe(413_311);
    expect(parsed.matchedCountExact).toBe(true);
  });

  it("is optional — a pre-#340 envelope without the fields still parses", () => {
    const parsed = QueryHandleEnvelopeFieldsSchema.parse(base);
    expect(parsed.matchedCount).toBeUndefined();
    expect(parsed.matchedCountExact).toBeUndefined();
  });

  it("rejects a negative matchedCount", () => {
    expect(
      QueryHandleEnvelopeFieldsSchema.safeParse({ ...base, matchedCount: -1 })
        .success
    ).toBe(false);
  });

  it("rides the WidgetRefresh handle variant", () => {
    const result = WidgetRefreshResponseSchema.safeParse({
      kind: "handle",
      ...base,
      matchedCount: 413_311,
      matchedCountExact: false,
    });
    expect(result.success).toBe(true);
  });
});

// ── WidgetRefreshResponseSchema (#270) ───────────────────────────────

describe("WidgetRefreshResponseSchema (#270)", () => {
  it("accepts the inline variant", () => {
    const result = WidgetRefreshResponseSchema.safeParse({
      kind: "inline",
      rows: [{ month: "Jan", total: 12 }],
    });
    expect(result.success).toBe(true);
  });

  it("accepts the handle variant (envelope fields + kind)", () => {
    const result = WidgetRefreshResponseSchema.safeParse({
      kind: "handle",
      queryHandle: "qh-refresh-1",
      rowCount: 5_000,
      schema: [{ name: "month", type: "text" }],
      truncated: false,
      samplePeek: [],
      sql: "SELECT month, total FROM sales",
    });
    expect(result.success).toBe(true);
  });

  it("rejects a kind-less / mixed shape", () => {
    expect(WidgetRefreshResponseSchema.safeParse({ rows: [] }).success).toBe(
      false
    );
    expect(
      WidgetRefreshResponseSchema.safeParse({ kind: "bogus", rows: [] }).success
    ).toBe(false);
  });
});

describe("QueryHandleSnapshotQuerySchema (#1267)", () => {
  it("coerces the query's strings and defaults the limit", () => {
    expect(QueryHandleSnapshotQuerySchema.parse({ offset: "200" })).toEqual({
      offset: 200,
      limit: 1_000,
    });
  });

  it("takes a cursor alone", () => {
    expect(
      QueryHandleSnapshotQuerySchema.parse({ cursor: "abc", limit: "100" })
    ).toEqual({ cursor: "abc", limit: 100 });
  });

  it.each([
    ["offset with a cursor", { offset: "0", cursor: "abc" }],
    ["a limit over 5,000", { limit: "5001" }],
    ["a zero limit", { limit: "0" }],
    ["a negative offset", { offset: "-1" }],
    ["a fractional offset", { offset: "1.5" }],
    ["an over-long cursor", { cursor: "a".repeat(4_097) }],
  ])("refuses %s", (_label, query) => {
    expect(QueryHandleSnapshotQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe("QueryHandleSnapshotQuerySchema search and sort (#1305)", () => {
  it("trims the search, and drops an empty one", () => {
    expect(
      QueryHandleSnapshotQuerySchema.parse({ search: "  acme  " }).search
    ).toBe("acme");
    expect(
      QueryHandleSnapshotQuerySchema.parse({ search: "   " }).search
    ).toBeUndefined();
  });

  it("takes a sort with its direction", () => {
    const q = QueryHandleSnapshotQuerySchema.parse({
      sortBy: "name",
      sortDir: "desc",
    });
    expect(q).toMatchObject({ sortBy: "name", sortDir: "desc" });
  });

  it("takes a search past whitespace up to the limit", () => {
    const search = "a".repeat(QUERY_HANDLE_SEARCH_MAX_LENGTH);
    expect(
      QueryHandleSnapshotQuerySchema.safeParse({ search: ` ${search} ` })
        .success
    ).toBe(true);
  });

  it.each([
    [
      "a search over the limit",
      { search: "a".repeat(QUERY_HANDLE_SEARCH_MAX_LENGTH + 1) },
    ],
    ["a direction without a column", { sortDir: "asc" }],
    ["an unknown direction", { sortBy: "name", sortDir: "up" }],
    ["an empty column", { sortBy: "" }],
  ])("refuses %s", (_label, query) => {
    expect(QueryHandleSnapshotQuerySchema.safeParse(query).success).toBe(false);
  });
});

describe("QueryHandleSnapshotResponseSchema scope (#1305)", () => {
  const page = {
    rows: [],
    total: 0,
    offset: 0,
    limit: 100,
    range: null,
    truncated: false,
    continuable: false,
    nextCursor: null,
  };

  it("takes an optional scope", () => {
    expect(QueryHandleSnapshotResponseSchema.safeParse(page).success).toBe(
      true
    );
    expect(
      QueryHandleSnapshotResponseSchema.parse({ ...page, scope: "saved" }).scope
    ).toBe("saved");
    expect(
      QueryHandleSnapshotResponseSchema.safeParse({ ...page, scope: "all" })
        .success
    ).toBe(false);
  });
});
