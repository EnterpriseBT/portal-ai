/**
 * #1350: `/api/organization/period-sets`. Members read; writes need
 * `org.write`. Writes regenerate the set's periods, and every set that
 * follows the fiscal year when it changes, in one transaction.
 */

import {
  jest,
  describe,
  it,
  expect,
  beforeAll,
  afterAll,
  beforeEach,
} from "@jest/globals";
import request from "supertest";
import type {
  Request,
  Response as ExpressResponse,
  NextFunction,
} from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq, sql } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";

const OWNER_SUB = "auth0|ps-owner";
const MEMBER_SUB = "auth0|ps-member";
const OTHER_SUB = "auth0|ps-other-owner";
let currentSub = OWNER_SUB;

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: ExpressResponse, next: NextFunction) => {
    req.auth = { payload: { sub: currentSub } } as never;
    next();
  },
}));
jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

const { app } = await import("../../../app.js");
const { DbService } = await import("../../../services/db.service.js");
const { PeriodSetReferenceService } =
  await import("../../../services/period-set-reference.service.js");

const BASE = "/api/organization/period-sets";

const FEB_YEAR = {
  kind: "pattern",
  unit: "months",
  anchor: { type: "fixed", startMonth: 2, startDay: 1 },
  monthsPerPeriod: 12,
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy}",
};
const QUARTERS = {
  kind: "pattern",
  unit: "months",
  anchor: { type: "fiscal_year" },
  monthsPerPeriod: 3,
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy} Q{n}",
};
const RETAIL_YEAR = {
  kind: "pattern",
  unit: "weeks",
  anchor: {
    type: "fixed",
    yearEnd: { weekday: 6, month: 1, rule: "nearest" },
  },
  periodWeeks: [52],
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy}",
};
const WEEKS = {
  kind: "pattern",
  unit: "weeks",
  anchor: {
    type: "fixed",
    yearEnd: { weekday: 6, month: 1, rule: "nearest" },
  },
  periodWeeks: [1],
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy} W{n}",
};
const GOAL = {
  kind: "listed",
  periods: [{ name: "Spring goal", start: "2025-03-15", end: "2025-09-14" }],
};

