/**
 * #660: `libpg-query` (Postgres 17's own parser) is the single SQL parser
 * for the agent SQL surface. These pin what the AST walk reports — the
 * relations and functions a statement references, wherever they appear —
 * which the relation/function gates (later slices) enforce.
 */
import { describe, it, expect } from "@jest/globals";

import {
  parsePortalSql,
  assertConjunction,
  isColumnEquality,
  isColumnComparison,
  parsePortalSqlExpression,
  executionValueError,
  functionTypeError,
  collectPeriodSetKeys,
  periodSetError,
  ROW_SET_FUNCTION,
  AGGREGATE_WITHOUT_OVER,
  parseTransformProjection,
  tiebreakTransformWindows,
  rowSafeStatement,
  isWellFormedLikePattern,
} from "../../services/portal-sql-parse.util.js";
import { ApiError } from "../../services/http.service.js";
import { ApiCode } from "../../constants/api-codes.constants.js";

const rels = (sql: string) => [...parsePortalSql(sql).relations].sort();
const fns = (sql: string) => [...parsePortalSql(sql).functions].sort();

describe("parsePortalSql — relations (#660)", () => {
  it("collects FROM and JOIN relations", () => {
    expect(rels("SELECT * FROM contacts c JOIN deals d ON d.x = c.x")).toEqual([
      "contacts",
      "deals",
    ]);
  });

  it("collects relations inside WHERE sub-selects and scalar sub-selects", () => {
    expect(
      rels(
        "SELECT (SELECT max(y) FROM hidden_a), x FROM contacts WHERE x IN (SELECT x FROM er__abc)"
      )
    ).toEqual(["contacts", "er__abc", "hidden_a"]);
  });

  it("collects relations inside CTE bodies but not the CTE names themselves", () => {
    expect(
      rels(
        "WITH recent AS (SELECT * FROM entity_records) SELECT * FROM recent JOIN contacts USING (x)"
      )
    ).toEqual(["contacts", "entity_records"]);
  });

  it("resolves CTE names by scope — a later sibling or out-of-scope name is a real relation", () => {
    // A non-recursive CTE body can't see a LATER sibling: Postgres resolves
    // `er__x` in `a` to the real table, so it must be reported.
    expect(
      rels(
        "WITH a AS (SELECT * FROM er__x), er__x AS (SELECT 1) SELECT * FROM a"
      )
    ).toEqual(["er__x"]);
    // A CTE defined inside a subquery doesn't shadow the same name outside it.
    expect(
      rels(
        "SELECT * FROM (WITH er__y AS (SELECT 1) SELECT * FROM er__y) s, er__y"
      )
    ).toEqual(["er__y"]);
    // A recursive CTE body may reference itself.
    expect(
      rels(
        "WITH RECURSIVE t(n) AS (SELECT 1 UNION ALL SELECT n + 1 FROM t WHERE n < 3) SELECT * FROM t"
      )
    ).toEqual([]);
  });

  it("collects LATERAL, TABLE and set-operation relations", () => {
    expect(
      rels(
        "SELECT * FROM contacts c, LATERAL (SELECT * FROM deals d WHERE d.x = c.x) l UNION ALL TABLE other_t"
      )
    ).toEqual(["contacts", "deals", "other_t"]);
  });

  it("reports quoted and schema-qualified names by relname (qualification is judged separately)", () => {
    const parsed = parsePortalSql('SELECT * FROM "pg_catalog"."pg_roles"');
    expect([...parsed.relations]).toEqual(["pg_roles"]);
    expect(parsed.qualifiedRelations).toEqual(["pg_catalog.pg_roles"]);
  });
});

describe("parsePortalSql — functions (#660)", () => {
  it("collects every function call, lower-cased, wherever it appears", () => {
    expect(
      fns(
        "SELECT COUNT(*), upper(name) FROM contacts WHERE set_config('role','x',true) IS NOT NULL ORDER BY Lower(name)"
      )
    ).toEqual(["count", "lower", "set_config", "upper"]);
  });

  it("collects set-returning functions in FROM and keeps a pg_catalog qualifier", () => {
    expect(
      fns("SELECT * FROM generate_series(1, 3) g, pg_catalog.lower('A') l")
    ).toEqual(["generate_series", "pg_catalog.lower"]);
  });
});

describe("parsePortalSql — calls (#1370)", () => {
  const calls = (sql: string) =>
    parsePortalSql(sql).calls.map((c) => ({
      name: c.name,
      argCount: c.argCount,
      strings: Object.fromEntries(c.stringLiterals),
      nonLiteral: [...c.nonLiteralArgs].sort(),
    }));

  it("reports each call's argument count, literals and non-literal positions", () => {
    expect(calls("SELECT pmt(0.05, n, 'x') FROM t")).toEqual([
      { name: "pmt", argCount: 3, strings: { 2: "x" }, nonLiteral: [1] },
    ]);
  });

  it("count(*) has no arguments", () => {
    expect(calls("SELECT count(*) FROM t")).toEqual([
      { name: "count", argCount: 0, strings: {}, nonLiteral: [] },
    ]);
  });

  it("reports nested calls, each with its own arguments", () => {
    expect(calls("SELECT round(margin(a, 1), 2) FROM t")).toEqual([
      { name: "round", argCount: 2, strings: {}, nonLiteral: [0] },
      { name: "margin", argCount: 2, strings: {}, nonLiteral: [0] },
    ]);
  });

  it("an aggregate's ORDER BY isn't an argument", () => {
    expect(calls("SELECT irr(amount ORDER BY period) FROM t")).toEqual([
      { name: "irr", argCount: 1, strings: {}, nonLiteral: [0] },
    ]);
  });

  it("reports a grammar-rewritten call by the name it parses as", () => {
    expect(calls("SELECT trim(both 'x' from name) FROM t")[0]).toMatchObject({
      name: "btrim",
      argCount: 2,
    });
  });
});

