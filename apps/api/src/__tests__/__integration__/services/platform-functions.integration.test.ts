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
import { FINANCIAL_REFERENCES } from "./fixtures/financial-reference.js";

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

describe("financial (#1370)", () => {
  it.each(FINANCIAL_REFERENCES.map((r) => [r.sql, r.expected, r.places]))(
    "%s = %d",
    async (expr, expected, places) => {
      const v = await num(expr as string);
      expect(v).not.toBeNull();
      expect(v as number).toBeCloseTo(expected as number, places as number);
    }
  );

  it("uses spreadsheet signs: a loan's payment is negative, an investment's value positive", async () => {
    expect(await num("pmt(0.05, 10, 1000)")).toBeLessThan(0);
    expect(await num("pv(0.05, 10, -100)")).toBeGreaterThan(0);
    expect(await num("fv(0.05, 10, -100)")).toBeGreaterThan(0);
  });

  it("takes numeric, integer and float arguments alike", async () => {
    const [row] = await query(
      `SELECT pmt(0.05::numeric, 10, 1000::float8) AS a, pmt(0.05, 10::bigint, 1000) AS b`
    );
    expect(Number(row.a)).toBeCloseTo(Number(row.b), 10);
  });

  it("IPMT + PPMT is the payment", async () => {
    const [row] = await query(
      `SELECT ipmt(0.01, 7, 36, 10000) + ppmt(0.01, 7, 36, 10000) AS parts, pmt(0.01, 36, 10000) AS whole`
    );
    expect(Number(row.parts)).toBeCloseTo(Number(row.whole), 10);
  });

  it("IRR and XIRR are the rates at which NPV and XNPV are zero", async () => {
    const [row] = await query(
      `SELECT npv(irr(ARRAY[-100, 30, 40, 50]), ARRAY[-100, 30, 40, 50]) AS n,
              xnpv(xirr(ARRAY[-500, 200, 400], ARRAY[DATE '2027-01-01', DATE '2027-07-01', DATE '2028-03-15']),
                   ARRAY[-500, 200, 400], ARRAY[DATE '2027-01-01', DATE '2027-07-01', DATE '2028-03-15']) AS x`
    );
    expect(Number(row.n)).toBeCloseTo(0, 6);
    expect(Number(row.x)).toBeCloseTo(0, 6);
  });

  it("NPV and IRR skip blank values, like a spreadsheet range", async () => {
    expect(
      await num("npv(0.1, ARRAY[NULL, -10000, 3000, NULL, 4200, 6800])")
    ).toBeCloseTo(1188.4434123352207, 9);
    expect(
      await num("irr(ARRAY[-70000, NULL, 12000, 15000, 18000, 21000, 26000])")
    ).toBeCloseTo(0.08663094803625217, 6);
  });

  it.each([1, 2, 3, 4])("YIELD inverts PRICE under basis %d", async (basis) => {
    const yieldOf = await num(
      `yield(DATE '2027-03-10', DATE '2035-08-31', 0.045, price(DATE '2027-03-10', DATE '2035-08-31', 0.045, 0.052, 100, 2, ${basis}), 100, 2, ${basis})`
    );
    expect(yieldOf).toBeCloseTo(0.052, 8);
  });

  it("PRICE with one coupon left uses the closed form, and YIELD inverts it", async () => {
    const y = await num(
      "yield(DATE '2027-03-01', DATE '2027-06-30', 0.06, price(DATE '2027-03-01', DATE '2027-06-30', 0.06, 0.07, 100, 2, 0), 100, 2, 0)"
    );
    expect(y).toBeCloseTo(0.07, 10);
  });

  it.each([
    ["pmt(0.05, 0, 1000)", "nper is 0"],
    ["pmt(0.05, 10, 1000, 0, 2)", "type isn't 0 or 1"],
    ["pmt(-1, 10, 1000)", "rate is -100%"],
    ["ipmt(0.05, 11, 10, 1000)", "the period is past the term"],
    ["ppmt(0.05, 0, 10, 1000)", "the period is before the first"],
    ["cumipmt(0.05, 10, 1000, 5, 3, 0)", "start is after end"],
    ["cumprinc(0, 10, 1000, 1, 3, 0)", "the rate isn't positive"],
    ["sln(1000, 100, 0)", "the life is 0"],
    ["db(1000, 100, 5, 6)", "the period is past the life"],
    ["db(1000, 100, 5, 1, 13)", "the first year has more than 12 months"],
    ["ddb(1000, 100, 5, 6)", "the period is past the life"],
    ["npv(-1, ARRAY[100, 200])", "rate is -100%"],
    ["npv(0.1, ARRAY[]::numeric[])", "there are no values"],
    ["irr(ARRAY[100, 200, 300])", "the flows never change sign"],
    ["irr(ARRAY[-100])", "there's one flow"],
    [
      "xnpv(0.1, ARRAY[-100, 50], ARRAY[DATE '2027-01-01'])",
      "the arrays differ in length",
    ],
    [
      "xirr(ARRAY[-100, 150], ARRAY[DATE '2027-01-01', DATE '2027-06-01', DATE '2028-01-01'])",
      "the arrays differ in length",
    ],
    [
      "xirr(ARRAY[-100, 150], ARRAY[DATE '2027-06-01', DATE '2027-01-01'])",
      "a date precedes the first",
    ],
    [
      "xnpv(0.1, ARRAY[-100, NULL], ARRAY[DATE '2027-01-01', DATE '2027-06-01'])",
      "a value is blank",
    ],
    [
      "price(DATE '2030-01-01', DATE '2027-01-01', 0.05, 0.05, 100, 2)",
      "settlement is after maturity",
    ],
    [
      "price(DATE '2027-01-01', DATE '2030-01-01', 0.05, 0.05, 100, 3)",
      "the frequency isn't 1, 2 or 4",
    ],
    [
      "price(DATE '2027-01-01', DATE '2030-01-01', 0.05, 0.05, 100, 2, 5)",
      "the basis isn't 0 to 4",
    ],
    [
      "yield(DATE '2027-01-01', DATE '2037-01-01', 0.05, 1000, 100, 2)",
      "no yield from 0% to 1000% gives the price",
    ],
    [
      "duration(DATE '2027-01-01', DATE '2030-01-01', 0.05, 0.05, 12)",
      "the frequency isn't 1, 2 or 4",
    ],
  ])("%s is NULL: %s", async (expr) => {
    expect(await num(expr)).toBeNull();
  });
});
