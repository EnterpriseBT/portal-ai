import { describe, it, expect } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";
import type {
  HandleOrder,
  ResultColumn,
} from "../../services/portal-sql-order.util.js";
import {
  applyViewToRows,
  assertSortableColumn,
  buildViewSql,
  searchPredicateSql,
  viewFromQuery,
  viewKey,
} from "../../services/portal-sql-view.util.js";

// Type oids as postgres-js reports them.
const TEXT = 25;
const INT4 = 23;
const UUID = 2950;
const JSONB = 3802;
const GEOMETRY = 16_000;

const COLUMNS: ResultColumn[] = [
  { name: "_record_id", type: UUID },
  { name: "name", type: TEXT },
  { name: "amount", type: INT4 },
  { name: "meta", type: JSONB },
  { name: "shape", type: GEOMETRY },
];

const PARENT_ORDER: HandleOrder = {
  keys: [{ column: "name", direction: "asc", nulls: "last" }],
  tiebreaker: "_record_id",
};

const SQL = "SELECT * FROM orders ORDER BY name";

function thrownCode(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (err) {
    return (err as { code?: string }).code;
  }
  return undefined;
}

describe("viewFromQuery (#1305)", () => {
  it("is null with no search and no sort", () => {
    expect(viewFromQuery({})).toBeNull();
    expect(viewFromQuery({ search: undefined })).toBeNull();
  });

  it("carries the search, and a sort ascending by default", () => {
    expect(viewFromQuery({ search: "acme", sortBy: "name" })).toEqual({
      search: "acme",
      sort: { column: "name", direction: "asc" },
    });
    expect(viewFromQuery({ sortBy: "amount", sortDir: "desc" })).toEqual({
      sort: { column: "amount", direction: "desc" },
    });
  });
});

describe("assertSortableColumn (#1305)", () => {
  it("accepts a name the result has once", () => {
    expect(() => assertSortableColumn(["a", "b"], "b")).not.toThrow();
  });

  it("refuses a name the result doesn't have", () => {
    expect(() => assertSortableColumn(["a"], "nope")).toThrow(
      expect.objectContaining({
        status: 400,
        code: ApiCode.PORTAL_SQL_INVALID_QUERY,
        message: "Can't sort by nope: it isn't a column of this result.",
      })
    );
  });

  it("refuses a name the result has twice", () => {
    expect(() => assertSortableColumn(["id", "id"], "id")).toThrow(
      "Can't sort by id: the result has more than one column by that name."
    );
  });
});

describe("viewKey (#1305)", () => {
  it("is stable for the same view, whatever the key order", () => {
    expect(
      viewKey({ search: "a", sort: { column: "name", direction: "asc" } })
    ).toBe(
      viewKey({ sort: { direction: "asc", column: "name" }, search: "a" })
    );
    expect(viewKey({ search: "a" })).toMatch(/^[0-9a-f]{16}$/);
  });

  it("differs by term, column and direction", () => {
    const keys = new Set([
      viewKey({ search: "a" }),
      viewKey({ search: "b" }),
      viewKey({ sort: { column: "name", direction: "asc" } }),
      viewKey({ sort: { column: "name", direction: "desc" } }),
      viewKey({ sort: { column: "amount", direction: "asc" } }),
    ]);
    expect(keys.size).toBe(5);
  });
});

describe("searchPredicateSql (#1305)", () => {
  it("matches each searchable column as text, case-insensitively", () => {
    expect(searchPredicateSql("acme", COLUMNS)).toBe(
      `("name"::text ILIKE '%acme%' OR "amount"::text ILIKE '%acme%')`
    );
  });

  it("skips internal columns and types whose text is noise", () => {
    const sql = searchPredicateSql("x", COLUMNS);
    expect(sql).not.toContain("_record_id");
    expect(sql).not.toContain('"meta"');
    expect(sql).not.toContain('"shape"');
  });

  it("is FALSE when nothing can be searched", () => {
    expect(
      searchPredicateSql("x", [
        { name: "_record_id", type: UUID },
        { name: "meta", type: JSONB },
      ])
    ).toBe("FALSE");
  });

  it.each([
    ["a percent", "100%", `'%100\\%%'`],
    ["an underscore", "a_b", `'%a\\_b%'`],
    ["a backslash", "a\\b", `'%a\\\\b%'`],
    ["a quote", "O'Brien", `'%O''Brien%'`],
    ["an injection attempt", "'); DROP TABLE x;--", `'%''); DROP TABLE x;--%'`],
  ])("keeps %s inside one literal", (_label, term, literal) => {
    const sql = searchPredicateSql(term, [{ name: "name", type: TEXT }]);
    expect(sql).toBe(`("name"::text ILIKE ${literal})`);
  });

  it("quotes a column name holding a quote", () => {
    expect(searchPredicateSql("x", [{ name: 'a"b', type: TEXT }])).toBe(
      `("a""b"::text ILIKE '%x%')`
    );
  });
});

