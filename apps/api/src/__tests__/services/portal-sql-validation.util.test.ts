/**
 * Unit tests for `validatePortalSql` (Phase 3 slice 0).
 *
 * Covers the three deny-list stages — comment stripping, multi-statement
 * detection, reserved-verb / system-catalog regex — plus the AST-driven
 * `needsImplicitLimit` flag.
 */

import { describe, it, expect } from "@jest/globals";

import {
  fenceSql,
  PORTAL_SQL_ALLOWED_FUNCTIONS,
  RESERVED_VERBS,
  reservedVerbIn,
  validatePortalSql,
  sqlIdentifierTokens,
} from "../../services/portal-sql-validation.util.js";
import { ApiCode } from "../../constants/api-codes.constants.js";

function expectForbidden(sql: string, fragment: string): void {
  try {
    validatePortalSql(sql);
    throw new Error("expected validatePortalSql to throw");
  } catch (err) {
    const e = err as { code?: string; message?: string };
    expect(e.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(e.message?.toLowerCase()).toContain(fragment.toLowerCase());
  }
}

describe("validatePortalSql", () => {
  // ── needsImplicitLimit flag ────────────────────────────────────

  it("flags a bare SELECT for implicit-LIMIT wrapping", () => {
    const { needsImplicitLimit } = validatePortalSql("SELECT 1");
    expect(needsImplicitLimit).toBe(true);
  });

  it("passes through queries with an explicit LIMIT", () => {
    const { needsImplicitLimit } = validatePortalSql(
      "SELECT * FROM contacts LIMIT 10"
    );
    expect(needsImplicitLimit).toBe(false);
  });

  it("passes through queries with a top-level aggregation", () => {
    const { needsImplicitLimit } = validatePortalSql(
      "SELECT COUNT(*) FROM contacts"
    );
    expect(needsImplicitLimit).toBe(false);
  });

  it("passes through GROUP BY + COUNT", () => {
    const { needsImplicitLimit } = validatePortalSql(
      "SELECT name, COUNT(*) FROM contacts GROUP BY name"
    );
    expect(needsImplicitLimit).toBe(false);
  });

  // ── Reserved verbs ─────────────────────────────────────────────

  it("rejects every DML verb", () => {
    expectForbidden("INSERT INTO contacts (id) VALUES (1)", "INSERT");
    expectForbidden("UPDATE contacts SET a = 1", "UPDATE");
    expectForbidden("DELETE FROM contacts", "DELETE");
    expectForbidden("MERGE INTO contacts USING x ON 1=1", "MERGE");
    expectForbidden("TRUNCATE contacts", "TRUNCATE");
  });

  it("rejects every DDL verb", () => {
    expectForbidden("CREATE TABLE x (a int)", "CREATE");
    expectForbidden("ALTER TABLE contacts ADD COLUMN x text", "ALTER");
    expectForbidden("DROP TABLE contacts", "DROP");
    expectForbidden("GRANT SELECT ON contacts TO public", "GRANT");
    expectForbidden("REVOKE SELECT ON contacts FROM public", "REVOKE");
  });

  it("rejects side-effect verbs", () => {
    expectForbidden("COPY contacts FROM STDIN", "COPY");
    expectForbidden("LISTEN channel", "LISTEN");
    expectForbidden("NOTIFY channel", "NOTIFY");
    expectForbidden("CALL my_proc()", "CALL");
    expectForbidden("DO $$ BEGIN END $$", "DO");
  });

  it("rejects SET / RESET (would change transaction mode)", () => {
    expectForbidden("SET search_path TO public", "SET");
  });

  // ── System catalogs / side-effect functions ────────────────────

  it("rejects pg_catalog access", () => {
    expectForbidden(
      "SELECT * FROM pg_catalog.pg_tables",
      "system catalog access"
    );
  });

  it("rejects pg_* function calls", () => {
    expectForbidden("SELECT pg_sleep(1)", "side-effect function");
  });

  // ── Multi-statement ────────────────────────────────────────────

  it("rejects multi-statement input", () => {
    expectForbidden("SELECT 1; DELETE FROM contacts", "multi-statement input");
  });

  // ── Comment handling ───────────────────────────────────────────

  it("strips line comments before the deny-list scan", () => {
    // The literal `DELETE FROM x` inside a `--` comment must not trip
    // the reserved-verb rule.
    const result = validatePortalSql("-- DELETE FROM contacts\nSELECT 1");
    expect(result.needsImplicitLimit).toBe(true);
  });

  it("strips block comments before the deny-list scan", () => {
    const result = validatePortalSql("/* DELETE FROM contacts */ SELECT 1");
    expect(result.needsImplicitLimit).toBe(true);
  });

  it("does not deny-list a reserved verb inside a string literal", () => {
    const result = validatePortalSql("SELECT 'DELETE FROM x'");
    expect(result.needsImplicitLimit).toBe(true);
  });

  it("does not flag a semicolon inside a string literal as multi-statement", () => {
    // The validator must accept this without throwing — the `;` and
    // `DROP TABLE x` are both inside a string literal.
    const result = validatePortalSql(
      "SELECT '; DROP TABLE x' AS foo FROM contacts"
    );
    // FROM contacts with no LIMIT and no top-level aggregation → wrap.
    expect(result.needsImplicitLimit).toBe(true);
  });

  it("rejects unbalanced block comments", () => {
    expectForbidden("/* SELECT 1", "unbalanced comment");
  });

  it("rejects unbalanced string literals (treated as multi-statement)", () => {
    expectForbidden("SELECT 'unterminated", "unbalanced string literal");
  });
});

// ── #660: the AST gate (libpg-query) — statements, qualification, functions ──
describe("validatePortalSql — #660 AST gate", () => {
  const passes = (sql: string) =>
    expect(() => validatePortalSql(sql)).not.toThrow();

  it("rejects a quoted schema-qualified catalog relation (the reproduced bypass)", () => {
    expectForbidden(
      'SELECT count(*) FROM "pg_catalog"."pg_roles"',
      "schema-qualified relation not allowed: pg_catalog.pg_roles"
    );
    expectForbidden(
      'SELECT * FROM "public"."entity_records"',
      "schema-qualified relation not allowed: public.entity_records"
    );
  });

  it("rejects set_config — it could disable the statement timeout or switch role (reproduced)", () => {
    expectForbidden(
      "SELECT set_config('statement_timeout','0',true)",
      "function not allowed: set_config"
    );
    expectForbidden(
      "SELECT 1 WHERE set_config('role','portalai',true) IS NOT NULL",
      "function not allowed: set_config"
    );
  });

  it("rejects every non-SELECT statement the regex pre-filter might miss", () => {
    // Quoted / unusual spellings the verb regex can't see; the AST can.
    expectForbidden(
      "SELECT * INTO new_t FROM contacts",
      "SELECT INTO / FOR UPDATE not allowed"
    );
    // FOR UPDATE is also caught earlier by the verb pre-filter (UPDATE).
    expectForbidden("SELECT * FROM contacts FOR UPDATE", "UPDATE");
    expectForbidden(
      "SELECT * FROM contacts FOR SHARE",
      "SELECT INTO / FOR UPDATE not allowed"
    );
    // A bare VALUES list parses as a SelectStmt with valuesLists — harmless, allowed.
    expect(() => validatePortalSql("VALUES (1), (2)")).not.toThrow();
  });

  it("rejects functions outside the allowlist, wherever they appear", () => {
    for (const [sql, fn] of [
      // Everything the old regex pre-filter misses (unquoted pg_*/lo_*/dblink/
      // query_to_* are still caught earlier by it, with its own message).
      ["SELECT current_setting('role')", "current_setting"],
      ['SELECT "pg_sleep"(1)', "pg_sleep"],
      ["SELECT nextval('s')", "nextval"],
      ["SELECT postgis_full_version()", "postgis_full_version"],
      ["SELECT txid_current()", "txid_current"],
      [
        "SELECT x FROM contacts WHERE x IN (SELECT inet_server_addr()::text)",
        "inet_server_addr",
      ],
    ] as const) {
      expectForbidden(sql, `function not allowed: ${fn}`);
    }
  });

  it("rejects every schema-qualified function", () => {
    expectForbidden(
      "SELECT public.lower('A')",
      "schema-qualified function not allowed: public.lower"
    );
    expectForbidden(
      "SELECT \"pg_catalog\".\"set_config\"('a','b',true)",
      "schema-qualified function not allowed: pg_catalog.set_config"
    );
  });

  it("allows ordinary analytics SQL: aggregates, windows, math/text/date, JSON, PostGIS st_*", () => {
    passes(
      "SELECT region, count(*), avg(amount), percentile_cont(0.5) WITHIN GROUP (ORDER BY amount), " +
        "stddev_samp(amount), row_number() OVER (ORDER BY region), round(sqrt(abs(sum(amount)))), " +
        "date_trunc('month', max(created_at)), lower(max(name)), coalesce(max(note), '') " +
        "FROM deals GROUP BY region"
    );
    passes(
      "SELECT st_area(geom), st_asgeojson(st_centroid(geom)) FROM parcels"
    );
    passes("SELECT jsonb_extract_path_text(payload, 'status') FROM events");
    passes("SELECT * FROM generate_series(1, 3) g");
    // #1370: the platform's table functions.
    passes("SELECT * FROM amortization_schedule(200000, 0.06, 360)");
    passes(
      "SELECT period, book_value FROM depreciation_schedule(50000, 5000, 5, 'ddb') d"
    );
  });
});

// #660 code-review F1: Postgres's grammar rewrites SQL-standard syntax into
// pg_catalog-qualified calls (EXTRACT → pg_catalog.extract, trim(both FROM …) →
// pg_catalog.btrim, AT TIME ZONE → pg_catalog.timezone, SIMILAR TO →
// pg_catalog.similar_to_escape, …). Those are ordinary SQL, not a user
// qualifying a function, and must pass.
describe("validatePortalSql — #660 SQL-standard syntax forms", () => {
  it.each([
    "SELECT EXTRACT(year FROM created_at) FROM deals",
    "SELECT substring(name FROM 2 FOR 3) FROM contacts",
    "SELECT substring(name SIMILAR 'a%' ESCAPE '#') FROM contacts",
    "SELECT position('a' IN name) FROM contacts",
    "SELECT trim(both FROM name), trim(leading 'x' FROM name) FROM contacts",
    "SELECT created_at AT TIME ZONE 'UTC' FROM deals",
    "SELECT overlay(name placing 'z' FROM 2) FROM contacts",
    "SELECT * FROM contacts WHERE name SIMILAR TO 'a%'",
    "SELECT normalize(name), name IS NORMALIZED FROM contacts",
  ])("allows %s", (sql) => {
    expect(() => validatePortalSql(sql)).not.toThrow();
  });

  it("still rejects a user-written qualified call of a non-grammar function", () => {
    expectForbidden(
      'SELECT "pg_catalog"."pg_sleep"(1)',
      "schema-qualified function not allowed: pg_catalog.pg_sleep"
    );
  });
});

// #660 security-review Vuln 1: the `st_*` family rule admitted PostGIS functions
// that take a table name as text and read that table with the API role's
// privileges (bypassing the relation gate), plus the postgis_topology st_*
// functions. PostGIS is now an explicit allowlist of pure geometry functions.
describe("validatePortalSql — #660 explicit PostGIS allowlist", () => {
  it.each([
    ["SELECT st_findextent('public','er__x','c_geom')", "st_findextent"],
    ["SELECT st_findextent('er__x','c_geom')", "st_findextent"],
    [
      "SELECT st_estimatedextent('public','er__x','c_geom')",
      "st_estimatedextent",
    ],
    ["SELECT st_getfacegeometry('topo', 1)", "st_getfacegeometry"],
    ["SELECT st_getfaceedges('topo', 1)", "st_getfaceedges"],
    ["SELECT st_addisonode('topo', 0, 'POINT(0 0)')", "st_addisonode"],
    ["SELECT st_remedgemodface('topo', 1)", "st_remedgemodface"],
    ["SELECT st_createtopogeo('topo', 'POINT(0 0)')", "st_createtopogeo"],
  ])("rejects %s", (sql, fn) => {
    expectForbidden(sql, `function not allowed: ${fn}`);
  });

  it("allows every PostGIS function the GIS prompts, tools and pipelines use", () => {
    const used = [
      "st_setsrid",
      "st_geomfromgeojson",
      "st_multi",
      "st_makepoint",
      "st_area",
      "st_asgeojson",
      "st_transform",
      "st_tileenvelope",
      "st_makevalid",
      "st_length",
      "st_intersects",
      "st_geometrytype",
      "st_buffer",
      "st_srid",
      "st_makeenvelope",
      "st_isvalid",
      "st_geomfromewkb",
      "st_centroid",
      "st_ymin",
      "st_ymax",
      "st_xmin",
      "st_xmax",
      "st_snaptogrid",
      "st_simplifypreservetopology",
      "st_geomfromtext",
      "st_extent",
      "st_expand",
      "st_dwithin",
      "st_distance",
      "st_contains",
      "st_asmvt",
    ];
    for (const fn of used) {
      expect(() =>
        validatePortalSql(`SELECT ${fn}(geom) FROM parcels`)
      ).not.toThrow();
    }
  });
});

describe("fenceSql (#667)", () => {
  it("puts validated SQL on its own lines, so a wrapper's text can't share a line with it", () => {
    expect(fenceSql("SELECT 1")).toBe("\nSELECT 1\n");
  });

  it("validatePortalSql returns the text the callers must execute: comment-free", () => {
    const { cleaned } = validatePortalSql(
      "SELECT 1 AS one /* inline */ -- trailing"
    );
    expect(cleaned).not.toMatch(/inline|trailing/);
  });
});

describe("sqlIdentifierTokens (#1248)", () => {
  it("collects bare (folded) and quoted identifiers", () => {
    const tokens = sqlIdentifierTokens(
      `SELECT "c_Name", C_AMOUNT FROM deals WHERE c_region = 'west'`
    );
    expect(tokens.has("c_Name")).toBe(true);
    expect(tokens.has("c_amount")).toBe(true);
    expect(tokens.has("c_region")).toBe(true);
    expect(tokens.has("deals")).toBe(true);
  });

  it("ignores comments and string literals", () => {
    const tokens = sqlIdentifierTokens(
      `SELECT c_name -- c_secret\nFROM deals /* c_hidden */ WHERE c_name = 'c_literal'`
    );
    expect(tokens.has("c_secret")).toBe(false);
    expect(tokens.has("c_hidden")).toBe(false);
    expect(tokens.has("c_literal")).toBe(false);
  });
});

describe("validatePortalSql: function calls (#1370)", () => {
  const refusal = (sql: string) => {
    try {
      validatePortalSql(sql);
    } catch (err) {
      return err as {
        code?: string;
        message?: string;
        details?: Record<string, unknown>;
      };
    }
    throw new Error(`expected ${sql} to be refused`);
  };

  it("refuses a library function with the wrong argument count, with its signature", () => {
    const e = refusal("SELECT PMT(0.05, 360) AS p");
    expect(e.code).toBe(ApiCode.PORTAL_SQL_FORBIDDEN);
    expect(e.message).toBe(
      "PMT takes 3 to 5 arguments, got 2: PMT(rate, nper, pv, [fv], [type])."
    );
    expect(e.details).toEqual({
      reason: "wrong_arity",
      function: "PMT",
      signature: "PMT(rate, nper, pv, [fv], [type])",
    });
  });

  it("words an exact or open-ended arity", () => {
    expect(refusal("SELECT margin(1) AS m").message).toBe(
      "MARGIN takes 2 arguments, got 1: MARGIN(revenue, cost)."
    );
    expect(refusal("SELECT ifs(true) AS m").message).toMatch(
      /^IFS takes at least 2 arguments, got 1: IFS\(/
    );
  });

  it("refuses an unknown function with its reason", () => {
    const e = refusal("SELECT foo(1)");
    expect(e.message).toBe("function not allowed: foo");
    expect(e.details).toEqual({ reason: "unknown_function", function: "foo" });
  });

  it("refuses a schema-qualified call with its reason", () => {
    const e = refusal("SELECT platform.margin(1, 2)");
    expect(e.message).toBe(
      "schema-qualified function not allowed: platform.margin"
    );
    expect(e.details).toEqual({
      reason: "schema_qualified_function",
      function: "platform.margin",
    });
  });

  it.each([
    "SELECT min(amount) FROM deals",
    "SELECT min(a, b, c) FROM deals",
    "SELECT irr(amount ORDER BY period) FROM deals",
    "SELECT irr(ARRAY[-100, 60, 60], 0.1)",
    "SELECT count(*) FROM deals",
    "SELECT trim(name), trim(both 'x' from name) FROM deals",
    "SELECT round(amount), round(amount, 2) FROM deals",
  ])("passes %s", (sql) => {
    expect(() => validatePortalSql(sql)).not.toThrow();
  });

  it("checks calls nested in other calls", () => {
    expect(refusal("SELECT round(pmt(0.05, 360), 2)").details?.reason).toBe(
      "wrong_arity"
    );
  });
});

describe("validatePortalSql: REPLACE as a function (#1370)", () => {
  const verbs = RESERVED_VERBS.source.replace(/^\\b\(|\)\\b$/g, "").split("|");

  it("reads the verb list", () => {
    expect(verbs).toEqual(
      expect.arrayContaining(["INSERT", "REPLACE", "COPY"])
    );
  });

  // Only a verb that is an allowlisted function's name is exempt, and only
  // when called; every other verb is refused before the parser, with or
  // without a parenthesis after it.
  it("exempts no verb but an allowlisted function's name", () => {
    const exempt = verbs.filter(
      (v) => reservedVerbIn(`SELECT ${v.toLowerCase()}(x)`) === null
    );
    expect(exempt).toEqual(
      verbs.filter((v) => PORTAL_SQL_ALLOWED_FUNCTIONS.has(v.toLowerCase()))
    );
    expect(exempt).toEqual(["REPLACE"]);
    for (const v of verbs) {
      expect(reservedVerbIn(`${v} INTO x`)).toBe(v);
      if (!exempt.includes(v)) expect(reservedVerbIn(`${v} (x)`)).toBe(v);
    }
  });

  it("refuses REPLACE called at statement level (the AST gate)", () => {
    expect(() => validatePortalSql("REPLACE (a, 'b', 'c')")).toThrow();
  });

  it("still finds a verb after an exempt call", () => {
    expectForbidden("SELECT replace(a, 'b', 'c') FROM t; DELETE FROM t", "");
    expect(
      reservedVerbIn("SELECT replace(a, 'b', 'c') FROM t WHERE DELETE")
    ).toBe("DELETE");
  });

  it("passes replace(…) as a call", () => {
    expect(() =>
      validatePortalSql("SELECT replace(phone, '-', '') FROM contacts")
    ).not.toThrow();
    expect(() =>
      validatePortalSql("SELECT REPLACE (phone, '-', '') FROM contacts")
    ).not.toThrow();
  });

  it("still refuses REPLACE as a statement", () => {
    expectForbidden(
      "REPLACE INTO contacts VALUES (1)",
      "reserved verb: REPLACE"
    );
  });

  // The exemption covers only a verb that is also a function's name.
  it.each([
    "COPY (SELECT 1) TO STDOUT",
    "VACUUM (FULL) contacts",
    "ANALYZE (VERBOSE) contacts",
    "EXPLAIN (ANALYZE) SELECT 1",
    "CALL (x)",
    "DELETE FROM contacts",
    "INSERT INTO contacts VALUES (1)",
  ])("still refuses %s at the regex layer", (sql) => {
    expectForbidden(sql, "reserved verb");
  });
});

describe("validatePortalSql: period-set keys (#1370)", () => {
  it.each([
    "SELECT period_of(closed_on, 'fiscal_quarter') FROM deals",
    "SELECT period_start(closed_on, 'fiscal_year', -1) FROM deals",
  ])("passes a quoted key: %s", (sql) => {
    expect(() => validatePortalSql(sql)).not.toThrow();
  });

  it.each([
    "SELECT period_of(closed_on, set_key) FROM deals",
    "SELECT period_of(closed_on, 'fiscal_' || 'quarter') FROM deals",
    "SELECT period_end(closed_on, lower('FISCAL_QUARTER')) FROM deals",
    "SELECT period_of(closed_on, NULL) FROM deals",
  ])("refuses any other key: %s", (sql) => {
    let refusal: { message?: string; details?: unknown } | undefined;
    try {
      validatePortalSql(sql);
    } catch (err) {
      refusal = err as typeof refusal;
    }
    expect(refusal?.message).toMatch(
      /^PERIOD_(OF|END)'s set key must be a quoted set key such as 'calendar_quarter', not a column or expression\.$/
    );
    expect(refusal?.details).toMatchObject({ reason: "non_literal_argument" });
  });
});
