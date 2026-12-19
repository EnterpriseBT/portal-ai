/**
 * #1350: the agent's reads of the period sets, `resolveDate` and `lookup`,
 * against stored sets.
 */

import {
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { PeriodSetService } from "../../../services/period-set.service.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../utils/application.util.js";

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
  periods: [{ name: "Spring goal", start: "2025-03-15", end: "2025-09-14" }],
};

describe("PeriodSetService reads (#1350)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let orgId: string;
  let userId: string;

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
    const user = createUser(`auth0|${generateId()}`);
    await db.insert(schema.users).values(user as never);
    const org = createOrganization(user.id);
    await db.insert(schema.organizations).values(org as never);
    orgId = org.id;
    userId = user.id;
  });

  it("resolves a date in the built-ins, then the org's sets, marking the calendar year when none is marked", async () => {
    await PeriodSetService.create(orgId, userId, {
      key: "goal",
      name: "Goal",
      definition: GOAL,
    });
    const periods = await PeriodSetService.resolveDate(orgId, "2025-06-01");
    expect(periods).toEqual([
      {
        set: "calendar_year",
        setName: "Calendar year",
        fiscalYear: true,
        builtin: true,
        period: { name: "2025", start: "2025-01-01", end: "2025-12-31" },
      },
      {
        set: "calendar_quarter",
        setName: "Calendar quarter",
        fiscalYear: false,
        builtin: true,
        period: { name: "2025 Q2", start: "2025-04-01", end: "2025-06-30" },
      },
      {
        set: "calendar_month",
        setName: "Calendar month",
        fiscalYear: false,
        builtin: true,
        period: { name: "Jun 2025", start: "2025-06-01", end: "2025-06-30" },
      },
      {
        set: "goal",
        setName: "Goal",
        fiscalYear: false,
        builtin: false,
        period: { name: "Spring goal", start: "2025-03-15", end: "2025-09-14" },
      },
    ]);
    // A gap resolves to null.
    const later = await PeriodSetService.resolveDate(orgId, "2025-10-01");
    expect(later.find((p) => p.set === "goal")?.period).toBeNull();
  });

  it("flags the marked fiscal year, and follows it from fiscal_year", async () => {
    await PeriodSetService.create(orgId, userId, {
      key: "fy",
      name: "Fiscal year",
      definition: FEB_YEAR,
      isFiscalYear: true,
    });
    await PeriodSetService.create(orgId, userId, {
      key: "quarters",
      name: "Quarters",
      definition: QUARTERS,
    });
    const periods = await PeriodSetService.resolveDate(orgId, "2025-06-01");
    expect(periods.filter((p) => p.fiscalYear).map((p) => p.set)).toEqual([
      "fy",
    ]);
    expect(periods.find((p) => p.set === "quarters")?.period).toEqual({
      name: "FY2026 Q2",
      start: "2025-05-01",
      end: "2025-07-31",
    });

    expect(
      await PeriodSetService.lookup(
        orgId,
        "quarters",
        "fy2026 q1",
        "2025-06-01"
      )
    ).toEqual({
      set: "quarters",
      setName: "Quarters",
      period: { name: "FY2026 Q1", start: "2025-02-01", end: "2025-04-30" },
    });
    expect(
      await PeriodSetService.lookup(
        orgId,
        "fiscal_year",
        "FY2027",
        "2025-06-01"
      )
    ).toEqual({
      set: "fy",
      setName: "Fiscal year",
      period: { name: "FY2027", start: "2026-02-01", end: "2027-01-31" },
    });
  });

  it("looks up built-ins, and fiscal_year as the calendar year when none is marked", async () => {
    expect(
      await PeriodSetService.lookup(
        orgId,
        "calendar_quarter",
        "2027 Q2",
        "2025-06-01"
      )
    ).toEqual({
      set: "calendar_quarter",
      setName: "Calendar quarter",
      period: { name: "2027 Q2", start: "2027-04-01", end: "2027-06-30" },
    });
    expect(
      await PeriodSetService.lookup(orgId, "fiscal_year", "2026", "2025-06-01")
    ).toMatchObject({
      set: "calendar_year",
      period: { start: "2026-01-01", end: "2026-12-31" },
    });
  });

  it("looks up a name that repeats each year in the fiscal year containing today", async () => {
    await PeriodSetService.create(orgId, userId, {
      key: "q",
      name: "Q",
      definition: { ...QUARTERS, nameTemplate: "Q{n}" },
    });
    expect(
      await PeriodSetService.lookup(orgId, "q", "q2", "2025-11-20")
    ).toEqual({
      set: "q",
      setName: "Q",
      period: { name: "Q2", start: "2025-04-01", end: "2025-06-30" },
    });
  });

  it("answers a miss with the names to retry with", async () => {
    await PeriodSetService.create(orgId, userId, {
      key: "quarters",
      name: "Quarters",
      definition: QUARTERS,
    });
    expect(
      await PeriodSetService.lookup(orgId, "nope", "Q1", "2025-06-01")
    ).toEqual({
      error: "PERIOD_SET_NOT_FOUND",
      known: [
        "calendar_year",
        "calendar_quarter",
        "calendar_month",
        "fiscal_year",
        "quarters",
      ],
      inSets: [],
    });
    expect(
      await PeriodSetService.lookup(orgId, "quarters", "Q9", "2025-06-01")
    ).toEqual({
      error: "PERIOD_NOT_FOUND",
      known: ["FY2025 Q1", "FY2025 Q2", "FY2025 Q3", "FY2025 Q4"],
      inSets: [],
    });
    expect(
      await PeriodSetService.lookup(
        orgId,
        "calendar_month",
        "Smarch 2025",
        "2025-06-01"
      )
    ).toEqual({
      error: "PERIOD_NOT_FOUND",
      known: ["Jan 2025", "Feb 2025", "Mar 2025", "Apr 2025", "May 2025"],
      inSets: [],
    });
  });

  it("names the sets that do hold a missed period's name", async () => {
    await PeriodSetService.create(orgId, userId, {
      key: "fy",
      name: "Fiscal year",
      definition: FEB_YEAR,
      isFiscalYear: true,
    });
    await PeriodSetService.create(orgId, userId, {
      key: "quarters",
      name: "Quarters",
      definition: QUARTERS,
    });
    // The fiscal year holds no quarter: the miss points at the set that does.
    expect(
      await PeriodSetService.lookup(
        orgId,
        "fiscal_year",
        "fy2027 q1",
        "2025-06-01"
      )
    ).toMatchObject({ error: "PERIOD_NOT_FOUND", inSets: ["quarters"] });
    // An unknown set still names where the period lives, built-ins included.
    expect(
      await PeriodSetService.lookup(orgId, "quarter", "2025 Q2", "2025-06-01")
    ).toMatchObject({
      error: "PERIOD_SET_NOT_FOUND",
      inSets: ["calendar_quarter"],
    });
  });
});