describe("buildViewSql (#1305)", () => {
  const base = {
    sql: SQL,
    columns: COLUMNS,
    parentOrder: PARENT_ORDER,
    parentContinuable: true,
  };

  it("refuses a sort by a column the result doesn't have", () => {
    expect(
      thrownCode(() =>
        buildViewSql({
          ...base,
          view: { sort: { column: "nope", direction: "asc" } },
        })
      )
    ).toBe(ApiCode.PORTAL_SQL_INVALID_QUERY);
  });

  it("wraps the query with the search and sort, ordered totally", () => {
    const { sql, order } = buildViewSql({
      ...base,
      view: { search: "acme", sort: { column: "amount", direction: "desc" } },
    });
    expect(sql).toBe(
      `SELECT * FROM (\n${SQL}\n) "_v" WHERE ${searchPredicateSql("acme", COLUMNS)}` +
        ` ORDER BY "amount" DESC NULLS FIRST, "_record_id" ASC`
    );
    expect(order).toEqual({
      keys: [{ column: "amount", direction: "desc", nulls: "first" }],
      tiebreaker: "_record_id",
    });
  });

  it("sorts ascending with nulls last", () => {
    const { order } = buildViewSql({
      ...base,
      view: { sort: { column: "name", direction: "asc" } },
    });
    expect(order?.keys).toEqual([
      { column: "name", direction: "asc", nulls: "last" },
    ]);
  });

  it("sorts without a continuation when the parent couldn't continue", () => {
    const { sql, order } = buildViewSql({
      ...base,
      parentContinuable: false,
      view: { sort: { column: "amount", direction: "asc" } },
    });
    expect(sql).toContain(`ORDER BY "amount" ASC NULLS LAST, "_record_id" ASC`);
    expect(order).toBeNull();
  });

  it("sorts by the key alone when the result has no _record_id", () => {
    const { sql, order } = buildViewSql({
      ...base,
      columns: COLUMNS.filter((c) => c.name !== "_record_id"),
      parentContinuable: false,
      view: { sort: { column: "amount", direction: "asc" } },
    });
    expect(sql).toMatch(/ORDER BY "amount" ASC NULLS LAST$/);
    expect(order).toBeNull();
  });

  it("has no continuation on a column a cursor can't carry", () => {
    const { sql, order } = buildViewSql({
      ...base,
      view: { sort: { column: "meta", direction: "asc" } },
    });
    expect(sql).toContain(`ORDER BY "meta"::text ASC NULLS LAST`);
    expect(order).toBeNull();
  });

  it("keeps the parent's order for a search without a sort", () => {
    const { sql, order } = buildViewSql({ ...base, view: { search: "acme" } });
    expect(sql).toMatch(/ORDER BY "name" ASC NULLS LAST, "_record_id" ASC$/);
    expect(order).toEqual(PARENT_ORDER);
  });

  it("has no ORDER BY for a search over a parent with no order", () => {
    const { sql, order } = buildViewSql({
      ...base,
      parentOrder: null,
      parentContinuable: false,
      view: { search: "acme" },
    });
    expect(sql.split('"_v"')[1]).not.toContain("ORDER BY");
    expect(order).toBeNull();
  });
});

