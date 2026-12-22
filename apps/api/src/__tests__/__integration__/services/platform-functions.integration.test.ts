/**
 * #1370: the platform function library, as installed by its migrations.
 *
 * Every query runs the way a session does: the platform scope, then the SQL
 * reader role, in a transaction that always rolls back.
 */
import { describe, it, expect } from "@jest/globals";
import { sql } from "drizzle-orm";

import {
  FUNCTION_LIBRARY,
  isLibraryFunction,
  type LibraryFunction,
} from "@portalai/core/registries";

import { db } from "../../../db/client.js";
import { applyPlatformSqlScope } from "../../../utils/platform-sql-scope.util.js";

const READER = "portalai_sql_reader";
const ROLLBACK = Symbol("rollback");

type Row = Record<string, unknown>;

/** Runs `text` as the reader with the platform scope; returns its rows. */
async function query(
  text: string,
  opts: { timeZone?: string } = {}
): Promise<Row[]> {
  let rows: Row[] = [];
  try {
    await db.transaction(async (tx) => {
      if (opts.timeZone) {
        await tx.execute(sql.raw(`SET LOCAL TIME ZONE '${opts.timeZone}'`));
      }
      await applyPlatformSqlScope(tx);
      await tx.execute(sql.raw(`SET LOCAL ROLE ${READER}`));
      rows = (await tx.execute(sql.raw(text))) as unknown as Row[];
      throw ROLLBACK;
    });
  } catch (e) {
    if (e !== ROLLBACK) throw e;
  }
  return rows;
}

const one = async (expr: string, opts?: { timeZone?: string }) =>
  (await query(`SELECT ${expr} AS v`, opts))[0].v;

const num = async (expr: string) => {
  const v = await one(expr);
  return v === null ? null : Number(v);
};

describe("platform schema (#1370)", () => {
  it("installs every platform entry, with overloads inside its declared arity", async () => {
    const procs = (await db.execute(sql`
      SELECT p.proname AS name, p.pronargs AS nargs,
             p.pronargdefaults AS ndefaults, p.provariadic <> 0 AS variadic
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname = 'platform'
    `)) as unknown as Array<{
      name: string;
      nargs: number;
      ndefaults: number;
      variadic: boolean;
    }>;
    const platform = FUNCTION_LIBRARY.filter(
      (f): f is LibraryFunction =>
        isLibraryFunction(f) && f.implementation === "platform"
    );
    expect(platform.length).toBeGreaterThan(0);
    for (const f of platform) {
      const overloads = procs.filter((p) => p.name === f.sqlName);
      expect({ fn: f.sqlName, installed: overloads.length > 0 }).toEqual({
        fn: f.sqlName,
        installed: true,
      });
      for (const o of overloads) {
        const least = o.nargs - o.ndefaults;
        const most = o.variadic ? Infinity : o.nargs;
        expect(least).toBeGreaterThanOrEqual(f.minArity);
        expect(most).toBeLessThanOrEqual(f.maxArity ?? Infinity);
      }
    }
    // Nothing callable is installed without a registry entry. Internal
    // helpers (aggregate state functions) start with an underscore.
    const registered = new Set(platform.map((f) => f.sqlName));
    const unregistered = [
      ...new Set(procs.map((p) => p.name).filter((n) => !n.startsWith("_"))),
    ].filter((n) => !registered.has(n));
    expect(unregistered).toEqual([]);
  });

  it("is usable by the reader role, and pg_catalog keeps native meanings", async () => {
    const [row] = await query(
      `SELECT dscr(120, 100) AS d, trim('  a  ') AS t, round(2.5) AS r`
    );
    expect(Number(row.d)).toBe(1.2);
    expect(row.t).toBe("a");
    expect(String(row.r)).toBe("3");
  });
});

describe("math (#1370)", () => {
  it("MIN/MAX of two or more values are scalar", async () => {
    expect(await num("min(3, 2)")).toBe(2);
    expect(await num("min(5, 4, 1, 9)")).toBe(1);
    expect(await num("max(1, 2.5)")).toBe(2.5);
    expect(await num("max(3, 7, 4)")).toBe(7);
    expect(await num("min(NULL::numeric, 4)")).toBe(4);
    expect(await num("min(NULL::numeric, NULL::numeric)")).toBeNull();
  });

  it("MIN/MAX of one argument stay Postgres's aggregates", async () => {
    const [row] = await query(
      `SELECT min(v) AS lo, max(v) AS hi FROM (VALUES (3), (1), (2)) AS t(v)`
    );
    expect(row).toEqual({ lo: 1, hi: 3 });
  });
});

describe("text (#1370)", () => {
  it("SUBSTITUTE replaces every occurrence", async () => {
    expect(await one("substitute('555-010-0199', '-', '')")).toBe("5550100199");
    expect(await one("substitute(NULL, '-', '')")).toBeNull();
  });
});

