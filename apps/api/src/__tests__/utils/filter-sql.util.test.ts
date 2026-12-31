import { describe, it, expect } from "@jest/globals";
import { sql } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

import { FilterOperatorEnum } from "@portalai/core/contracts";
import type { FilterGroup } from "@portalai/core/contracts";
import { ColumnDataTypeEnum } from "@portalai/core/models";
import type { ColumnDataType } from "@portalai/core/models";

import {
  ilikeContains,
  parseFilterPayload,
  renderFilterGroupToSql,
} from "../../utils/filter-sql.util.js";
import type { CachedStatements } from "../../services/wide-table-statement.cache.js";

/**
 * A minimal `CachedStatements` stub — only `columnRefByNormalizedKey` is read
 * by the filter builder. Each column resolves to `"<alias>"."c_<key>"`.
 */
const stmt = {
  columnRefByNormalizedKey: new Map<string, (alias: string) => string>([
    ["region", (a) => `"${a}"."c_region"`],
    ["amount", (a) => `"${a}"."c_amount"`],
    ["status", (a) => `"${a}"."c_status"`],
  ]),
} as unknown as CachedStatements;

const columnTypes: Record<string, ColumnDataType> = {
  region: "string",
  amount: "number",
};

function render(expr: FilterGroup): string {
  const out = renderFilterGroupToSql(expr, stmt, columnTypes);
  if (typeof out !== "string") {
    throw new Error(`unexpected filter error: ${out.message}`);
  }
  return out;
}

describe("renderFilterGroupToSql", () => {
  it("escapes LIKE wildcards so contains / starts_with / ends_with match literally (#678)", () => {
    // `%` and `_` in a user's value were LIKE wildcards: `contains "%"`
    // matched every row.
    const value = String.raw`50%_off\x`;
    const escaped = String.raw`50\%\_off\\x`;
    for (const [operator, pattern] of [
      ["contains", `%${escaped}%`],
      ["not_contains", `%${escaped}%`],
      ["starts_with", `${escaped}%`],
      ["ends_with", `%${escaped}`],
    ] as const) {
      const sql = render({
        combinator: "and",
        conditions: [{ field: "region", operator, value }],
      });
      expect(sql).toContain(`ILIKE '${pattern}' ESCAPE '\\'`);
    }
  });

  it.each(["contains", "not_contains", "starts_with", "ends_with"] as const)(
    "#649: string %s compares the text column directly, with no ::text cast",
    (operator) => {
      // The trigram index is on the bare column; a cast in the predicate
      // shouldn't be what decides whether the planner can use it.
      const sql = render({
        combinator: "and",
        conditions: [{ field: "region", operator, value: "north" }],
      });
      expect(sql).toMatch(/"w"\."c_region" (NOT )?ILIKE /);
      expect(sql).not.toContain("::text");
    }
  );

  it("#649: a column of unknown type keeps the ::text cast", () => {
    const sql = render({
      combinator: "and",
      conditions: [{ field: "status", operator: "contains", value: "open" }],
    });
    expect(sql).toContain(`"w"."c_status"::text ILIKE`);
  });

  it("renders a string equality with the value inlined + quoted", () => {
    const sql = render({
      combinator: "and",
      conditions: [{ field: "region", operator: "eq", value: "NE" }],
    });
    expect(sql).toContain(`"w"."c_region" = 'NE'`);
  });

  it("renders a numeric comparison with the value bare (unquoted)", () => {
    const sql = render({
      combinator: "and",
      conditions: [{ field: "amount", operator: "gt", value: 30 }],
    });
    expect(sql).toContain(`"w"."c_amount" > 30`);
    expect(sql).not.toContain(`'30'`);
  });

  it("combines conditions with AND / OR", () => {
    const sql = render({
      combinator: "or",
      conditions: [
        { field: "region", operator: "eq", value: "NE" },
        { field: "amount", operator: "gte", value: 100 },
      ],
    });
    expect(sql).toMatch(/OR/);
    expect(sql).toContain(`"w"."c_region" = 'NE'`);
    expect(sql).toContain(`"w"."c_amount" >= 100`);
  });

  it("ESCAPES a value containing a quote / SQL — the injection-safety point", () => {
    const attack = `x' OR '1'='1`;
    const sql = render({
      combinator: "and",
      conditions: [{ field: "region", operator: "eq", value: attack }],
    });
    // The single quotes are doubled — the value is a single string literal,
    // never an executable break-out.
    expect(sql).toContain(`'x'' OR ''1''=''1'`);
    // The naive un-escaped break-out must NOT appear.
    expect(sql).not.toContain(`= 'x' OR '1'='1'`);
  });

  it("escapes values in an IN list (enum column)", () => {
    const out = renderFilterGroupToSql(
      {
        combinator: "and",
        conditions: [{ field: "status", operator: "in", value: ["N'E", "SW"] }],
      },
      stmt,
      { status: "enum" }
    );
    if (typeof out !== "string") throw new Error(out.message);
    expect(out).toContain(`'N''E'`);
    expect(out).toContain(`'SW'`);
  });

  it("returns a FilterValidationError for an unknown column", () => {
    const out = renderFilterGroupToSql(
      {
        combinator: "and",
        conditions: [{ field: "nope", operator: "eq", value: 1 }],
      },
      stmt,
      { ...columnTypes, nope: "string" }
    );
    expect(typeof out).not.toBe("string");
    if (typeof out !== "string") expect(out.message).toMatch(/unknown column/i);
  });
});