describe("applyViewToRows (#1305)", () => {
  const rows = [
    { _record_id: "1", name: "beta", amount: 10 },
    { _record_id: "2", name: "Alpha", amount: 2 },
    { _record_id: "3", name: null, amount: 7 },
    { _record_id: "4", name: "gamma", amount: null },
    { _record_id: "5", name: "alpha", amount: 2 },
  ];
  const ids = (out: Record<string, unknown>[]) => out.map((r) => r._record_id);

  it("searches every visible column as text, ignoring case", () => {
    expect(ids(applyViewToRows(rows, { search: "ALPHA" }))).toEqual(["2", "5"]);
    expect(ids(applyViewToRows(rows, { search: "10" }))).toEqual(["1"]);
  });

  it("doesn't search internal columns", () => {
    expect(applyViewToRows(rows, { search: "3" })).toEqual([]);
  });

  it("sorts ascending with nulls last, keeping ties in order", () => {
    expect(
      ids(
        applyViewToRows(rows, { sort: { column: "amount", direction: "asc" } })
      )
    ).toEqual(["2", "5", "3", "1", "4"]);
  });

  it("sorts descending with nulls first", () => {
    expect(
      ids(
        applyViewToRows(rows, { sort: { column: "amount", direction: "desc" } })
      )
    ).toEqual(["4", "1", "3", "2", "5"]);
  });

  it("sorts text as the table does (numeric-aware)", () => {
    const named = [{ n: "row 10" }, { n: "row 9" }, { n: "row 100" }];
    expect(
      applyViewToRows(named, { sort: { column: "n", direction: "asc" } }).map(
        (r) => r.n
      )
    ).toEqual(["row 9", "row 10", "row 100"]);
  });

  it("searches, then sorts", () => {
    expect(
      ids(
        applyViewToRows(rows, {
          search: "a",
          sort: { column: "name", direction: "desc" },
        })
      )
    ).toEqual(["4", "1", "2", "5"]);
  });
});

// #1305 code review.
describe("buildViewSql — columns a sort or search can't read plainly", () => {
  const base = {
    sql: SQL,
    parentOrder: PARENT_ORDER,
    parentContinuable: true,
  };

  it("sorts a json or geometry column by its text, without a continuation", () => {
    for (const column of ["meta", "shape"]) {
      const { sql, order } = buildViewSql({
        ...base,
        columns: COLUMNS,
        view: { sort: { column, direction: "asc" } },
      });
      expect(sql).toContain(
        `ORDER BY "${column}"::text ASC NULLS LAST, "_record_id" ASC`
      );
      expect(order).toBeNull();
    }
  });

  it("leaves a duplicated name out of the search", () => {
    const columns: ResultColumn[] = [
      { name: "id", type: INT4 },
      { name: "id", type: INT4 },
      { name: "name", type: TEXT },
    ];
    expect(searchPredicateSql("x", columns)).toBe(`("name"::text ILIKE '%x%')`);
  });

  it("refuses a sort by a duplicated name", () => {
    const columns: ResultColumn[] = [
      { name: "id", type: INT4 },
      { name: "id", type: INT4 },
    ];
    expect(() =>
      buildViewSql({
        ...base,
        columns,
        view: { sort: { column: "id", direction: "asc" } },
      })
    ).toThrow(
      expect.objectContaining({
        status: 400,
        code: ApiCode.PORTAL_SQL_INVALID_QUERY,
        message:
          "Can't sort by id: the result has more than one column by that name.",
      })
    );
  });
});

describe("applyViewToRows — values as Postgres orders and searches them", () => {
  const sorted = (
    rows: Record<string, unknown>[],
    direction: "asc" | "desc" = "asc"
  ) =>
    applyViewToRows(rows, { sort: { column: "v", direction } }).map((r) => r.v);

  it("sorts numeric strings by value, negatives and decimals included", () => {
    expect(
      sorted([{ v: "1.5" }, { v: "-5" }, { v: "1.25" }, { v: "-10" }])
    ).toEqual(["-10", "-5", "1.25", "1.5"]);
  });

  it("sorts big integers exactly", () => {
    expect(
      sorted([{ v: "9007199254740993" }, { v: "9007199254740992" }])
    ).toEqual(["9007199254740992", "9007199254740993"]);
  });

  it("sorts ISO times by instant, across offsets", () => {
    expect(
      sorted([
        { v: "2024-01-01T01:00:00+00:00" },
        { v: "2024-01-01T02:00:00+02:00" },
      ])
    ).toEqual(["2024-01-01T02:00:00+02:00", "2024-01-01T01:00:00+00:00"]);
  });

  it("sorts objects by their JSON text", () => {
    expect(sorted([{ v: { b: 1 } }, { v: { a: 2 } }])).toEqual([
      { a: 2 },
      { b: 1 },
    ]);
  });

  it("searches plain values only, never an object's text", () => {
    const rows = [
      { _record_id: "1", meta: { kind: "object" }, tags: ["x"] },
      { _record_id: "2", name: "an object", flag: true },
    ];
    expect(
      applyViewToRows(rows, { search: "object" }).map((r) => r._record_id)
    ).toEqual(["2"]);
    expect(
      applyViewToRows(rows, { search: "true" }).map((r) => r._record_id)
    ).toEqual(["2"]);
  });
});