describe("parsePortalSql — needsImplicitLimit parity (#660)", () => {
  const needs = (sql: string) => parsePortalSql(sql).needsImplicitLimit;

  it("a bare SELECT needs the implicit LIMIT", () => {
    expect(needs("SELECT * FROM contacts")).toBe(true);
    expect(needs("SELECT 1")).toBe(true);
  });

  it("an explicit LIMIT does not", () => {
    expect(needs("SELECT * FROM contacts LIMIT 10")).toBe(false);
  });

  it("a top-level aggregate does not (including GROUP BY + AVG)", () => {
    expect(needs("SELECT COUNT(*) FROM contacts")).toBe(false);
    expect(needs("SELECT region, AVG(amount) FROM deals GROUP BY region")).toBe(
      false
    );
  });

  it("ORDER BY without LIMIT still needs it; a window function is not an aggregate", () => {
    expect(needs("SELECT * FROM contacts ORDER BY name")).toBe(true);
    expect(needs("SELECT row_number() OVER () FROM contacts")).toBe(true);
    expect(needs("SELECT count(*) OVER () FROM contacts")).toBe(true);
  });

  it("MIN/MAX of two or more values is scalar, so the LIMIT still applies (#1370)", () => {
    expect(needs("SELECT min(list_price, floor_price) FROM deals")).toBe(true);
    expect(needs("SELECT max(a, b, c) FROM deals")).toBe(true);
    expect(needs("SELECT min(amount) FROM deals")).toBe(false);
  });

  it("the platform's aggregates count; a dual-form one (IRR) keeps the LIMIT (#1370)", () => {
    expect(
      needs("SELECT property, median(amount) FROM deals GROUP BY property")
    ).toBe(false);
    expect(
      needs(
        "SELECT stdev(amount), percentile(array_agg(amount), 0.9) FROM deals"
      )
    ).toBe(false);
    // IRR(ARRAY[…]) is scalar per row, so an IRR call keeps the LIMIT.
    expect(needs("SELECT irr(flows) FROM deals")).toBe(true);
  });

  it("an aggregate only inside a subquery does not count as top-level", () => {
    expect(needs("SELECT * FROM (SELECT count(*) AS n FROM contacts) s")).toBe(
      true
    );
  });
});