describe("/api/organization/period-sets (#1350)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;

  const as = (sub: string) => {
    currentSub = sub;
  };
  const create = (body: Record<string, unknown>) =>
    request(app).post(BASE).send(body);
  const createOk = async (body: Record<string, unknown>) => {
    const res = await create(body);
    expect(res.status).toBe(201);
    return res.body.payload.periodSet as { id: string; key: string };
  };
  const periodAt = async (setId: string, date: string) => {
    const res = await request(app)
      .get(`${BASE}/${setId}/periods`)
      .query({ from: date, to: date });
    expect(res.status).toBe(200);
    return res.body.payload.periods[0] ?? null;
  };
  const auditFor = async (action: string, count = 1) => {
    for (let i = 0; i < 40; i++) {
      const found = await db
        .select()
        .from(schema.auditLog)
        .where(
          and(
            eq(schema.auditLog.organizationId, fx.orgId),
            eq(schema.auditLog.action, action as never)
          )
        );
      if (found.length >= count) return found;
      await new Promise((r) => setTimeout(r, 75));
    }
    throw new Error(`${action} audit entries never landed`);
  };

  beforeAll(() => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
  });

  afterAll(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  beforeEach(async () => {
    await teardownOrg(db);
    fx = await seedTenancyFixture(db, {
      owner: OWNER_SUB,
      member: MEMBER_SUB,
      otherOwner: OTHER_SUB,
    });
    as(OWNER_SUB);
  });

  it("creates, reads, edits and deletes a set, with audit entries", async () => {
    const set = await createOk({ key: "goal", name: "Goal", definition: GOAL });

    const got = await request(app).get(`${BASE}/${set.id}`);
    expect(got.status).toBe(200);
    expect(got.body.payload.periodSet).toMatchObject({
      key: "goal",
      kind: "listed",
      isFiscalYear: false,
    });

    const list = await request(app).get(BASE);
    expect(list.status).toBe(200);
    expect(list.body.payload.fiscalYearKey).toBe("calendar_year");
    expect(
      list.body.payload.builtins.map((b: { key: string }) => b.key)
    ).toEqual(["calendar_year", "calendar_quarter", "calendar_month"]);
    expect(list.body.payload.periodSets).toEqual([
      expect.objectContaining({
        key: "goal",
        periodCount: 1,
        firstStart: "2025-03-15",
        lastEnd: "2025-09-14",
      }),
    ]);

    const renamed = await request(app)
      .patch(`${BASE}/${set.id}`)
      .send({ name: "Spring goal" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.payload.periodSet.name).toBe("Spring goal");

    const [update] = await auditFor("period_set.update");
    expect(update!.metadata).toMatchObject({
      key: "goal",
      before: { name: "Goal", definition: GOAL },
      after: { name: "Spring goal", definition: GOAL },
    });
    expect(update!.targetType).toBe("period_set");

    expect((await request(app).delete(`${BASE}/${set.id}`)).status).toBe(204);
    expect((await request(app).get(`${BASE}/${set.id}`)).status).toBe(404);
    const left = await db
      .select()
      .from(schema.periodSetPeriods)
      .where(eq(schema.periodSetPeriods.periodSetId, set.id));
    expect(left).toHaveLength(0);
    await auditFor("period_set.create");
    await auditFor("period_set.delete");
  });

  it("lets a member read and refuses each write without org.write", async () => {
    const set = await createOk({ key: "goal", name: "Goal", definition: GOAL });
    as(MEMBER_SUB);
    expect((await request(app).get(BASE)).status).toBe(200);
    expect((await request(app).get(`${BASE}/${set.id}`)).status).toBe(200);
    expect((await request(app).get(`${BASE}/${set.id}/periods`)).status).toBe(
      200
    );
    for (const res of [
      await create({ key: "mine", name: "Mine", definition: GOAL }),
      await request(app).patch(`${BASE}/${set.id}`).send({ name: "X" }),
      await request(app).delete(`${BASE}/${set.id}`),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    }
  });

  it("answers 404 for another organization's set", async () => {
    const set = await createOk({ key: "goal", name: "Goal", definition: GOAL });
    as(OTHER_SUB);
    for (const res of [
      await request(app).get(`${BASE}/${set.id}`),
      await request(app).get(`${BASE}/${set.id}/periods`),
      await request(app).patch(`${BASE}/${set.id}`).send({ name: "X" }),
      await request(app).delete(`${BASE}/${set.id}`),
    ]) {
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.PERIOD_SET_NOT_FOUND);
    }
    expect((await request(app).get(BASE)).body.payload.periodSets).toEqual([]);
  });

  it("refuses reserved and taken keys, and frees a deleted set's key", async () => {
    const reserved = await create({
      key: "fiscal_year",
      name: "FY",
      definition: FEB_YEAR,
    });
    expect(reserved.status).toBe(400);
    expect(reserved.body.code).toBe(ApiCode.PERIOD_SET_KEY_RESERVED);

    const set = await createOk({ key: "goal", name: "Goal", definition: GOAL });
    const taken = await create({
      key: "goal",
      name: "Again",
      definition: GOAL,
    });
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe(ApiCode.PERIOD_SET_KEY_TAKEN);

    await request(app).delete(`${BASE}/${set.id}`);
    await createOk({ key: "goal", name: "Again", definition: GOAL });
  });

  it("refuses a name another set or a built-in already has, ignoring case", async () => {
    const goal = await createOk({
      key: "goal",
      name: "Goal",
      definition: GOAL,
    });
    const twin = await create({
      key: "goal_b",
      name: " goal ",
      definition: GOAL,
    });
    expect(twin.status).toBe(409);
    expect(twin.body.code).toBe(ApiCode.PERIOD_SET_NAME_TAKEN);
    expect(twin.body.message).toMatch(/"goal"/);

    const builtin = await create({
      key: "cq",
      name: "Calendar Quarter",
      definition: FEB_YEAR,
    });
    expect(builtin.status).toBe(409);
    expect(builtin.body.code).toBe(ApiCode.PERIOD_SET_NAME_TAKEN);

    const other = await createOk({
      key: "other",
      name: "Other",
      definition: GOAL,
    });
    const rename = await request(app)
      .patch(`${BASE}/${other.id}`)
      .send({ name: "GOAL" });
    expect(rename.status).toBe(409);
    expect(rename.body.code).toBe(ApiCode.PERIOD_SET_NAME_TAKEN);
    // Keeping its own name is no clash.
    const same = await request(app)
      .patch(`${BASE}/${goal.id}`)
      .send({ name: "Goal" });
    expect(same.status).toBe(200);
  });

  it("names the rule a definition breaks", async () => {
    const tooMany = await create({
      key: "many",
      name: "Many",
      definition: {
        kind: "listed",
        periods: Array.from({ length: 501 }, (_, i) => {
          const d = new Date(Date.UTC(2030, 0, 1 + i))
            .toISOString()
            .slice(0, 10);
          return { name: `P${i}`, start: d, end: d };
        }),
      },
    });
    expect(tooMany.status).toBe(400);
    expect(tooMany.body.message).toMatch(/definition\.periods/);
    expect(tooMany.body.message).toMatch(/500/);

    const months = await create({
      key: "five",
      name: "Five",
      definition: { ...FEB_YEAR, monthsPerPeriod: 5 },
    });
    expect(months.status).toBe(400);
    expect(months.body.message).toMatch(/1, 2, 3, 4, 6 or 12/);

    const template = await create({
      key: "tpl",
      name: "Tpl",
      definition: { ...FEB_YEAR, nameTemplate: "FY{fy} {bogus}" },
    });
    expect(template.status).toBe(400);
    expect(template.body.message).toMatch(/\{bogus\}/);

    const kind = await create({
      key: "lunar",
      name: "Lunar",
      definition: { kind: "lunar" },
    });
    expect(kind.status).toBe(400);
    expect(kind.body.message).toMatch(/definition\.kind/);
  });

  it("refuses a key on update and malformed bodies", async () => {
    const set = await createOk({ key: "goal", name: "Goal", definition: GOAL });
    const res = await request(app)
      .patch(`${BASE}/${set.id}`)
      .send({ key: "other" });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.PERIOD_SET_INVALID_PAYLOAD);
    const bad = await create({ key: "Bad Key", name: "x", definition: GOAL });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe(ApiCode.PERIOD_SET_INVALID_PAYLOAD);
  });

  it("refuses a 51st set", async () => {
    const now = Date.now();
    await db.insert(schema.periodSets).values(
      Array.from({ length: 50 }, (_, i) => ({
        id: generateId(),
        created: now,
        createdBy: fx.ownerId,
        organizationId: fx.orgId,
        key: `set_${i}`,
        name: `Set ${i}`,
        kind: "listed",
        definition: GOAL,
      })) as never
    );
    const res = await create({
      key: "one_more",
      name: "One more",
      definition: GOAL,
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.PERIOD_SET_LIMIT_REACHED);
  });

  it("refuses overlapping listed periods, naming the pair", async () => {
    const res = await create({
      key: "goals",
      name: "Goals",
      definition: {
        kind: "listed",
        periods: [
          { name: "Spring", start: "2025-03-01", end: "2025-05-31" },
          { name: "Summer", start: "2025-05-31", end: "2025-08-31" },
        ],
      },
    });
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.PERIOD_SET_PERIODS_OVERLAP);
    expect(res.body.details).toMatchObject({ periods: ["Spring", "Summer"] });
  });

  it("keeps the fiscal-year mark on whole-year sets: on create, on marking and on editing", async () => {
    const onCreate = await create({
      key: "quarters",
      name: "Quarters",
      definition: QUARTERS,
      isFiscalYear: true,
    });
    expect(onCreate.status).toBe(400);
    expect(onCreate.body.code).toBe(ApiCode.PERIOD_SET_NOT_A_YEAR);

    const goal = await createOk({
      key: "goal",
      name: "Goal",
      definition: GOAL,
    });
    const onMark = await request(app)
      .patch(`${BASE}/${goal.id}`)
      .send({ isFiscalYear: true });
    expect(onMark.body.code).toBe(ApiCode.PERIOD_SET_NOT_A_YEAR);

    const fy = await createOk({
      key: "fy",
      name: "Fiscal year",
      definition: FEB_YEAR,
      isFiscalYear: true,
    });
    const onEdit = await request(app)
      .patch(`${BASE}/${fy.id}`)
      .send({ definition: { ...FEB_YEAR, monthsPerPeriod: 3 } });
    expect(onEdit.status).toBe(400);
    expect(onEdit.body.code).toBe(ApiCode.PERIOD_SET_NOT_A_YEAR);
  });

  it("leaves one fiscal year when two marks race", async () => {
    const a = await createOk({ key: "fy_a", name: "A", definition: FEB_YEAR });
    const b = await createOk({ key: "fy_b", name: "B", definition: FEB_YEAR });
    const [ra, rb] = await Promise.all([
      request(app).patch(`${BASE}/${a.id}`).send({ isFiscalYear: true }),
      request(app).patch(`${BASE}/${b.id}`).send({ isFiscalYear: true }),
    ]);
    expect([ra.status, rb.status]).toEqual([200, 200]);
    const marked = await db
      .select()
      .from(schema.periodSets)
      .where(
        and(
          eq(schema.periodSets.organizationId, fx.orgId),
          eq(schema.periodSets.isFiscalYear, true)
        )
      );
    expect(marked).toHaveLength(1);
  });

  it("regenerates the sets that follow the fiscal year when it changes", async () => {
    const quarters = await createOk({
      key: "quarters",
      name: "Quarters",
      definition: QUARTERS,
    });
    // No fiscal year: the calendar year.
    expect(await periodAt(quarters.id, "2025-06-01")).toMatchObject({
      name: "FY2025 Q2",
      start: "2025-04-01",
      end: "2025-06-30",
    });

    const fy = await createOk({
      key: "fy",
      name: "Fiscal year",
      definition: FEB_YEAR,
      isFiscalYear: true,
    });
    expect(await periodAt(quarters.id, "2025-06-01")).toMatchObject({
      name: "FY2026 Q2",
      start: "2025-05-01",
      end: "2025-07-31",
    });

    await request(app)
      .patch(`${BASE}/${fy.id}`)
      .send({
        definition: {
          ...FEB_YEAR,
          anchor: { type: "fixed", startMonth: 4, startDay: 1 },
        },
      })
      .expect(200);
    expect(await periodAt(quarters.id, "2025-06-01")).toMatchObject({
      name: "FY2026 Q1",
      start: "2025-04-01",
      end: "2025-06-30",
    });
    expect((await request(app).get(BASE)).body.payload.fiscalYearKey).toBe(
      "fy"
    );
  });

  it("relabels cycle and listed sets' fiscal years when the fiscal year changes or is deleted", async () => {
    const sprints = await createOk({
      key: "sprints",
      name: "Sprints",
      definition: {
        kind: "pattern",
        unit: "cycle",
        startDate: "2025-01-06",
        lengthDays: 14,
        endDate: null,
        nameTemplate: "Sprint {n}",
      },
    });
    const goal = await createOk({
      key: "goal",
      name: "Goal",
      definition: GOAL,
    });
    const labels = async () => [
      (await periodAt(sprints.id, "2025-06-01")).fiscalYear,
      (await periodAt(goal.id, "2025-06-01")).fiscalYear,
    ];
    expect(await labels()).toEqual([2025, 2025]);

    const fy = await createOk({
      key: "fy",
      name: "Fiscal year",
      definition: FEB_YEAR,
      isFiscalYear: true,
    });
    expect(await labels()).toEqual([2026, 2026]);

    await request(app).delete(`${BASE}/${fy.id}`).expect(204);
    expect(await labels()).toEqual([2025, 2025]);
  });

  it("refuses a fiscal year the following sets can't follow, naming them", async () => {
    const quarters = await createOk({
      key: "quarters",
      name: "Quarters",
      definition: QUARTERS,
    });
    const res = await create({
      key: "retail",
      name: "Retail year",
      definition: RETAIL_YEAR,
      isFiscalYear: true,
    });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.PERIOD_SET_ANCHOR_MISMATCH);
    expect(res.body.details).toEqual({
      sets: [{ id: quarters.id, key: "quarters", name: "Quarters" }],
    });
    // Rolled back whole.
    const list = await request(app).get(BASE);
    expect(
      list.body.payload.periodSets.map((s: { key: string }) => s.key)
    ).toEqual(["quarters"]);
  });

  it("refuses deleting the fiscal year while sets follow it, and falls back to the calendar year when none do", async () => {
    const fy = await createOk({
      key: "fy",
      name: "Fiscal year",
      definition: FEB_YEAR,
      isFiscalYear: true,
    });
    const quarters = await createOk({
      key: "quarters",
      name: "Quarters",
      definition: QUARTERS,
    });
    const refused = await request(app).delete(`${BASE}/${fy.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe(ApiCode.PERIOD_SET_IN_USE);
    expect(refused.body.details).toEqual({
      referrers: [{ type: "period_set", id: quarters.id, name: "Quarters" }],
      hiddenCount: 0,
    });

    await request(app).delete(`${BASE}/${quarters.id}`).expect(204);
    await request(app).delete(`${BASE}/${fy.id}`).expect(204);
    expect((await request(app).get(BASE)).body.payload.fiscalYearKey).toBe(
      "calendar_year"
    );
  });

  it("refuses deleting a set the registry says is in use, until the reference goes", async () => {
    const goal = await createOk({
      key: "goal",
      name: "Goal",
      definition: GOAL,
    });
    const now = Date.now();
    const base = () => ({
      id: generateId(),
      created: now,
      createdBy: fx.ownerId,
    });
    const station = { ...base(), organizationId: fx.orgId, name: "Station" };
    await db.insert(schema.stations).values(station as never);
    const portal = {
      ...base(),
      organizationId: fx.orgId,
      stationId: station.id,
      name: "Portal",
    };
    await db.insert(schema.portals).values(portal as never);
    const pin = {
      ...base(),
      organizationId: fx.orgId,
      stationId: station.id,
      portalId: portal.id,
      name: "Revenue by goal",
      type: "text",
      content: {},
      definerPrincipalType: "user",
      definerPrincipalId: fx.ownerId,
    };
    await db.insert(schema.portalResults).values(pin as never);
    const register = (keys: string[]) =>
      DbService.transaction((tx) =>
        PeriodSetReferenceService.replaceForReferrer(
          fx.orgId,
          "pin",
          pin.id,
          keys,
          tx
        )
      );
    await register(["goal"]);

    const refused = await request(app).delete(`${BASE}/${goal.id}`);
    expect(refused.status).toBe(409);
    expect(refused.body.code).toBe(ApiCode.PERIOD_SET_IN_USE);
    expect(refused.body.details).toEqual({
      referrers: [{ type: "pin", id: pin.id, name: "Revenue by goal" }],
      hiddenCount: 0,
    });

    await register([]);
    await request(app).delete(`${BASE}/${goal.id}`).expect(204);
  });

  it("deletes a set whose only references are from deleted pins", async () => {
    const goal = await createOk({
      key: "goal",
      name: "Goal",
      definition: GOAL,
    });
    const now = Date.now();
    const base = () => ({
      id: generateId(),
      created: now,
      createdBy: fx.ownerId,
    });
    const station = { ...base(), organizationId: fx.orgId, name: "Station" };
    await db.insert(schema.stations).values(station as never);
    const portal = {
      ...base(),
      organizationId: fx.orgId,
      stationId: station.id,
      name: "Portal",
    };
    await db.insert(schema.portals).values(portal as never);
    const pin = {
      ...base(),
      organizationId: fx.orgId,
      stationId: station.id,
      portalId: portal.id,
      name: "Revenue by goal",
      type: "text",
      content: {},
      definerPrincipalType: "user",
      definerPrincipalId: fx.ownerId,
      deleted: now,
      deletedBy: fx.ownerId,
    };
    await db.insert(schema.portalResults).values(pin as never);
    await DbService.transaction((tx) =>
      PeriodSetReferenceService.replaceForReferrer(
        fx.orgId,
        "pin",
        pin.id,
        ["goal"],
        tx
      )
    );

    await request(app).delete(`${BASE}/${goal.id}`).expect(204);
  });

  it("refuses dates outside 1949–2149 in cycles and lists", async () => {
    const cycle = (startDate: string) => ({
      key: "c",
      name: "C",
      definition: {
        kind: "pattern",
        unit: "cycle",
        startDate,
        lengthDays: 7,
        endDate: null,
        nameTemplate: "W{n}",
      },
    });
    expect((await create(cycle("1000-01-01"))).status).toBe(400);
    expect((await create(cycle("2200-01-01"))).status).toBe(400);
    const listed = await create({
      key: "l",
      name: "L",
      definition: {
        kind: "listed",
        periods: [{ name: "Far", start: "2150-01-01", end: "2150-12-31" }],
      },
    });
    expect(listed.status).toBe(400);
  });

  it("windows GET /:id/periods and returns at most 500, saying when it cut", async () => {
    const weeks = await createOk({
      key: "weeks",
      name: "Weeks",
      definition: WEEKS,
    });
    const all = await request(app).get(`${BASE}/${weeks.id}/periods`);
    expect(all.status).toBe(200);
    expect(all.body.payload.periods).toHaveLength(500);
    expect(all.body.payload.truncated).toBe(true);
    expect(
      all.body.payload.periods[0].start < all.body.payload.periods[1].start
    ).toBe(true);

    const window = await request(app)
      .get(`${BASE}/${weeks.id}/periods`)
      .query({ from: "2025-03-01", to: "2025-03-14" });
    expect(window.body.payload.periods.length).toBeGreaterThanOrEqual(2);
    expect(window.body.payload.periods.length).toBeLessThanOrEqual(3);
    expect(window.body.payload.truncated).toBe(false);

    const bad = await request(app)
      .get(`${BASE}/${weeks.id}/periods`)
      .query({ from: "2025-03-14", to: "2025-03-01" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe(ApiCode.PERIOD_SET_INVALID_QUERY);
  });

  it("counts the stored periods of each set", async () => {
    await createOk({ key: "quarters", name: "Quarters", definition: QUARTERS });
    const [row] = await db.execute<{ n: number }>(
      sql`SELECT count(*)::int AS n FROM period_set_periods WHERE organization_id = ${fx.orgId}`
    );
    // 200 fiscal years × 4.
    expect(Number(row!.n)).toBe(800);
  });
});
