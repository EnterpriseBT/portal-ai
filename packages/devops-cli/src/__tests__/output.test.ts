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