describe("parsePortalSql — rejections (#660)", () => {
  const code = (sql: string) => {
    try {
      parsePortalSql(sql);
      return null;
    } catch (e) {
      expect(e).toBeInstanceOf(ApiError);
      return { code: (e as ApiError).code, message: (e as ApiError).message };
    }
  };

  it("a syntax error is a PORTAL_SQL_FORBIDDEN 'syntax error: …'", () => {
    const r = code("SELEC * FROM contacts");
    expect(r?.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(r?.message).toMatch(/^syntax error: /);
  });

  it("more than one statement is rejected", () => {
    expect(code("SELECT 1; SELECT 2")?.message).toBe(
      "exactly one statement is allowed"
    );
  });
});

describe("parsePortalSqlExpression — transform fragments (#660)", () => {
  const rejects = (f: string, kind: "target" | "where", msg: RegExp) =>
    expect(() => parsePortalSqlExpression(f, kind)).toThrow(msg);

  it("accepts scalar projections (with aliases) and predicates over the source row", () => {
    expect(() =>
      parsePortalSqlExpression("c_a * 2 AS doubled, upper(c_b) AS b", "target")
    ).not.toThrow();
    expect(() =>
      parsePortalSqlExpression("c_parcel_id IN ('p-99','p-499')", "where")
    ).not.toThrow();
  });

  it("rejects any sub-select — the cross-tenant exfiltration shape", () => {
    rejects("(SELECT max(c) FROM er__x) AS stolen", "target", /subquer/i);
    rejects("c_a IN (SELECT c FROM entity_records)", "where", /subquer/i);
    rejects("EXISTS (SELECT 1 FROM users)", "where", /subquer/i);
  });

  it("rejects smuggling a relation by closing the wrapper", () => {
    rejects(
      "c_a FROM entity_records --",
      "target",
      /unknown entity: entity_records|syntax error/
    );
    rejects(
      "1 = 1) UNION SELECT secret FROM er__y WHERE (1 = 1",
      "where",
      /unknown entity|subquer|syntax error/
    );
  });

  it("rejects disallowed functions and multi-statement", () => {
    rejects(
      "set_config('role','x',true)",
      "target",
      /function not allowed: set_config/
    );
    rejects("1; DROP TABLE x", "where", /statement|syntax error/);
  });
});

// #660 code-review F3: a set operation's branches (larg/rarg) arrive as bare
// select objects without the SelectStmt wrapper — they must still open their
// own CTE scope and have INTO / locking clauses checked.
describe("parsePortalSql — set-operation branches (#660)", () => {
  it("a WITH inside a UNION branch scopes its CTE to that branch", () => {
    expect(
      rels("SELECT a FROM v UNION (WITH c AS (SELECT 1 AS a) SELECT a FROM c)")
    ).toEqual(["v"]);
    // …but the branch's CTE does not shadow the same name in the other branch.
    expect(
      rels("SELECT a FROM c UNION (WITH c AS (SELECT 1 AS a) SELECT a FROM c)")
    ).toEqual(["c"]);
  });

  it("flags a locking clause on a set-operation branch", () => {
    expect(
      parsePortalSql("SELECT a FROM v UNION ALL (SELECT a FROM v FOR SHARE)")
        .intoOrLocking
    ).toBe(true);
  });

  it("still reports relations in every branch", () => {
    expect(
      rels("SELECT a FROM v UNION SELECT a FROM er__x EXCEPT SELECT a FROM w")
    ).toEqual(["er__x", "v", "w"]);
  });
});

describe("parsePortalSqlExpression — one row at a time (#1370)", () => {
  const refusal = (fragment: string, kind: "target" | "where" = "target") => {
    try {
      parsePortalSqlExpression(fragment, kind);
    } catch (err) {
      return err as ApiError;
    }
    throw new Error(`expected ${fragment} to be refused`);
  };

  it.each([
    ["median(c_amount) AS m", "median"],
    ["var(c_amount) AS v", "var"],
    ["sum(c_amount) AS total", "sum"],
    ["npv(0.1, c_amount ORDER BY c_period) AS n", "npv"],
    ["count(*) AS n", "count"],
    ["percentile(array_agg(c_amount), 0.9) AS p", "array_agg"],
  ])("refuses the aggregate in %s", (fragment, fn) => {
    const e = refusal(fragment);
    expect(e.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(e.details).toEqual({ reason: ROW_SET_FUNCTION, function: fn });
    expect(e.message).toMatch(/one row at a time/);
  });

  it.each([
    "ema(c_close, 0.2) OVER (ORDER BY c_day) AS e",
    "avg(c_close) OVER (ORDER BY c_day ROWS BETWEEN 19 PRECEDING AND CURRENT ROW) AS sma",
    "lag(c_close) OVER (ORDER BY c_day) AS prev",
    "c_amount / sum(c_amount) OVER () AS share",
  ])("refuses the window function in %s", (fragment) => {
    const e = refusal(fragment);
    expect(e.details).toMatchObject({ reason: ROW_SET_FUNCTION });
    expect(e.message).toMatch(/with OVER/);
  });

  it("refuses one in a WHERE fragment too", () => {
    expect(refusal("c_amount > avg(c_amount)", "where").details).toMatchObject({
      reason: ROW_SET_FUNCTION,
      function: "avg",
    });
  });

  it("accepts per-row library functions, including the array forms", () => {
    expect(() =>
      parsePortalSqlExpression(
        "pmt(0.05 / 12, 360, c_loan) AS payment, margin(c_revenue, c_cost) AS m, " +
          "irr(c_flows) AS r, percentile(c_samples, 0.9) AS p, " +
          "period_of(c_day, 'fiscal_quarter') AS q, min(c_a, c_b) AS lower",
        "target"
      )
    ).not.toThrow();
  });
});

describe("parsePortalSqlExpression — commented fragments (#667)", () => {
  it("a projection with a trailing comment still parses against the source row", () => {
    expect(
      parsePortalSqlExpression("c_a * 2 AS x -- note", "target").relations
    ).toEqual(new Set(["__source"]));
  });

  it("a WHERE fragment with a trailing comment still parses", () => {
    expect(
      parsePortalSqlExpression("c_a > 1 -- note", "where").relations
    ).toEqual(new Set(["__source"]));
  });
});

describe("parsePortalSqlExpression — the WHERE fragment stays one AND-ed condition (#669)", () => {
  it.each([
    "c_a > 1",
    "c_a > 1 OR c_b < 2",
    "(c_a > 1) AND (c_b < 2)",
    "c_a IN (1, 2)",
    "c_a > 1 -- trailing note",
  ])("allows %s", (f) => {
    expect(() => parsePortalSqlExpression(f, "where")).not.toThrow();
  });

  it.each([
    // Closes the wrapper's parenthesis and opens an OR branch of its own.
    "c_a > 1) OR (c_b < 2",
    // Closes it and AND-s another condition outside the fragment's own parens.
    "c_a > 1) AND (c_b < 2",
  ])("refuses a fragment that escapes its parentheses: %s", (f) => {
    expect(() => parsePortalSqlExpression(f, "where")).toThrow(
      /single condition/
    );
  });
});

// #671: the keyset-paged source read is `org AND (<fragment>) AND <cursor>`.
describe("assertConjunction — the WHERE is exactly these conjuncts (#671)", () => {
  const where = (frag: string) =>
    parsePortalSql(
      `SELECT * FROM t WHERE "organization_id" = 'o' AND (\n${frag}\n) AND "entity_record_id" > 'r1'`
    );
  const check = (frag: string) =>
    assertConjunction(where(frag), [
      isColumnEquality("organization_id"),
      () => true,
      isColumnComparison("entity_record_id", ">"),
    ]);

  it.each([
    "c_a > 1",
    "c_a > 1 OR c_b < 2",
    "(c_a > 1) AND (c_b < 2)",
    "c_a > 1 AND c_b < 2",
  ])("allows a fragment that stays one conjunct: %s", (f) => {
    expect(() => check(f)).not.toThrow();
  });

  it.each([
    ["an OR-escape", "c_a > 1) OR (c_b < 2"],
    ["an AND-escape", "c_a > 1) AND (c_b < 2"],
    [
      "a fake cursor appended by the fragment",
      `c_a > 1) AND ("entity_record_id" > 'zzz'`,
    ],
  ])("refuses %s", (_label, f) => {
    expect(() => check(f)).toThrow(/single condition/);
  });

  // #1470: with no fragment and no cursor the WHERE is the org filter alone.
  it("allows a WHERE that is exactly one expected conjunct", () => {
    expect(() =>
      assertConjunction(
        parsePortalSql(`SELECT * FROM t WHERE "organization_id" = 'o'`),
        [isColumnEquality("organization_id")]
      )
    ).not.toThrow();
  });

  it("refuses a lone WHERE that isn't the expected conjunct", () => {
    expect(() =>
      assertConjunction(parsePortalSql(`SELECT * FROM t WHERE c_a > 1`), [
        isColumnEquality("organization_id"),
      ])
    ).toThrow(/single condition/);
  });

  it("refuses a missing WHERE", () => {
    expect(() =>
      assertConjunction(parsePortalSql(`SELECT * FROM t`), [
        isColumnEquality("organization_id"),
      ])
    ).toThrow(/single condition/);
  });

  it("refuses a WHERE whose last conjunct isn't the server's cursor", () => {
    expect(() =>
      assertConjunction(
        parsePortalSql(
          `SELECT * FROM t WHERE "organization_id" = 'o' AND (c_a > 1) AND c_b > 2`
        ),
        [
          isColumnEquality("organization_id"),
          () => true,
          isColumnComparison("entity_record_id", ">"),
        ]
      )
    ).toThrow(/single condition/);
  });
});

describe("functionTypeError (#1370)", () => {
  it("gives a library function's signature for its 42883", () => {
    const e = functionTypeError(
      "42883",
      "function margin(text, integer) does not exist"
    );
    expect(e?.message).toBe(
      "wrong argument types for MARGIN: margin(text, integer); it takes MARGIN(revenue, cost). Cast an argument to the type it needs, e.g. amount::numeric."
    );
    expect(e?.details).toEqual({
      reason: "wrong_argument_types",
      function: "MARGIN",
      signature: "MARGIN(revenue, cost)",
    });
  });

  it("names the call alone for a function with no signature", () => {
    const e = functionTypeError(
      "42883",
      "function st_area(text) does not exist"
    );
    expect(e?.message).toMatch(/^wrong argument types: st_area\(text\)\./);
    expect(e?.details).toEqual({
      reason: "wrong_argument_types",
      function: "st_area",
    });
  });

  it("explains a polymorphic function's mismatched values (42804)", () => {
    const e = functionTypeError(
      "42804",
      'arguments declared "anyelement" are not all alike'
    );
    expect(e?.message).toMatch(/must share one type/);
    expect(e?.details).toEqual({ reason: "wrong_argument_types" });
  });

  it.each([
    ["42883", "operator does not exist: text + integer"],
    ["42804", "argument of WHERE must be type boolean, not type integer"],
    ["42P01", 'relation "x" does not exist'],
    [undefined, "function margin(text) does not exist"],
  ])("leaves %s %s alone", (code, message) => {
    expect(functionTypeError(code, message)).toBeNull();
  });
});

describe("executionValueError (#1370)", () => {
  it.each([
    ["22012", "division by zero", "division by zero"],
    ["22008", "timestamp out of range", "a date or time out of range"],
    [
      "22P02",
      'invalid input syntax for type numeric: "SECRET"',
      "text that can't be read as the type it's cast to",
    ],
    [
      "2201E",
      "cannot take logarithm of zero",
      "a value its calculation can't take",
    ],
  ])(
    "says what a %s data exception is, never Postgres's message",
    (code, message, phrase) => {
      const e = executionValueError(code, message);
      expect(e?.message).toBe(
        `the query failed on a value: ${phrase}. Guard the value (NULLIF(divisor, 0), a range check) or cast it.`
      );
      expect(e?.message).not.toContain("SECRET");
      expect(e?.details).toEqual({ reason: "data_error", sqlstate: code });
    }
  );

  it("names a library function given OVER, with its signature", () => {
    const e = executionValueError(
      "42809",
      "OVER specified, but irr is not a window function nor an aggregate function"
    );
    expect(e?.message).toMatch(/^IRR isn't a window or aggregate function/);
    expect(e?.details).toMatchObject({
      reason: "not_a_window_function",
      function: "IRR",
    });
    expect(e?.message).toContain("It takes IRR(");
  });

  it("names any other function given OVER", () => {
    const e = executionValueError(
      "42809",
      "OVER specified, but lower is not a window function nor an aggregate function"
    );
    expect(e?.details).toEqual({
      reason: "not_a_window_function",
      function: "lower",
    });
  });

  it.each([
    ["42809", '"x" is not a table'],
    ["42883", "function foo() does not exist"],
    [undefined, "division by zero"],
  ])("leaves %s %s alone", (code, message) => {
    expect(executionValueError(code, message)).toBeNull();
  });
});

describe("collectPeriodSetKeys (#1370)", () => {
  it("collects each distinct literal key passed to a period function", () => {
    expect(
      collectPeriodSetKeys(
        parsePortalSql(
          `SELECT period_of(d, 'fiscal_quarter'), period_start(d, 'goal', 1),
                  period_end(d, 'fiscal_quarter'), upper('not_a_key')
           FROM t WHERE period_of(d, 'calendar_month') = 'Jan 2027'`
        )
      ).sort()
    ).toEqual(["calendar_month", "fiscal_quarter", "goal"]);
  });

  it("is empty without period functions", () => {
    expect(
      collectPeriodSetKeys(parsePortalSql("SELECT 'goal' FROM t"))
    ).toEqual([]);
  });
});

describe("periodSetError (#1370)", () => {
  it("translates the period functions' unknown key", () => {
    const e = periodSetError(
      "22023",
      "unknown period set: 'campaign'. Known: calendar_month, fiscal_year"
    );
    expect(e?.message).toBe(
      "unknown period set: 'campaign'. Known: calendar_month, fiscal_year"
    );
    expect(e?.details).toEqual({ reason: "unknown_period_set" });
  });

  it("leaves any other 22023 alone", () => {
    expect(periodSetError("22023", "invalid parameter")).toBeNull();
  });
});

describe("parseTransformProjection — whole-source windows (#1417)", () => {
  const refusal = (fragment: string) => {
    try {
      parseTransformProjection(fragment);
    } catch (err) {
      return err as ApiError;
    }
    throw new Error(`expected ${fragment} to be refused`);
  };

  it.each([
    "ema(c_close, 0.2) OVER (ORDER BY c_day) AS e",
    "sum(c_amount) OVER (ORDER BY c_day) AS running",
    "rank() OVER (ORDER BY c_amount DESC) AS r",
    "median(c_amount) OVER (PARTITION BY c_region) AS region_median",
    "count(*) OVER () AS n",
    "c_amount / sum(c_amount) OVER () AS share",
  ])("marks %s whole-source", (fragment) => {
    expect(parseTransformProjection(fragment).wholeSource).toBe(true);
  });

  it("leaves a one-row projection on the paged path", () => {
    const { wholeSource } = parseTransformProjection(
      "pmt(0.05 / 12, 360, c_loan) AS payment, irr(c_flows) AS r, min(c_a, c_b) AS lower"
    );
    expect(wholeSource).toBe(false);
  });

  it("makes a mixed projection whole-source", () => {
    expect(
      parseTransformProjection(
        'c_amount * 2 AS "double", sum(c_amount) OVER (ORDER BY c_day) AS running'
      ).wholeSource
    ).toBe(true);
  });

  it.each([
    ["sum(c_amount) AS total", "sum"],
    ["median(c_amount) AS m", "median"],
    ["count(*) AS n", "count"],
    ["sum(c_amount) OVER () - avg(c_amount) AS gap", "avg"],
  ])("refuses the aggregate without OVER in %s", (fragment, fn) => {
    const e = refusal(fragment);
    expect(e.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(e.details).toEqual({ reason: AGGREGATE_WITHOUT_OVER, function: fn });
    expect(e.message).toMatch(/Add OVER \(PARTITION BY/);
  });

  it("still refuses a relation, a sub-select and an unknown function", () => {
    expect(refusal("(SELECT 1 FROM er__x) AS x").code).toBe(
      ApiCode.PORTAL_SQL_FORBIDDEN
    );
    expect(refusal("pg_sleep(1) OVER () AS x").details).toMatchObject({
      reason: "unknown_function",
    });
  });

  it("leaves parsePortalSqlExpression refusing windows for both kinds", () => {
    for (const kind of ["target", "where"] as const) {
      const fragment =
        kind === "target"
          ? "sum(c_amount) OVER () AS total"
          : "c_amount > sum(c_amount) OVER ()";
      expect(() => parsePortalSqlExpression(fragment, kind)).toThrow(
        /computes over many rows/
      );
    }
  });
});

describe("tiebreakTransformWindows (#1417)", () => {
  const ROWS = "ROWS BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW";

  it("appends the record id to a ROWS frame's ORDER BY", () => {
    expect(
      tiebreakTransformWindows(
        `sum("c_amount") OVER (ORDER BY "c_region" ${ROWS}) AS r`
      )
    ).toBe(
      `sum("c_amount") OVER (ORDER BY "c_region"  , "entity_record_id" ${ROWS}) AS r`
    );
  });

  it("keeps a sort direction and adds an ORDER BY to an unordered ROWS frame", () => {
    expect(
      tiebreakTransformWindows(
        `sum(c_a) over (partition by c_p order by c_r desc nulls last rows unbounded preceding) AS r, ` +
          `sum(c_a) OVER (ROWS UNBOUNDED PRECEDING) AS s`
      )
    ).toBe(
      `sum(c_a) over (partition by c_p order by c_r desc nulls last  , "entity_record_id" rows unbounded preceding) AS r, ` +
        `sum(c_a) OVER ( ORDER BY "entity_record_id" ROWS UNBOUNDED PRECEDING) AS s`
    );
  });

  it("orders row_number, ntile, lag and lead by the record id last", () => {
    expect(
      tiebreakTransformWindows(
        `row_number() OVER (ORDER BY c_r) AS n, lag(c_a) OVER (PARTITION BY c_p) AS l`
      )
    ).toBe(
      `row_number() OVER (ORDER BY c_r , "entity_record_id" ) AS n, ` +
        `lag(c_a) OVER (PARTITION BY c_p ORDER BY "entity_record_id" ) AS l`
    );
  });

  it("leaves peer-aware windows, and one already tiebroken, as written", () => {
    const fragments = [
      `sum(c_a) OVER (ORDER BY c_r) AS r`,
      `rank() OVER (ORDER BY c_r) AS k`,
      `sum(c_a) OVER (ORDER BY c_r RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS g`,
      `sum(c_a) OVER (ORDER BY c_r, "entity_record_id" ${ROWS}) AS t`,
      `sum(c_a) OVER () AS total`,
      `c_a * 2 AS doubled`,
    ];
    for (const f of fragments) expect(tiebreakTransformWindows(f)).toBe(f);
  });

  it("finds the frame past strings, quoted names and comments that say rows", () => {
    const out = tiebreakTransformWindows(
      `sum(c_a) OVER (PARTITION BY "rows" ORDER BY c_r || 'rows) rows' ` +
        `/* rows ( */ ${ROWS}) AS "rows é"`
    );
    expect(out).toBe(
      `sum(c_a) OVER (PARTITION BY "rows" ORDER BY c_r || 'rows) rows' ` +
        `/* rows ( */  , "entity_record_id" ${ROWS}) AS "rows é"`
    );
  });

  it("leaves the rank family alone, even over a ROWS frame", () => {
    for (const f of [
      `rank() OVER (ORDER BY c_r ${ROWS}) AS k`,
      `dense_rank() OVER (ORDER BY c_r) AS k`,
      `percent_rank() OVER (PARTITION BY c_p ORDER BY c_r ${ROWS}) AS k`,
      `cume_dist() OVER (ORDER BY c_r) AS k`,
    ]) {
      expect(tiebreakTransformWindows(f)).toBe(f);
    }
  });

  it("tiebreaks row_number before an explicit RANGE or GROUPS frame", () => {
    expect(
      tiebreakTransformWindows(
        `row_number() OVER (ORDER BY c_r RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS n`
      )
    ).toBe(
      `row_number() OVER (ORDER BY c_r  , "entity_record_id" RANGE BETWEEN UNBOUNDED PRECEDING AND CURRENT ROW) AS n`
    );
    expect(
      tiebreakTransformWindows(
        `ntile(4) OVER (ORDER BY c_r GROUPS UNBOUNDED PRECEDING) AS q`
      )
    ).toBe(
      `ntile(4) OVER (ORDER BY c_r  , "entity_record_id" GROUPS UNBOUNDED PRECEDING) AS q`
    );
  });

  it("tiebreaks an order-sensitive function under the default frame", () => {
    expect(
      tiebreakTransformWindows(`EMA(c_a, 0.2) OVER (ORDER BY c_d) AS e`)
    ).toBe(`EMA(c_a, 0.2) OVER (ORDER BY c_d , "entity_record_id" ) AS e`);
    for (const f of [
      `last_value(c_a) OVER (ORDER BY c_d) AS v`,
      `first_value(c_a) OVER (PARTITION BY c_p ORDER BY c_d) AS v`,
      `nth_value(c_a, 2) OVER (ORDER BY c_d) AS v`,
      `array_agg(c_a) OVER (ORDER BY c_d) AS v`,
      `NPV(0.1, c_a) OVER (ORDER BY c_d) AS v`,
    ]) {
      expect(tiebreakTransformWindows(f)).toContain(
        `c_d , "entity_record_id" )`
      );
    }
  });

  it("leaves frames that treat ties as a unit, and unordered windows, as written", () => {
    for (const f of [
      `EMA(c_a, 0.2) OVER (ORDER BY c_d RANGE BETWEEN 1 PRECEDING AND CURRENT ROW) AS e`,
      `last_value(c_a) OVER (ORDER BY c_d GROUPS BETWEEN 1 PRECEDING AND CURRENT ROW) AS v`,
      `sum(c_a) OVER (ORDER BY c_d ${ROWS} EXCLUDE TIES) AS s`,
      `array_agg(c_a) OVER (PARTITION BY c_p) AS v`,
      `avg(c_a) OVER (ORDER BY c_d GROUPS UNBOUNDED PRECEDING) AS v`,
    ]) {
      expect(tiebreakTransformWindows(f)).toBe(f);
    }
  });

  it("rewrites each window in a projection with several", () => {
    const out = tiebreakTransformWindows(
      `sum(c_a) OVER (ORDER BY c_d ${ROWS}) AS a, ` +
        `avg(c_a) OVER (ORDER BY c_d ROWS 2 PRECEDING) AS b`
    );
    expect(out.match(/"entity_record_id"/g)).toHaveLength(2);
  });
});

// #1419: the shape a map's SQL needs for its tile to run without the view's
// barrier. It must be impossible for any part of it to fail on a row.
describe("rowSafeStatement (#1419)", () => {
  const VIEWS = new Map([
    [
      "parcels",
      new Map([
        ["c_name", "text"],
        ["c_amount", "numeric"],
        ["c_active", "boolean"],
        ["c_sold", "date"],
        ["c_seen", "timestamptz"],
        ["c_payload", "jsonb"],
        ["c_tags", "text[]"],
        ["c_geom", "geometry(Geometry, 4326)"],
      ]),
    ],
  ]);
  const check = (sql: string) =>
    rowSafeStatement(parsePortalSql(sql).statement, VIEWS);

  it.each([
    `SELECT c_geom AS geom FROM parcels`,
    `SELECT * FROM parcels`,
    `SELECT p.* FROM parcels p`,
    `SELECT p."c_geom" AS geom, c_name FROM parcels AS p`,
    `SELECT _q.*, _q."c_geom" AS geom FROM (\nSELECT c_geom, c_name FROM parcels WHERE c_amount > 5\n) _q`,
    `SELECT c_geom FROM parcels WHERE c_name = 'a' AND (c_amount BETWEEN -1.5 AND 2 OR NOT c_active = true)`,
    `SELECT c_geom FROM parcels WHERE c_name IN ('a', 'b') AND c_name <> 'c' AND c_name != 'd'`,
    `SELECT c_geom FROM parcels WHERE c_geom IS NOT NULL AND c_payload IS NULL`,
    `SELECT c_geom FROM parcels WHERE '2026-01-01' <= c_sold AND c_seen < '2026-01-01'`,
    `SELECT c_geom FROM parcels WHERE c_amount NOT IN (1, 2) AND c_amount NOT BETWEEN 3 AND 4`,
    // #1469: a LIKE whose pattern can't fail on a value.
    `SELECT c_geom FROM parcels WHERE c_name LIKE 'a%'`,
    `SELECT c_geom FROM parcels WHERE c_name NOT LIKE '%a_'`,
    `SELECT c_geom FROM parcels WHERE c_name ILIKE '%a%'`,
    `SELECT c_geom FROM parcels WHERE c_name NOT ILIKE 'a\\\\'`,
    `SELECT c_geom FROM parcels WHERE c_name ~~* 'a' AND c_name !~~ ''`,
    `SELECT c_geom FROM parcels WHERE c_name LIKE 'a%' OR (c_amount > 1 AND NOT c_name ILIKE 'b')`,
  ])("passes %s", (sql) => {
    expect(check(sql)?.views).toEqual(["parcels"]);
    expect(check(sql)?.spatial).toBe(false);
  });

  it.each([
    [
      "a function in the output",
      `SELECT ST_Centroid(c_geom) AS geom FROM parcels`,
    ],
    [
      "arithmetic in the output",
      `SELECT c_geom, 1 / c_amount AS r FROM parcels`,
    ],
    ["a cast in the output", `SELECT c_geom, c_name::int FROM parcels`],
    [
      "a function in the filter",
      `SELECT c_geom FROM parcels WHERE upper(c_name) = 'A'`,
    ],
    [
      "arithmetic in the filter",
      `SELECT c_geom FROM parcels WHERE 1 / c_amount > 0`,
    ],
    [
      "a cast in the filter",
      `SELECT c_geom FROM parcels WHERE c_name::int > 0`,
    ],
    [
      "a cast constant",
      `SELECT c_geom FROM parcels WHERE c_sold > '2026-01-01'::date`,
    ],
    [
      "a LIKE ending in a lone escape",
      `SELECT c_geom FROM parcels WHERE c_name LIKE 'a\\'`,
    ],
    [
      "an ILIKE ending in an escaped backslash and a lone escape",
      `SELECT c_geom FROM parcels WHERE c_name ILIKE 'a\\\\\\'`,
    ],
    [
      "a LIKE with an ESCAPE clause",
      `SELECT c_geom FROM parcels WHERE c_name LIKE 'a!%' ESCAPE '!'`,
    ],
    [
      "a LIKE with the pattern on the left",
      `SELECT c_geom FROM parcels WHERE 'abc' LIKE c_name`,
    ],
    [
      "a LIKE with a column as the pattern",
      `SELECT c_geom FROM parcels WHERE c_name LIKE c_name`,
    ],
    [
      "a LIKE with a cast pattern",
      `SELECT c_geom FROM parcels WHERE c_name LIKE 'a%'::text`,
    ],
    [
      "a LIKE with a NULL pattern",
      `SELECT c_geom FROM parcels WHERE c_name LIKE NULL`,
    ],
    [
      "a LIKE on a number column",
      `SELECT c_geom FROM parcels WHERE c_amount LIKE '1%'`,
    ],
    ["SIMILAR TO", `SELECT c_geom FROM parcels WHERE c_name SIMILAR TO 'a%'`],
    ["a regular expression", `SELECT c_geom FROM parcels WHERE c_name ~ 'a'`],
    [
      "a column against a column",
      `SELECT c_geom FROM parcels WHERE c_geom = c_name`,
    ],
    [
      "a column in an IN list",
      `SELECT c_geom FROM parcels WHERE c_name IN ('a', c_name)`,
    ],
    [
      "a column as a BETWEEN bound",
      `SELECT c_geom FROM parcels WHERE c_amount BETWEEN 1 AND c_amount`,
    ],
    ["a JSON comparison", `SELECT c_geom FROM parcels WHERE c_payload = '{}'`],
    ["an array comparison", `SELECT c_geom FROM parcels WHERE c_tags = '{a}'`],
    ["= ANY", `SELECT c_geom FROM parcels WHERE c_name = ANY('{a}')`],
    [
      "a geometry comparison",
      `SELECT c_geom FROM parcels WHERE c_geom = 'POINT(1 1)'`,
    ],
    [
      "a row comparison",
      `SELECT c_geom FROM parcels WHERE (c_name, c_amount) = ('a', 1)`,
    ],
    ["a whole-row reference", `SELECT parcels FROM parcels`],
    [
      "a whole-row function call by name",
      `SELECT c_geom FROM parcels p WHERE p.text = 'a'`,
    ],
    ["a JSON path", `SELECT c_geom FROM parcels WHERE c_payload->>'a' = 'b'`],
    [
      "a CASE",
      `SELECT CASE WHEN c_active THEN c_geom END AS geom FROM parcels`,
    ],
    [
      "a join",
      `SELECT a.c_geom FROM parcels a JOIN parcels b ON a.c_name = b.c_name`,
    ],
    ["two sources", `SELECT a.c_geom FROM parcels a, parcels b`],
    [
      "a sub-select in the filter",
      `SELECT c_geom FROM parcels WHERE c_name IN (SELECT c_name FROM parcels)`,
    ],
    [
      "a sub-select in the output",
      `SELECT (SELECT c_geom FROM parcels) AS geom FROM parcels`,
    ],
    [
      "an unsafe inner query",
      `SELECT q.c_geom FROM (SELECT c_geom, 1 / c_amount AS r FROM parcels) q`,
    ],
    ["a CTE", `WITH q AS (SELECT * FROM parcels) SELECT * FROM q`],
    [
      "a set operation",
      `SELECT c_geom FROM parcels UNION ALL SELECT c_geom FROM parcels`,
    ],
    ["DISTINCT", `SELECT DISTINCT c_geom FROM parcels`],
    ["GROUP BY", `SELECT c_geom FROM parcels GROUP BY c_geom`],
    ["HAVING", `SELECT c_geom FROM parcels GROUP BY c_geom HAVING 1 = 1`],
    ["ORDER BY", `SELECT c_geom FROM parcels ORDER BY 1 / c_amount`],
    ["LIMIT", `SELECT c_geom FROM parcels LIMIT 10`],
    ["OFFSET", `SELECT c_geom FROM parcels OFFSET 1`],
    ["a sampled source", `SELECT c_geom FROM parcels TABLESAMPLE system(1)`],
    ["renamed source columns", `SELECT c_name FROM parcels p(c_geom, c_name)`],
    ["VALUES", `VALUES (1)`],
    ["a column the view doesn't have", `SELECT c_other FROM parcels`],
    ["another source's name", `SELECT q.c_geom FROM parcels p`],
    [
      "an output name used twice",
      `SELECT c_geom AS geom, c_name AS geom FROM parcels`,
    ],
    ["a view this session doesn't filter", `SELECT c_geom FROM other`],
    ["a qualified view", `SELECT c_geom FROM public.parcels`],
    [
      "a qualified operator",
      `SELECT c_geom FROM parcels WHERE c_name OPERATOR(pg_catalog.=) 'a'`,
    ],
  ])("refuses %s", (_label, sql) => {
    expect(check(sql)).toBeNull();
  });

  it("follows a renamed column to its real type, so text can't pass as geometry", () => {
    expect(
      check(
        `SELECT q.* FROM (SELECT c_name AS geom FROM parcels) q`
      )!.columns.get("geom")
    ).toBe("text");
    expect(
      check(
        `SELECT q.* FROM (SELECT c_geom AS geom FROM parcels) q`
      )!.columns.get("geom")
    ).toBe("geometry(Geometry, 4326)");
  });
});

// #1470: a join of two session views on one spatial condition, and spatial
// conditions in a WHERE, checked part by part like the single-view form.
describe("rowSafeStatement: the join form and spatial conditions (#1470)", () => {
  const VIEWS = new Map([
    [
      "parcels",
      new Map([
        ["c_name", "text"],
        ["c_amount", "numeric"],
        ["c_geom", "geometry(Geometry, 4326)"],
      ]),
    ],
    [
      "zones",
      new Map([
        ["c_name", "text"],
        ["c_zone", "text"],
        ["c_area", "geometry(MultiPolygon,4326)"],
        ["c_web", "geometry(Point, 3857)"],
      ]),
    ],
  ]);
  const check = (sql: string) =>
    rowSafeStatement(parsePortalSql(sql).statement, VIEWS);
  const JOIN = `FROM parcels p JOIN zones z ON ST_Intersects(p.c_geom, z.c_area)`;

  it.each([
    ["an ST_Intersects join", `SELECT p.c_name, z.c_zone ${JOIN}`],
    [
      "a LEFT JOIN on ST_Contains",
      `SELECT p.c_name FROM parcels p LEFT JOIN zones z ON ST_Contains(z.c_area, p.c_geom)`,
    ],
    [
      "an ST_Within join",
      `SELECT p.c_name FROM parcels p INNER JOIN zones z ON st_within(p.c_geom, z.c_area)`,
    ],
    [
      "an ST_DWithin join with an integer distance",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_DWithin(p.c_geom, z.c_area, 100)`,
    ],
    [
      "an ST_DWithin join with a decimal distance",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_DWithin(p.c_geom, z.c_area, 0.5)`,
    ],
    [
      "a bounding-box join",
      `SELECT p.c_name FROM parcels p JOIN zones z ON p.c_geom && z.c_area`,
    ],
    ["a bare column only one side has", `SELECT c_zone, c_amount ${JOIN}`],
    ["every column of one side", `SELECT p.*, z.c_zone ${JOIN}`],
    [
      "a count per group, in count order",
      `SELECT z.c_zone, count(*) ${JOIN} GROUP BY z.c_zone ORDER BY count(*) DESC`,
    ],
    [
      "an order by an output column",
      `SELECT z.c_zone AS zone, p.c_name ${JOIN} ORDER BY zone, c_name`,
    ],
    [
      "row-safe conditions on each side",
      `SELECT p.c_name ${JOIN} WHERE p.c_amount > 5 AND z.c_zone LIKE 'a%'`,
    ],
    [
      "a spatial condition in the WHERE",
      `SELECT p.c_name ${JOIN} WHERE ST_Within(p.c_geom, ST_MakeEnvelope(-180, -90, 180, 90, 4326))`,
    ],
  ])("passes %s", (_label, sql) => {
    const safe = check(sql);
    expect(safe?.views).toEqual(["parcels", "zones"]);
    expect(safe?.spatial).toBe(true);
  });

  it("reads one view once when it joins itself under two names", () => {
    const safe = check(
      `SELECT a.c_name, b.c_name AS other FROM parcels a JOIN parcels b ON ST_Intersects(a.c_geom, b.c_geom)`
    );
    expect(safe?.views).toEqual(["parcels"]);
    expect(safe?.columns.get("other")).toBe("text");
  });

  it("types a count as bigint", () => {
    expect(
      check(`SELECT z.c_zone, count(*) ${JOIN} GROUP BY z.c_zone`)?.columns.get(
        "count"
      )
    ).toBe("bigint");
  });

  it.each([
    [
      "an envelope",
      `ST_Intersects(c_geom, ST_MakeEnvelope(-1, -1.5, 1, 1.5, 4326))`,
    ],
    [
      "a point",
      `ST_DWithin(c_geom, ST_SetSRID(ST_MakePoint(1.5, -2), 4326), 1000)`,
    ],
    ["a bounding box", `c_geom && ST_MakeEnvelope(0, 0, 1, 1, 4326)`],
  ])("passes one view with a spatial condition against %s", (_label, cond) => {
    const safe = check(`SELECT c_name FROM parcels WHERE ${cond}`);
    expect(safe?.views).toEqual(["parcels"]);
    expect(safe?.spatial).toBe(true);
  });

  // #1470: only a constant shape whose kind and coordinates are known from
  // the statement itself lets the views run without their barriers. A shape
  // written as text is still valid SQL; it just keeps them.
  it.each([
    [
      "an EWKT shape",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_geom, 'SRID=4326;POINT(1 1)'::geometry)`,
    ],
    [
      "a shape from text",
      `SELECT c_name FROM parcels WHERE ST_Contains(ST_GeomFromText('POLYGON((0 0,1 0,1 1,0 0))', 4326), c_geom)`,
    ],
    [
      "a shape from text with coordinates past any number",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_geom, ST_GeomFromText('POINT(1e999 0)', 4326))`,
    ],
    [
      "a shape from text in a join's WHERE",
      `SELECT p.c_name ${JOIN} WHERE ST_Intersects(p.c_geom, ST_GeomFromText('POINT(1 1)', 4326))`,
    ],
    [
      "an EWKT shape in a join's WHERE",
      `SELECT p.c_name ${JOIN} WHERE ST_Intersects(z.c_area, 'SRID=4326;POINT(1 1)'::geometry)`,
    ],
    [
      "a point past any number",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_geom, ST_SetSRID(ST_MakePoint(1e999, 0), 4326))`,
    ],
    [
      "an envelope past any number",
      `SELECT c_name FROM parcels WHERE c_geom && ST_MakeEnvelope(0, 0, 1e999, 1, 4326)`,
    ],
  ])("keeps the barrier for a constant shape that is %s", (_label, query) => {
    expect(check(query)).toBeNull();
  });

  it("passes a join's WHERE against a point or an envelope", () => {
    expect(
      check(
        `SELECT p.c_name ${JOIN} WHERE ST_DWithin(p.c_geom, ST_SetSRID(ST_MakePoint(1, 1), 4326), 0.5) AND z.c_area && ST_MakeEnvelope(0, 0, 1, 1, 4326)`
      )?.views
    ).toEqual(["parcels", "zones"]);
  });

  it("passes a count and an order by an output column on one view", () => {
    expect(
      check(`SELECT count(*) FROM parcels WHERE c_amount > 1`)?.views
    ).toEqual(["parcels"]);
    expect(
      check(`SELECT c_name FROM parcels ORDER BY c_name DESC`)?.views
    ).toEqual(["parcels"]);
  });

  it.each([
    [
      "two sources with the condition in the WHERE",
      `SELECT p.c_name FROM parcels p, zones z WHERE ST_Intersects(p.c_geom, z.c_area)`,
    ],
    [
      "a RIGHT JOIN",
      `SELECT p.c_name FROM parcels p RIGHT JOIN zones z ON ST_Intersects(p.c_geom, z.c_area)`,
    ],
    [
      "a FULL JOIN",
      `SELECT p.c_name FROM parcels p FULL JOIN zones z ON ST_Intersects(p.c_geom, z.c_area)`,
    ],
    ["a NATURAL JOIN", `SELECT c_zone FROM parcels NATURAL JOIN zones`],
    ["a join USING", `SELECT c_zone FROM parcels JOIN zones USING (c_name)`],
    [
      "a third view",
      `SELECT p.c_name ${JOIN} JOIN parcels q ON ST_Intersects(q.c_geom, z.c_area)`,
    ],
    [
      "two conditions in the join",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_Intersects(p.c_geom, z.c_area) AND p.c_amount > 1`,
    ],
    [
      "a join on text",
      `SELECT p.c_name FROM parcels p JOIN zones z ON p.c_name = z.c_name`,
    ],
    [
      "a join condition on one side only",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_Intersects(p.c_geom, p.c_geom)`,
    ],
    ["a name both sides have, unqualified", `SELECT c_name ${JOIN}`],
    ["a name no side has", `SELECT q.c_name ${JOIN}`],
    [
      "one view twice under one name",
      `SELECT c_amount FROM parcels JOIN parcels ON ST_Intersects(c_geom, c_geom)`,
    ],
    [
      "a named join",
      `SELECT j.c_zone FROM (parcels p JOIN zones z ON ST_Intersects(p.c_geom, z.c_area)) j`,
    ],
    [
      "a sub-select side",
      `SELECT p.c_name FROM parcels p JOIN (SELECT c_area FROM zones) z ON ST_Intersects(p.c_geom, z.c_area)`,
    ],
    [
      "a LATERAL side",
      `SELECT p.c_name FROM parcels p JOIN LATERAL (SELECT c_area FROM zones) z ON ST_Intersects(p.c_geom, z.c_area)`,
    ],
    [
      "a shape in another reference system",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_Intersects(p.c_geom, z.c_web)`,
    ],
    [
      "a text column as a shape",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_Intersects(p.c_geom, z.c_zone)`,
    ],
    [
      "an EWKT shape in another reference system",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_geom, 'SRID=3857;POINT(1 1)'::geometry)`,
    ],
    [
      "a shape with no reference system",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_geom, 'POINT(1 1)'::geometry)`,
    ],
    [
      "a shape from text with no reference system",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_geom, ST_GeomFromText('POINT(1 1)'))`,
    ],
    [
      "an envelope in another reference system",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_geom, ST_MakeEnvelope(0, 0, 1, 1, 3857))`,
    ],
    [
      "a point built from a column",
      `SELECT c_name FROM parcels WHERE ST_DWithin(c_geom, ST_SetSRID(ST_MakePoint(c_amount, 0), 4326), 1)`,
    ],
    [
      "a negative distance",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_DWithin(p.c_geom, z.c_area, -1)`,
    ],
    [
      "a text distance",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_DWithin(p.c_geom, z.c_area, '10')`,
    ],
    [
      "a cast distance",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_DWithin(p.c_geom, z.c_area, 10::float)`,
    ],
    [
      "a column distance",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_DWithin(p.c_geom, z.c_area, p.c_amount)`,
    ],
    [
      "a distance on a spheroid",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_DWithin(p.c_geom, z.c_area, 10, true)`,
    ],
    [
      "a qualified spatial function",
      `SELECT p.c_name FROM parcels p JOIN zones z ON public.ST_Intersects(p.c_geom, z.c_area)`,
    ],
    [
      "another spatial function",
      `SELECT p.c_name FROM parcels p JOIN zones z ON ST_Touches(p.c_geom, z.c_area)`,
    ],
    [
      "a counted column",
      `SELECT z.c_zone, count(p.c_name) ${JOIN} GROUP BY z.c_zone`,
    ],
    [
      "a distinct count",
      `SELECT z.c_zone, count(DISTINCT p.c_name) ${JOIN} GROUP BY z.c_zone`,
    ],
    [
      "a filtered count",
      `SELECT z.c_zone, count(*) FILTER (WHERE p.c_amount > 1) ${JOIN} GROUP BY z.c_zone`,
    ],
    ["a sum", `SELECT z.c_zone, sum(p.c_amount) ${JOIN} GROUP BY z.c_zone`],
    [
      "a group by an expression",
      `SELECT count(*) ${JOIN} GROUP BY upper(z.c_zone)`,
    ],
    [
      "HAVING",
      `SELECT z.c_zone, count(*) ${JOIN} GROUP BY z.c_zone HAVING count(*) > 1`,
    ],
    [
      "an order by an expression",
      `SELECT z.c_zone ${JOIN} ORDER BY ST_Area(z.c_area)`,
    ],
    ["a LIMIT", `SELECT z.c_zone ${JOIN} LIMIT 5`],
    [
      "a spatial function in the output",
      `SELECT ST_Area(z.c_area) AS a ${JOIN}`,
    ],
    [
      "an unsafe condition on a side",
      `SELECT p.c_name ${JOIN} WHERE 1 / p.c_amount > 0`,
    ],
    [
      "a spatial condition on a text column",
      `SELECT c_name FROM parcels WHERE ST_Intersects(c_name, ST_MakeEnvelope(0, 0, 1, 1, 4326))`,
    ],
  ])("refuses %s", (_label, sql) => {
    expect(check(sql)).toBeNull();
  });
});

describe("isWellFormedLikePattern (#1469)", () => {
  it.each(["", "a%", "a\\\\", "\\%", "\\\\\\\\"])("accepts %j", (pattern) => {
    expect(isWellFormedLikePattern(pattern)).toBe(true);
  });

  it.each(["\\", "a\\", "a\\\\\\", "%_\\"])("refuses %j", (pattern) => {
    expect(isWellFormedLikePattern(pattern)).toBe(false);
  });
});
