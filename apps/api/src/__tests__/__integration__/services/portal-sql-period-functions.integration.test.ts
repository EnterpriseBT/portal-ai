/**
 * #1370: PERIOD_OF, PERIOD_START and PERIOD_END over the org's calendar.
 *
 * Each query runs as a SQL session does: the platform scope (search path
 * and the org's period view) as the API's role, then the reader role with
 * SELECT on the view. Stored sets are created through `PeriodSetService`,
 * so their periods are the ones the app generates.
 */
import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "@jest/globals";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import {
  BUILTIN_PERIOD_SETS,
  generatePeriods,
  periodAt,
} from "@portalai/core/utils";

import * as schema from "../../../db/schema/index.js";
import { db as appDb } from "../../../db/client.js";
import { PeriodSetService } from "../../../services/period-set.service.js";
import { periodSetError } from "../../../services/portal-sql-parse.util.js";
import {
  applyPlatformSqlScope,
  PERIOD_VIEW,
} from "../../../utils/platform-sql-scope.util.js";
import { unwrapPgError } from "../../../utils/pg-error.util.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../utils/application.util.js";

const READER = "portalai_sql_reader";
const ROLLBACK = new Error("rollback");

type Row = Record<string, unknown>;

/** Runs `text` as the reader in `orgId`'s scope; returns its rows. */
async function query(orgId: string, text: string): Promise<Row[]> {
  let rows: Row[] = [];
  try {
    await appDb.transaction(async (tx) => {
      await applyPlatformSqlScope(tx, orgId);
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

/** The three functions for one date, key and offset. */
async function period(orgId: string, date: string, key: string, offset = 0) {
  const [row] = await query(
    orgId,
    `SELECT period_of(DATE '${date}', '${key}', ${offset}) AS name,
            period_start(DATE '${date}', '${key}', ${offset})::text AS start,
            period_end(DATE '${date}', '${key}', ${offset})::text AS "end"`
  );
  return row;
}

const FEB_YEAR = {
  kind: "pattern" as const,
  unit: "months" as const,
  anchor: { type: "fixed" as const, startMonth: 2, startDay: 1 },
  monthsPerPeriod: 12 as const,
  fiscalYearLabel: "end" as const,
  nameTemplate: "FY{fy}",
};
const QUARTERS = {
  kind: "pattern" as const,
  unit: "months" as const,
  anchor: { type: "fiscal_year" as const },
  monthsPerPeriod: 3 as const,
  fiscalYearLabel: "end" as const,
  nameTemplate: "FY{fy} Q{n}",
};
const GOAL = {
  kind: "listed" as const,
  periods: [
    { name: "Spring goal", start: "2025-03-15", end: "2025-09-14" },
    { name: "Autumn goal", start: "2025-10-01", end: "2025-12-31" },
  ],
};

/** Days where the inlined and the general paths disagree, over `days`. */
async function divergences(orgId: string, keys: string[], days: string) {
  return query(
    orgId,
    `SELECT k, d::text, n
       FROM unnest(ARRAY[${keys.map((k) => `'${k}'`).join(", ")}]) AS k,
            (${days}) AS days(d),
            unnest(ARRAY[0, 1, -1]) AS n
            LEFT JOIN LATERAL platform._period(d, k, n) p ON true
      WHERE (period_of(d, k, n), period_start(d, k, n), period_end(d, k, n))
            IS DISTINCT FROM (p.name, p.start_date, p.end_date)
      LIMIT 5`
  );
}

describe("period functions (#1370)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let orgId: string;
  let userId: string;

  const newOrg = async () => {
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    return { orgId: org.id, userId: user.id };
  };

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL!, { max: 2 });
    db = drizzle(connection, { schema });
  });
  afterAll(async () => {
    await teardownOrg(db);
    await connection.end();
  });
  beforeEach(async () => {
    await teardownOrg(db);
    ({ orgId, userId } = await newOrg());
  });

  describe("the built-in calendar sets", () => {
    it("name and bound the period a date falls in", async () => {
      expect(await period(orgId, "2027-02-14", "calendar_quarter")).toEqual({
        name: "2027 Q1",
        start: "2027-01-01",
        end: "2027-03-31",
      });
      expect(await period(orgId, "2028-02-29", "calendar_month")).toEqual({
        name: "Feb 2028",
        start: "2028-02-01",
        end: "2028-02-29",
      });
      expect(await period(orgId, "2027-12-31", "calendar_year")).toEqual({
        name: "2027",
        start: "2027-01-01",
        end: "2027-12-31",
      });
    });

    it("match the app's generator for every set, on dates across the span", async () => {
      const dates = [
        "1950-01-01",
        "1999-12-31",
        "2000-02-29",
        "2024-11-30",
        "2027-07-01",
        "2149-12-31",
      ];
      for (const [key, set] of Object.entries(BUILTIN_PERIOD_SETS)) {
        for (const date of dates) {
          const year = Number(date.slice(0, 4));
          const expected = periodAt(
            generatePeriods(set.definition, null, {
              firstFiscalYear: year,
              lastFiscalYear: year,
            }),
            date
          );
          expect({ key, date, ...(await period(orgId, date, key)) }).toEqual({
            key,
            date,
            name: expected?.name ?? null,
            start: expected?.start ?? null,
            end: expected?.end ?? null,
          });
        }
      }
    });

    it("move by whole periods with an offset", async () => {
      expect(
        (await period(orgId, "2027-02-14", "calendar_quarter", 1)).name
      ).toBe("2027 Q2");
      expect(
        (await period(orgId, "2027-02-14", "calendar_quarter", -1)).name
      ).toBe("2026 Q4");
      expect((await period(orgId, "2027-01-31", "calendar_month", 1)).end).toBe(
        "2027-02-28"
      );
    });

    it("are NULL outside the span, or offset out of it", async () => {
      expect(await period(orgId, "1949-12-31", "calendar_year")).toEqual({
        name: null,
        start: null,
        end: null,
      });
      expect(
        (await period(orgId, "2149-12-01", "calendar_month", 1)).name
      ).toBeNull();
    });

    it("are computed inline exactly as the general path computes them, across the span's edges", async () => {
      const days = `SELECT d::date FROM generate_series(DATE '1949-12-01', DATE '1950-02-28', INTERVAL '1 day') d
                    UNION ALL SELECT d::date FROM generate_series(DATE '2023-11-15', DATE '2025-03-15', INTERVAL '1 day') d
                    UNION ALL SELECT d::date FROM generate_series(DATE '2149-11-01', DATE '2150-01-31', INTERVAL '1 day') d`;
      expect(
        await divergences(
          orgId,
          [
            "calendar_year",
            "calendar_quarter",
            "calendar_month",
            "fiscal_year",
          ],
          days
        )
      ).toEqual([]);
    });

    it("read fiscal_year as the calendar year when no set is marked", async () => {
      expect(await period(orgId, "2025-06-01", "fiscal_year")).toEqual(
        await period(orgId, "2025-06-01", "calendar_year")
      );
    });
  });

  describe("the org's stored sets", () => {
    beforeEach(async () => {
      await PeriodSetService.create(orgId, userId, {
        key: "fy",
        name: "Fiscal year",
        definition: FEB_YEAR,
        isFiscalYear: true,
      });
      await PeriodSetService.create(orgId, userId, {
        key: "fiscal_quarter",
        name: "Fiscal quarter",
        definition: QUARTERS,
      });
      await PeriodSetService.create(orgId, userId, {
        key: "goal_window",
        name: "Goal window",
        definition: GOAL,
      });
    });

    it("give the period the app resolves, fiscal_year naming the marked set", async () => {
      const resolved = await PeriodSetService.resolveDate(orgId, "2025-06-01");
      const of = (set: string) => resolved.find((r) => r.set === set)!.period!;
      for (const [key, set] of [
        ["fy", "fy"],
        ["fiscal_year", "fy"],
        ["fiscal_quarter", "fiscal_quarter"],
        ["goal_window", "goal_window"],
      ]) {
        expect(await period(orgId, "2025-06-01", key!)).toEqual({
          name: of(set!).name,
          start: of(set!).start,
          end: of(set!).end,
        });
      }
    });

    it("are looked up directly as the general path resolves them, gaps and offsets included", async () => {
      const days = `SELECT d::date FROM generate_series(DATE '2024-12-01', DATE '2026-03-01', INTERVAL '1 day') d`;
      expect(
        await divergences(
          orgId,
          ["fy", "fiscal_year", "fiscal_quarter", "goal_window"],
          days
        )
      ).toEqual([]);
    });

    it("hold a one-off window alongside quarters, NULL in its gaps", async () => {
      const [row] = await query(
        orgId,
        `SELECT period_of(DATE '2025-06-01', 'goal_window') AS goal,
                period_of(DATE '2025-06-01', 'fiscal_quarter') AS quarter,
                period_of(DATE '2025-09-20', 'goal_window') AS gap`
      );
      expect(row).toEqual({
        goal: "Spring goal",
        quarter: "FY2026 Q2",
        gap: null,
      });
    });

    it("move by whole periods in date order with an offset, NULL past the end", async () => {
      expect(
        (await period(orgId, "2025-06-01", "fiscal_quarter", 1)).name
      ).toBe("FY2026 Q3");
      expect(
        (await period(orgId, "2025-06-01", "fiscal_quarter", -2)).name
      ).toBe("FY2025 Q4");
      expect((await period(orgId, "2025-06-01", "goal_window", 1)).name).toBe(
        "Autumn goal"
      );
      expect(
        (await period(orgId, "2025-06-01", "goal_window", 2)).name
      ).toBeNull();
    });

    it("follow an edit to the calendar", async () => {
      const [set] = await db
        .select()
        .from(schema.periodSets)
        .where(sql`${schema.periodSets.key} = 'fiscal_quarter'`);
      await PeriodSetService.update(orgId, userId, set!.id, {
        definition: { ...QUARTERS, nameTemplate: "Q{n} FY{fy}" },
      });
      expect((await period(orgId, "2025-06-01", "fiscal_quarter")).name).toBe(
        "Q2 FY2026"
      );
    });

    it("take a timestamp as its date", async () => {
      const [row] = await query(
        orgId,
        `SELECT period_of(TIMESTAMPTZ '2025-06-01 12:00:00+00', 'goal_window') AS v`
      );
      expect(row!.v).toBe("Spring goal");
    });
  });

  describe("an unknown key", () => {
    const refusal = async (org: string, text: string) => {
      try {
        await query(org, text);
      } catch (err) {
        const { code, message } = unwrapPgError(err);
        return periodSetError(code, message ?? "");
      }
      throw new Error(`expected ${text} to fail`);
    };

    it("is refused, naming the org's keys and the built-ins", async () => {
      await PeriodSetService.create(orgId, userId, {
        key: "goal_window",
        name: "Goal window",
        definition: GOAL,
      });
      const e = await refusal(
        orgId,
        "SELECT period_of(DATE '2025-06-01', 'campaign')"
      );
      expect(e?.message).toBe(
        "unknown period set: 'campaign'. Known: calendar_month, calendar_quarter, calendar_year, fiscal_year, goal_window"
      );
      expect(e?.details).toEqual({ reason: "unknown_period_set" });
    });

    it("includes another org's key", async () => {
      const other = await newOrg();
      await PeriodSetService.create(other.orgId, other.userId, {
        key: "goal_window",
        name: "Goal window",
        definition: GOAL,
      });
      expect(
        await period(other.orgId, "2025-06-01", "goal_window")
      ).toMatchObject({
        name: "Spring goal",
      });
      const e = await refusal(
        orgId,
        "SELECT period_of(DATE '2025-06-01', 'goal_window')"
      );
      expect(e?.details).toEqual({ reason: "unknown_period_set" });
    });

    it("isn't checked for a NULL date", async () => {
      expect(
        await query(orgId, "SELECT period_of(NULL::date, 'campaign') AS v")
      ).toEqual([{ v: null }]);
    });
  });
});
