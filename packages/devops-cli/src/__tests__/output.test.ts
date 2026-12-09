import { DrizzleQueryError } from "drizzle-orm";

const { exitCodeFor, fromDbError, jsonError } = await import("../output.js");

const dbError = (code: string, extra: Record<string, unknown> = {}) =>
  new DrizzleQueryError(
    'update "tiers" set "stripe_price_id" = $1 where "tiers"."slug" = $2',
    ["price_secretish", "acme"],
    Object.assign(new Error(`pg says ${code}`), {
      code,
      constraint_name: "tiers_some_rule",
      detail: "Key (stripe_price_id)=(price_x) already exists.",
      ...extra,
    })
  );

describe("fromDbError (#1255)", () => {
  it.each([
    ["23505", "DB_UNIQUE_VIOLATION", 9],
    ["23503", "DB_FOREIGN_KEY_VIOLATION", 8],
    ["23514", "DB_CHECK_VIOLATION", 2],
    ["23502", "DB_CHECK_VIOLATION", 2],
    ["40001", "DB_ERROR", 1],
  ])("SQLSTATE %s → %s, exit %i", (sqlstate, code, exit) => {
    const mapped = fromDbError(dbError(sqlstate));
    expect((mapped as { code: string }).code).toBe(code);
    expect(exitCodeFor(mapped)).toBe(exit);
  });

  it("drops the SQL and parameters; keeps the rule name and detail", () => {
    const out = jsonError(fromDbError(dbError("23505")));
    expect(out).not.toMatch(/Failed query/);
    expect(out).not.toMatch(/params:/);
    expect(out).not.toMatch(/update "tiers"/);
    expect(out).not.toMatch(/price_secretish/);
    expect(out).toMatch(/tiers_some_rule/);
    expect(out).toMatch(/already exists/);
  });

  it("a query error with no SQLSTATE still drops the SQL", () => {
    const e = new DrizzleQueryError(
      "select 1",
      [],
      new Error("connection reset")
    );
    const out = jsonError(fromDbError(e));
    expect(out).toMatch(/"code":"DB_ERROR"/);
    expect(out).toMatch(/connection reset/);
    expect(out).not.toMatch(/select 1/);
  });

  it("any other error passes through unchanged", () => {
    const e = Object.assign(new Error("nope"), { code: "TIER_NOT_FOUND" });
    expect(fromDbError(e)).toBe(e);
    expect(fromDbError("str")).toBe("str");
  });
});

describe("fromDbError review fixes (#1255)", () => {
  it("a check / not-null violation drops Postgres's 'Failing row' detail", () => {
    for (const sqlstate of ["23514", "23502"]) {
      const out = jsonError(
        fromDbError(
          dbError(sqlstate, {
            detail:
              "Failing row contains (uuid-1, acme, price_x, org_9, blurb).",
          })
        )
      );
      expect(out).not.toMatch(/Failing row/);
      expect(out).not.toMatch(/org_9/);
      expect(out).toMatch(/tiers_some_rule/);
    }
  });

  it("a row still referenced elsewhere is a conflict (exit 9), not not-found", () => {
    const mapped = fromDbError(
      dbError("23503", {
        detail:
          'Key (slug)=(acme) is still referenced from table "organizations".',
      })
    );
    expect((mapped as { code: string }).code).toBe("DB_REFERENCED_ROW");
    expect(exitCodeFor(mapped)).toBe(9);
  });

  it("maps a raw postgres.js error too", () => {
    const raw = Object.assign(
      new Error('duplicate key value violates unique constraint "x"'),
      {
        name: "PostgresError",
        code: "23505",
        constraint_name: "x",
      }
    );
    const mapped = fromDbError(raw);
    expect((mapped as { code: string }).code).toBe("DB_UNIQUE_VIOLATION");
    expect(exitCodeFor(mapped)).toBe(9);
  });

  it("the package entry exports the helpers", async () => {
    const entry = await import("../index.js");
    expect(entry.fromDbError).toBe(fromDbError);
    expect(typeof entry.DbError).toBe("function");
  });
});
