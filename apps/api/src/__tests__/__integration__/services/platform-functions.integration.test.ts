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
import {
  applyPlatformSqlScope,
  PERIOD_VIEW,
} from "../../../utils/platform-sql-scope.util.js";
import { unwrapPgError } from "../../../utils/pg-error.util.js";
import {
  executionValueError,
  functionTypeError,
} from "../../../services/portal-sql-parse.util.js";
import { FINANCIAL_REFERENCES } from "./fixtures/financial-reference.js";

const READER = "portalai_sql_reader";
/** No org's data: the period view is built for an org with no sets. */
const ORG_ID = "org-platform-functions";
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
      await applyPlatformSqlScope(tx, ORG_ID);
      await tx.execute(sql.raw(`GRANT SELECT ON ${PERIOD_VIEW} TO ${READER}`));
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

  // #1370: the gate refuses a library call outside the entry's arity, so an
  // entry narrower than Postgres would refuse SQL that runs. Each entry's
  // range covers every overload of the name its call parses as.
  it("refuses no argument count Postgres accepts (the gate's arity check)", async () => {
    const procs = (await db.execute(sql`
      SELECT p.proname AS name, p.pronargs AS nargs,
             p.pronargdefaults AS ndefaults, p.provariadic <> 0 AS variadic
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      WHERE n.nspname IN ('pg_catalog', 'platform')
    `)) as unknown as Array<{
      name: string;
      nargs: number;
      ndefaults: number;
      variadic: boolean;
    }>;
    // concat() with no arguments is an empty string: nothing to allow.
    const NARROWER = new Set(["CONCAT"]);
    const narrower: string[] = [];
    for (const f of FUNCTION_LIBRARY.filter(isLibraryFunction)) {
      if (f.construct || NARROWER.has(f.name)) continue;
      const name = f.parsedAs ?? f.sqlName;
      for (const o of procs.filter((p) => p.name === name)) {
        const least = o.nargs - o.ndefaults - (o.variadic ? 1 : 0);
        const most = o.variadic ? Infinity : o.nargs;
        if (least < f.minArity || most > (f.maxArity ?? Infinity)) {
          narrower.push(`${f.name}: ${least}..${most}`);
        }
      }
    }
    expect(narrower).toEqual([]);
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

describe("argument type errors (#1370)", () => {
  const refusal = async (text: string) => {
    try {
      await query(text);
    } catch (err) {
      const { code, message } = unwrapPgError(err);
      return functionTypeError(code, message ?? "");
    }
    throw new Error(`expected ${text} to fail`);
  };

  it("translates Postgres's 42883 for a library function", async () => {
    const e = await refusal("SELECT margin('a'::text, 1)");
    expect(e?.details).toEqual({
      reason: "wrong_argument_types",
      function: "MARGIN",
      signature: "MARGIN(revenue, cost)",
    });
  });

  it("translates a polymorphic function's mismatched values", async () => {
    const e = await refusal("SELECT if(true, 1, 'x'::text)");
    expect(e?.details).toMatchObject({ reason: "wrong_argument_types" });
  });

  it("leaves an operator's 42883 alone", async () => {
    expect(await refusal("SELECT 'a'::text + 1")).toBeNull();
  });
});

describe("run-time refusals (#1370)", () => {
  const refusal = async (text: string) => {
    try {
      await query(text);
    } catch (err) {
      const { code, message } = unwrapPgError(err);
      return executionValueError(code, message ?? "");
    }
    throw new Error(`expected ${text} to fail`);
  };

  it.each([
    ["SELECT 1 / 0", /division by zero/],
    ["SELECT edate(DATE '2026-01-31', 2147483647)", /out of range/],
  ])("explains a value Postgres rejects: %s", async (text, pattern) => {
    const e = await refusal(text);
    expect(e?.details).toMatchObject({ reason: "data_error" });
    expect(e?.message).toMatch(pattern);
  });

  it("never quotes the value Postgres rejected", async () => {
    const e = await refusal("SELECT 'SECRET-value'::numeric");
    expect(e?.details).toEqual({ reason: "data_error", sqlstate: "22P02" });
    expect(e?.message).not.toContain("SECRET");
  });

  it("explains OVER on a library function that isn't a window function", async () => {
    const e = await refusal(
      "SELECT irr(ARRAY[-100, 110]::float8[]) OVER () AS r"
    );
    expect(e?.details).toMatchObject({
      reason: "not_a_window_function",
      function: "IRR",
    });
  });
});

describe("ROUND overloads (#1370)", () => {
  it("rounds a float to digits, as numeric", async () => {
    const [row] = await query(
      `SELECT round(2.345::float8, 2) AS f, pg_typeof(round(2.345::float8, 2))::text AS t,
              round(avg(x)::float8, 1) AS a
         FROM (VALUES (1.0::float8), (2.0::float8)) v(x)`
    );
    expect(String(row.f)).toBe("2.35");
    expect(row.t).toBe("numeric");
    expect(String(row.a)).toBe("1.5");
  });

  it("keeps whole numbers exact past 2^53", async () => {
    const [row] = await query(
      `SELECT round(9007199254740993::bigint, 0) AS b, round(5::integer, 1) AS i,
              round(2.345::numeric, 2) AS n`
    );
    expect(String(row.b)).toBe("9007199254740993");
    expect(String(row.i)).toBe("5.0");
    expect(String(row.n)).toBe("2.35");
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

  // #1370: an average or a float column is double precision.
  it.each([
    ["margin(100::float8, 60::float8)", "0.4"],
    ["dscr(avg(x), 100000)", "1.25"],
    ["per_unit(1.5::float8, 0.5)", "3"],
  ])("%s takes double precision, giving numeric", async (expr, expected) => {
    const [row] = await query(
      `SELECT ${expr} AS v, pg_typeof(${expr})::text AS t FROM (VALUES (125000::float8)) s(x)`
    );
    expect([Number(row!.v), row!.t]).toEqual([Number(expected), "numeric"]);
  });

  it("gives integer and numeric arguments the numeric form's exact result", async () => {
    const [row] = await query(
      "SELECT margin(3, 1)::text AS ints, margin(3::numeric, 1::numeric)::text AS nums, margin(3, 1.0)::text AS mixed"
    );
    expect(row).toEqual({
      ints: row!.nums,
      nums: "0.66666666666666666667",
      mixed: row!.nums,
    });
  });

  it("a float argument's NULLIF guard still holds", async () => {
    expect(await num("margin(0::float8, 60)")).toBeNull();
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

  it("IRR solves long series whose discount factors leave double precision", async () => {
    // -10000 then 10000 flows of 1.1: (1 + r)^t overflows at most rates.
    const [row] = await query(
      `SELECT irr(CASE WHEN t = 0 THEN -10000 ELSE 1.1 END ORDER BY t) AS r FROM generate_series(0, 10000) AS t`
    );
    const r = Number(row.r);
    expect(row.r).not.toBeNull();
    // The present value at the rate is 0, to the solver's 1e-10 rate
    // tolerance: within a millionth of the 10000 outlay.
    let pv = -10000;
    for (let t = 1; t <= 10000; t++) pv += 1.1 / Math.pow(1 + r, t);
    expect(Math.abs(pv)).toBeLessThan(10000 * 1e-6);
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

describe("aggregates (#1370)", () => {
  const FLOWS = `(VALUES (1, -70000), (2, 12000), (3, 15000), (4, 18000), (5, 21000), (6, 26000)) AS f(period, amount)`;
  const DATED = `(VALUES (DATE '2008-01-01', -10000), (DATE '2008-03-01', 2750), (DATE '2008-10-30', 4250), (DATE '2009-02-15', 3250), (DATE '2009-04-01', 2750)) AS f(paid_on, amount)`;

  it("the range forms equal the array forms over the same flows", async () => {
    const [row] = await query(
      `SELECT npv(0.1, amount ORDER BY period) AS npv_rows,
              npv(0.1, ARRAY[-70000, 12000, 15000, 18000, 21000, 26000]) AS npv_array,
              irr(amount ORDER BY period) AS irr_rows,
              irr(ARRAY[-70000, 12000, 15000, 18000, 21000, 26000]) AS irr_array
         FROM ${FLOWS}`
    );
    expect(Number(row.npv_rows)).toBeCloseTo(Number(row.npv_array), 8);
    expect(Number(row.irr_rows)).toBeCloseTo(Number(row.irr_array), 10);
    expect(Number(row.irr_rows)).toBeCloseTo(0.08663094803625217, 6);
  });

  it("XNPV and XIRR over rows, through array_agg, match the published values", async () => {
    const [row] = await query(
      `SELECT xnpv(0.09, array_agg(amount ORDER BY paid_on), array_agg(paid_on ORDER BY paid_on)) AS x,
              xirr(array_agg(amount ORDER BY paid_on), array_agg(paid_on ORDER BY paid_on)) AS r
         FROM ${DATED}`
    );
    expect(Number(row.x)).toBeCloseTo(2086.65, 2);
    expect(Number(row.r)).toBeCloseTo(0.373362535, 6);
  });

  it("IRR per group", async () => {
    const rows = await query(
      `SELECT property, irr(amount ORDER BY period) AS r
         FROM (VALUES ('a', 1, -100), ('a', 2, 60), ('a', 3, 60),
                      ('b', 1, -100), ('b', 2, 110)) AS f(property, period, amount)
        GROUP BY property ORDER BY property`
    );
    expect(Number(rows[0].r)).toBeCloseTo(0.1306623862918075, 8);
    expect(Number(rows[1].r)).toBeCloseTo(0.1, 10);
  });

  it("skips blank flows where the array form does, and blanks XIRR where it does", async () => {
    const [row] = await query(
      `SELECT npv(0.1, amount ORDER BY period) AS n, irr(amount ORDER BY period) AS i,
              xirr(array_agg(amount ORDER BY period), array_agg(paid_on ORDER BY period)) AS x
         FROM (VALUES (1, -100, DATE '2027-01-01'), (2, NULL, DATE '2027-06-01'), (3, 120, DATE '2028-01-01'))
              AS f(period, amount, paid_on)`
    );
    expect(Number(row.n)).toBeCloseTo(-100 / 1.1 + 120 / 1.21, 10);
    expect(Number(row.i)).toBeCloseTo(0.2, 10);
    expect(row.x).toBeNull();
  });

  it("MEDIAN, PERCENTILE (inclusive), STDEV and VAR (sample) skip blanks", async () => {
    const [row] = await query(
      `SELECT median(v) AS med, percentile(array_agg(v), 0.25) AS p25, percentile(array_agg(v), 1) AS p100,
              stdev(v) AS sd, var(v) AS var, median(v) FILTER (WHERE v > 3) AS med_even
         FROM (VALUES (1), (2), (3), (4), (NULL), (10)) AS t(v)`
    );
    expect(Number(row.med)).toBe(3);
    expect(Number(row.p25)).toBe(2);
    expect(Number(row.p100)).toBe(10);
    expect(Number(row.var)).toBeCloseTo(12.5, 10);
    expect(Number(row.sd)).toBeCloseTo(Math.sqrt(12.5), 10);
    expect(Number(row.med_even)).toBe(7);
  });

  it("statistics with too few values, or a bad fraction, are NULL", async () => {
    const [row] = await query(
      `SELECT stdev(v) AS sd, var(v) AS var, median(v) FILTER (WHERE false) AS med,
              percentile(array_agg(v), 1.5) AS p
         FROM (VALUES (1)) AS t(v)`
    );
    expect(row).toEqual({ sd: null, var: null, med: null, p: null });
  });

  it("EMA OVER (ORDER BY …) is a running average seeded with the first value", async () => {
    const rows = await query(
      `SELECT ema(v, 0.5) OVER (ORDER BY d) AS e FROM (VALUES (1, 10), (2, 20), (3, NULL), (4, 40)) AS t(d, v) ORDER BY d`
    );
    expect(rows.map((r) => Number(r.e))).toEqual([10, 15, 15, 27.5]);
    const [bad] = await query(
      `SELECT ema(v, 0) AS e FROM (VALUES (1)) AS t(v)`
    );
    expect(bad.e).toBeNull();
  });

  it("solves IRR for 10,000 groups well inside the 30s statement timeout", async () => {
    const started = Date.now();
    const rows = await query(
      `SELECT g, irr(v ORDER BY t) AS r
         FROM (SELECT g, t, CASE WHEN t = 0 THEN -1000 ELSE 250 + g % 50 END AS v
                 FROM generate_series(1, 10000) AS g, generate_series(0, 5) AS t) AS flows
        GROUP BY g`
    );
    const elapsed = Date.now() - started;
    expect(rows).toHaveLength(10000);
    expect(rows.every((r) => r.r !== null)).toBe(true);
    expect(elapsed).toBeLessThan(30_000);
  }, 60_000);
});

describe("aggregates at volume (#1370)", () => {
  /** Runs `text` over `flows` with parallel workers forced, then with none. */
  const bothWays = async (text: string) => {
    const run = async (parallel: boolean) => {
      let rows: Row[] = [];
      try {
        await db.transaction(async (tx) => {
          await applyPlatformSqlScope(tx, ORG_ID);
          const settings = parallel
            ? [
                "parallel_setup_cost = 0",
                "parallel_tuple_cost = 0",
                "min_parallel_table_scan_size = 0",
                "max_parallel_workers_per_gather = 2",
                "debug_parallel_query = on",
              ]
            : ["max_parallel_workers_per_gather = 0"];
          for (const s of settings) await tx.execute(sql.raw(`SET LOCAL ${s}`));
          await tx.execute(
            sql.raw(
              // Not a temp table: workers can't scan one. Rolled back below.
              `CREATE TABLE flows AS
                 SELECT g % 7 AS grp, CASE WHEN g % 11 = 0 THEN NULL ELSE (g * 7919 % 1000) / 10.0 END::float8 AS v
                   FROM generate_series(1, 20000) AS g`
            )
          );
          await tx.execute(sql.raw("ANALYZE flows"));
          rows = (await tx.execute(sql.raw(text))) as unknown as Row[];
          throw ROLLBACK;
        });
      } catch (e) {
        if (e !== ROLLBACK) throw e;
      }
      return rows;
    };
    return { parallel: await run(true), serial: await run(false) };
  };

  it("MEDIAN gives the same result under a parallel plan as without, skipping blanks", async () => {
    const { parallel, serial } = await bothWays(
      `SELECT grp, median(v) AS m, percentile_cont(0.5) WITHIN GROUP (ORDER BY v) AS native
         FROM flows GROUP BY grp
       UNION ALL
       SELECT -1, median(v), percentile_cont(0.5) WITHIN GROUP (ORDER BY v) FROM flows
       ORDER BY 1`
    );
    expect(parallel).toEqual(serial);
    expect(parallel).toHaveLength(8);
    for (const r of parallel) {
      expect(Number(r.m)).toBeCloseTo(Number(r.native), 8);
    }
  });

  it("MEDIAN over no rows, in parallel or not, is NULL", async () => {
    const { parallel, serial } = await bothWays(
      "SELECT median(v) AS m FROM flows WHERE v > 1e9"
    );
    expect(parallel).toEqual([{ m: null }]);
    expect(serial).toEqual([{ m: null }]);
  });

  it("PERCENTILE over array_agg skips blanks, and is NULL over no rows", async () => {
    const [row] = await query(
      `SELECT percentile(array_agg(v), 0.9) AS p,
              percentile_cont(0.9) WITHIN GROUP (ORDER BY v) AS native,
              percentile(array_agg(v) FILTER (WHERE false), 0.9) AS none
         FROM (SELECT CASE WHEN g % 5 = 0 THEN NULL ELSE g END::float8 AS v
                 FROM generate_series(1, 1000) AS g) AS t`
    );
    expect(Number(row.p)).toBeCloseTo(Number(row.native), 8);
    expect(row.none).toBeNull();
  });

  it("NPV counts a flow too distant to discount as nothing, over rows and an array alike", async () => {
    const [row] = await query(
      `SELECT npv(0.5, v ORDER BY t) AS rows_form,
              npv(0.5, array_agg(v ORDER BY t)) AS array_form
         FROM (SELECT t, CASE WHEN t = 1 THEN -100 ELSE 60 END::float8 AS v
                 FROM generate_series(1, 3000) AS t) AS flows`
    );
    // −100 in period 1, then 60 a period at 50%: the tail sums to 60 / 1.5² / (1 − 1 / 1.5) = 80.
    // Past period ~1,700 the discount factor overflows a double.
    const expected = -100 / 1.5 + 80;
    expect(Number(row.rows_form)).toBeCloseTo(expected, 6);
    expect(Number(row.array_form)).toBeCloseTo(expected, 6);
  });

  it("IRR and XIRR over many flows agree with their exact rate", async () => {
    // A level annuity at exactly 1% a period, so the solver's root is known.
    const [row] = await query(
      `SELECT irr(v ORDER BY t) AS rows_form,
              xirr(array_agg(v ORDER BY t), array_agg(DATE '2000-01-01' + (t * 365)::int ORDER BY t)) AS dated
         FROM (SELECT t, CASE WHEN t = 0 THEN -(1 - power(1.01, -5000)) / 0.01 ELSE 1 END::float8 AS v
                 FROM generate_series(0, 5000) AS t) AS flows`
    );
    expect(Number(row.rows_form)).toBeCloseTo(0.01, 9);
    expect(Number(row.dated)).toBeCloseTo(0.01, 9);
  });

  it("XIRR over flows a day apart gives a rate or NULL, never an error", async () => {
    const [row] = await query(
      `SELECT xirr(ARRAY[-100, 101]::float8[], ARRAY[DATE '2027-01-01', DATE '2027-01-02']) AS small,
              xirr(ARRAY[-100, 1000]::float8[], ARRAY[DATE '2027-01-01', DATE '2027-01-02']) AS up,
              xirr(ARRAY[-1000, 100]::float8[], ARRAY[DATE '2027-01-01', DATE '2027-01-02']) AS down`
    );
    expect(Number(row.small)).toBeCloseTo(Math.pow(1.01, 365) - 1, 4);
    expect(row.up).toBeNull();
    expect(row.down === null || Number(row.down) > -1).toBe(true);
  });

  it("XNPV over no rows, or empty arrays, is NULL", async () => {
    const [row] = await query(
      `SELECT xnpv(0.09, array_agg(v), array_agg(d)) AS no_rows,
              xnpv(0.09, '{}'::float8[], '{}'::date[]) AS empty
         FROM (VALUES (1.0::float8, DATE '2027-01-01')) AS t(v, d) WHERE false`
    );
    expect(row).toEqual({ no_rows: null, empty: null });
  });

  it("NPV whose discounted flows would overflow is NULL, over rows and an array", async () => {
    const [row] = await query(
      `SELECT npv(-0.99, v ORDER BY t) AS rows_form,
              npv(-0.99, array_agg(v ORDER BY t)) AS array_form
         FROM (SELECT t, 1e5::float8 AS v FROM generate_series(1, 200) AS t) AS flows`
    );
    expect(row).toEqual({ rows_form: null, array_form: null });
  });

  it("the retired aggregate forms are refused with the array signature", async () => {
    let failure: unknown;
    try {
      await query(
        "SELECT percentile(v, 0.9) FROM (VALUES (1.0::float8)) AS t(v)"
      );
    } catch (err) {
      failure = err;
    }
    const { code, message } = unwrapPgError(failure);
    expect(functionTypeError(code, message ?? "")?.details).toMatchObject({
      reason: "wrong_argument_types",
      function: "PERCENTILE",
    });
  });
});

describe("schedules (#1370)", () => {
  it("AMORTIZATION_SCHEDULE ends at exactly 0, and payments are principal plus interest", async () => {
    const [row] = await query(
      `SELECT count(*) AS n, sum(payment) - 200000 - sum(interest) AS gap,
              min(balance) FILTER (WHERE period = 360) AS last_balance,
              min(payment) FILTER (WHERE period = 1) AS first_payment
         FROM amortization_schedule(200000, 0.06, 360)`
    );
    expect(Number(row.n)).toBe(360);
    expect(Number(row.gap)).toBe(0);
    expect(Number(row.last_balance)).toBe(0);
    expect(Number(row.first_payment)).toBeCloseTo(1199.1010503055138, 8);
  });

  it("AMORTIZATION_SCHEDULE keeps 12 decimal places on every row, however long the loan", async () => {
    // 0164 let the scale grow by the rate's 20 places a row: 7,180 places
    // at row 360, Postgres's 16,383 cap by row ~820.
    const [row] = await query(
      `SELECT count(*) AS n,
              max(greatest(scale(payment), scale(interest), scale(principal), scale(balance))) AS max_scale,
              sum(payment) - 500000 - sum(interest) AS gap,
              min(balance) FILTER (WHERE period = 1200) AS last_balance
         FROM amortization_schedule(500000, 0.07, 1200)`
    );
    expect(Number(row.n)).toBe(1200);
    expect(Number(row.max_scale)).toBeLessThanOrEqual(12);
    expect(Number(row.gap)).toBe(0);
    expect(Number(row.last_balance)).toBe(0);
  });

  it("AMORTIZATION_SCHEDULE has no rows for bad inputs", async () => {
    const rows = await query(
      `SELECT * FROM amortization_schedule(0, 0.06, 360) UNION ALL SELECT * FROM amortization_schedule(1000, 0.06, 0)`
    );
    expect(rows).toEqual([]);
  });

  it.each([
    ["sln", [9000, 9000, 9000, 9000, 9000]],
    ["ddb", [20000, 12000, 7200, 4320, 1480]],
  ])("DEPRECIATION_SCHEDULE %s", async (method, expected) => {
    const rows = await query(
      `SELECT depreciation, book_value FROM depreciation_schedule(50000, 5000, 5, '${method}') ORDER BY period`
    );
    expect(rows.map((r) => Number(r.depreciation))).toEqual(expected);
    expect(Number(rows[4].book_value)).toBe(5000);
  });

  it("DEPRECIATION_SCHEDULE db matches DB per period", async () => {
    const rows = await query(
      `SELECT s.depreciation - db(1000000, 100000, 6, s.period) AS gap FROM depreciation_schedule(1000000, 100000, 6, 'db') AS s`
    );
    expect(rows).toHaveLength(6);
    expect(rows.every((r) => Number(r.gap) === 0)).toBe(true);
  });

  it("DEPRECIATION_SCHEDULE with an unknown method has no rows", async () => {
    expect(
      await query(`SELECT * FROM depreciation_schedule(50000, 5000, 5, 'syd')`)
    ).toEqual([]);
  });
});