describe("date (#1370)", () => {
  it("DATEDIFF counts whole days, months and years, signed", async () => {
    expect(await num("datediff(DATE '2027-01-15', DATE '2027-03-01')")).toBe(
      45
    );
    expect(
      await num("datediff(DATE '2027-01-31', DATE '2027-03-30', 'month')")
    ).toBe(1);
    expect(
      await num("datediff(DATE '2020-02-29', DATE '2027-02-28', 'year')")
    ).toBe(6);
    expect(await num("datediff(DATE '2027-03-01', DATE '2027-01-15')")).toBe(
      -45
    );
    expect(
      await num("datediff(DATE '2027-01-01', DATE '2027-02-01', 'week')")
    ).toBeNull();
  });

  it("DATEDIFF reads a timestamp as a date in the session's time zone", async () => {
    expect(
      await one(
        "datediff(TIMESTAMPTZ '2027-01-01 23:30+00', TIMESTAMPTZ '2027-01-02 00:30+00')",
        { timeZone: "Pacific/Kiritimati" }
      )
    ).toBe(0);
  });

  it("EDATE keeps the day, or the month's last day when shorter", async () => {
    expect(await one("edate(DATE '2027-01-15', 1)::text")).toBe("2027-02-15");
    expect(await one("edate(DATE '2027-01-31', 1)::text")).toBe("2027-02-28");
    expect(await one("edate(DATE '2028-03-31', -1)::text")).toBe("2028-02-29");
  });

  it("EOMONTH gives the last day of the month n months on", async () => {
    expect(await one("eomonth(DATE '2027-01-15', 0)::text")).toBe("2027-01-31");
    expect(await one("eomonth(DATE '2027-01-15', 1)::text")).toBe("2027-02-28");
    expect(await one("eomonth(DATE '2027-01-15', -2)::text")).toBe(
      "2026-11-30"
    );
  });

  it("WEEKDAY follows the spreadsheet's return types", async () => {
    // 2027-01-03 is a Sunday; 2027-01-04 a Monday.
    expect(await num("weekday(DATE '2027-01-03')")).toBe(1);
    expect(await num("weekday(DATE '2027-01-04')")).toBe(2);
    expect(await num("weekday(DATE '2027-01-03', 2)")).toBe(7);
    expect(await num("weekday(DATE '2027-01-04', 3)")).toBe(0);
    expect(await num("weekday(DATE '2027-01-04', 9)")).toBeNull();
  });

  it("TODAY is today in the session's time zone", async () => {
    const zone = "Pacific/Kiritimati";
    const expected = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
    }).format(new Date());
    expect(await one("today()::text", { timeZone: zone })).toBe(expected);
  });
});

describe("logic (#1370)", () => {
  it("IF evaluates only the branch it takes, row by row", async () => {
    const rows = await query(
      `SELECT if(x = 0, NULL, 10 / x) AS v FROM (VALUES (0), (5)) AS t(x) ORDER BY x`
    );
    expect(rows.map((r) => r.v)).toEqual([null, 2]);
    expect(await num("if(false, 1)")).toBeNull();
  });

  it("IFS returns the value of the first true condition", async () => {
    expect(await one("ifs(85 >= 90, 'A', 85 >= 80, 'B', true, 'C')")).toBe("B");
    expect(await one("ifs(false, 'A')")).toBeNull();
  });

  it("SWITCH matches, with an optional default", async () => {
    expect(await num("switch('won', 'won', 1, 'lost', 0)")).toBe(1);
    expect(await num("switch('open', 'won', 1, 'lost', 0, 0.5)")).toBe(0.5);
    expect(await num("switch('open', 'won', 1, 'lost', 0)")).toBeNull();
  });

  it("SWITCH matches a number column against numbers", async () => {
    const rows = await query(
      `SELECT switch(code, 1, 'one', 2, 'two', 'other') AS v FROM (VALUES (1), (2), (3)) AS t(code) ORDER BY code`
    );
    expect(rows.map((r) => r.v)).toEqual(["one", "two", "other"]);
  });
});

describe("ratios (#1370)", () => {
  it.each([
    ["margin(100, 60)", 0.4],
    ["growth_rate(110, 100)", 0.1],
    ["change(110, 100)", 10],
    ["share_of_total(25, 200)", 0.125],
    ["per_unit(1200, 400)", 3],
    ["cap_rate(65000, 1000000)", 0.065],
    ["debt_yield(90000, 1000000)", 0.09],
    ["dscr(125000, 100000)", 1.25],
  ])("%s = %d", async (expr, expected) => {
    expect(await num(expr)).toBe(expected);
  });

  it.each([
    "margin(0, 60)",
    "growth_rate(110, 0)",
    "share_of_total(25, 0)",
    "per_unit(1200, 0)",
    "cap_rate(65000, 0)",
    "debt_yield(90000, 0)",
    "dscr(125000, 0)",
  ])("%s is NULL, never a division error", async (expr) => {
    expect(await num(expr)).toBeNull();
  });
});