// #805: filters ride the query base64-encoded, so a NUL inside one is
// invisible to the URL check and used to fail in Postgres as a 500.
describe("parseFilterPayload", () => {
  const encode = (expr: unknown) =>
    Buffer.from(JSON.stringify(expr)).toString("base64");
  const columns = [
    { normalizedKey: "region", type: "string" as const },
  ] as unknown as Parameters<typeof parseFilterPayload>[1];

  it("refuses a NUL in a condition value, naming where it is", () => {
    const out = parseFilterPayload(
      encode({
        combinator: "and",
        conditions: [{ field: "region", operator: "eq", value: "we\u0000st" }],
      }),
      columns
    );
    expect(out).toEqual({
      message:
        "Invalid filter: `conditions.0.value` contains a NUL character (U+0000), which can't be stored",
    });
  });

  it("accepts the same filter without the NUL", () => {
    const out = parseFilterPayload(
      encode({
        combinator: "and",
        conditions: [{ field: "region", operator: "eq", value: "west" }],
      }),
      columns
    );
    expect(out).not.toHaveProperty("message");
  });

  it("refuses a date value that isn't a real date, rather than leaving it to Postgres (#1398)", () => {
    const out = parseFilterPayload(
      encode({
        combinator: "and",
        conditions: [{ field: "due", operator: "gt", value: "invalid" }],
      }),
      [{ normalizedKey: "due", type: "date" }] as unknown as Parameters<
        typeof parseFilterPayload
      >[1]
    );
    expect(out).toEqual({
      message: 'Value for field "due" is not a valid date',
    });
  });

  it("accepts a real date-time value (#1398)", () => {
    const out = parseFilterPayload(
      encode({
        combinator: "and",
        conditions: [
          { field: "at", operator: "gte", value: "2025-02-01T14:30" },
        ],
      }),
      [{ normalizedKey: "at", type: "datetime" }] as unknown as Parameters<
        typeof parseFilterPayload
      >[1]
    );
    expect(out).not.toHaveProperty("message");
  });
});

describe("ilikeContains", () => {
  const render = (term: string) =>
    new PgDialect().sqlToQuery(ilikeContains(sql.raw(`"t"."name"`), term));

  it("matches case-insensitively with an explicit escape character (#1039)", () => {
    const { sql: text, params } = render("q1");
    expect(text).toBe(`"t"."name" ILIKE $1 ESCAPE '\\'`);
    expect(params).toEqual(["%q1%"]);
  });

  it.each([
    ["%", "%\\%%"],
    ["_", "%\\_%"],
    ["50%", "%50\\%%"],
    ["Q1_2025", "%Q1\\_2025%"],
    ["a\\b", "%a\\\\b%"],
  ])("binds %p literally as %p", (term, bound) => {
    expect(render(term).params).toEqual([bound]);
  });
});

// #1470: a form filter runs over its source with no barrier, so nothing it
// renders may be able to fail on a row's value: a column may be compared,
// tested for NULL, pattern-matched or array-contained, and read as text,
// but never cast to another type, computed on or passed to a function.
describe("renderFilterGroupToSql applies no failing operation to a column", () => {
  const COLUMN = `"w"."c_col"`;
  const colStmt = {
    columnRefByNormalizedKey: new Map<string, (alias: string) => string>([
      ["col", (a) => `"${a}"."c_col"`],
    ]),
  } as unknown as CachedStatements;
  const VALUES: unknown[] = [
    "x",
    "",
    "1e400",
    "not a number",
    "2024-13-45",
    "a,b",
    "'); SELECT 1; --",
    ["a", "b"],
    ["1", "2"],
    0,
    -1,
    true,
    null,
  ];
  /** Keywords that may open a parenthesis around a column; anything else
   *  before `(` is a function call. */
  const KEYWORDS = new Set(["NOT", "AND", "OR"]);

  function columnUses(
    rendered: string
  ): Array<{ before: string; after: string }> {
    const uses: Array<{ before: string; after: string }> = [];
    let at = rendered.indexOf(COLUMN);
    while (at >= 0) {
      uses.push({
        before: rendered.slice(0, at),
        after: rendered.slice(at + COLUMN.length),
      });
      at = rendered.indexOf(COLUMN, at + 1);
    }
    return uses;
  }

  for (const dataType of ColumnDataTypeEnum.options) {
    for (const operator of FilterOperatorEnum.options) {
      it(`${dataType} ${operator}`, () => {
        for (const value of VALUES) {
          const out = renderFilterGroupToSql(
            {
              combinator: "and",
              conditions: [{ field: "col", operator, value }],
            } as FilterGroup,
            colStmt,
            { col: dataType }
          );
          if (typeof out !== "string") continue;
          // An operator a type doesn't take renders TRUE, with no column.
          const uses = columnUses(out);
          for (const { before, after } of uses) {
            const call = /([A-Za-z_][A-Za-z0-9_]*)\s*\(\s*$/.exec(before);
            expect(call && !KEYWORDS.has(call[1]!.toUpperCase())).toBeFalsy();
            expect(before).not.toMatch(/[-+*/%^]\s*$/);
            expect(after).not.toMatch(/^\s*[-+*/%^]/);
            if (after.startsWith("::")) {
              expect(after).toMatch(/^::text(?![A-Za-z0-9_[])/);
            }
          }
        }
      });
    }
  }
});
