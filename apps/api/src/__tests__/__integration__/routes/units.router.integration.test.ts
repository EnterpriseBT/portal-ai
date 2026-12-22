/**
 * #1349: `/api/units`. Members read; adding a unit needs `org.write` or the
 * column-definition create rule; renaming and deleting need `org.write`.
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
import { and, eq } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  allowForUser,
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";

const OWNER_SUB = "auth0|units-owner";
const MEMBER_SUB = "auth0|units-member";
const OTHER_SUB = "auth0|units-other-owner";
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

const BASE = "/api/units";
const DESK = { key: "desk", label: "Desks", suffix: "desks" };

describe("/api/units (#1349)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let fx: TenancyFixture;

  const as = (sub: string) => {
    currentSub = sub;
  };
  const create = (body: Record<string, unknown>) =>
    request(app).post(BASE).send(body);
  const createOk = async (body: Record<string, unknown> = DESK) => {
    const res = await create(body);
    expect(res.status).toBe(201);
    return res.body.payload.unit as { id: string; key: string };
  };
  const auditFor = async (action: string) => {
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
      if (found.length > 0) return found;
      await new Promise((r) => setTimeout(r, 75));
    }
    throw new Error(`${action} audit entry never landed`);
  };
  const columnUsing = async (
    unitId: string,
    opts: { createdBy?: string; label?: string } = {}
  ) => {
    const id = generateId();
    await db.insert(schema.columnDefinitions).values({
      id,
      organizationId: fx.orgId,
      key: `c_${id.replace(/-/g, "").slice(0, 8)}`,
      label: opts.label ?? "Desk count",
      type: "number",
      system: false,
      unitOrgUnitId: unitId,
      created: Date.now(),
      createdBy: opts.createdBy ?? fx.ownerId,
    } as never);
    return id;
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

  it("adds, lists, renames and deletes a unit, with audit entries", async () => {
    const unit = await createOk();
    await auditFor("unit.create");

    const list = await request(app).get(BASE);
    expect(list.status).toBe(200);
    expect(list.body.payload).toMatchObject({
      total: 1,
      units: [{ key: "desk", label: "Desks", suffix: "desks" }],
    });

    const renamed = await request(app)
      .patch(`${BASE}/${unit.id}`)
      .send({ label: "Workstations" });
    expect(renamed.status).toBe(200);
    expect(renamed.body.payload.unit).toMatchObject({
      key: "desk",
      label: "Workstations",
    });
    const [updated] = await auditFor("unit.update");
    expect(updated.metadata).toMatchObject({ before: { label: "Desks" } });

    const del = await request(app).delete(`${BASE}/${unit.id}`);
    expect(del.status).toBe(204);
    await auditFor("unit.delete");
    expect((await request(app).get(BASE)).body.payload.total).toBe(0);
  });

  it("searches by label or key", async () => {
    await createOk();
    await createOk({ key: "bed", label: "Beds", suffix: "beds" });
    const res = await request(app).get(BASE).query({ search: "BED" });
    expect(res.body.payload.units.map((u: { key: string }) => u.key)).toEqual([
      "bed",
    ]);
  });

  it("lets any member list units", async () => {
    await createOk();
    as(MEMBER_SUB);
    const res = await request(app).get(BASE);
    expect(res.status).toBe(200);
    expect(res.body.payload.total).toBe(1);
  });

  it("refuses a plain member's add, naming the permission", async () => {
    as(MEMBER_SUB);
    const res = await create(DESK);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
  });

  it("lets a member who can create column definitions add a unit", async () => {
    await allowForUser(db, {
      organizationId: fx.orgId,
      userId: fx.memberId,
      verb: "write",
      resourceType: "column_definition",
    });
    as(MEMBER_SUB);
    expect((await create(DESK)).status).toBe(201);
  });

  it("needs org.write to rename or delete, even for a column creator", async () => {
    const unit = await createOk();
    await allowForUser(db, {
      organizationId: fx.orgId,
      userId: fx.memberId,
      verb: "write",
      resourceType: "column_definition",
    });
    as(MEMBER_SUB);
    const patch = await request(app)
      .patch(`${BASE}/${unit.id}`)
      .send({ label: "X" });
    expect(patch.status).toBe(403);
    const del = await request(app).delete(`${BASE}/${unit.id}`);
    expect(del.status).toBe(403);
  });

  it("answers 404 for another organization's unit", async () => {
    const unit = await createOk();
    as(OTHER_SUB);
    const patch = await request(app)
      .patch(`${BASE}/${unit.id}`)
      .send({ label: "Mine" });
    expect(patch.status).toBe(404);
    expect(patch.body.code).toBe(ApiCode.UNIT_NOT_FOUND);
    const del = await request(app).delete(`${BASE}/${unit.id}`);
    expect(del.status).toBe(404);
    expect((await request(app).get(BASE)).body.payload.total).toBe(0);
  });

  it("refuses a built-in unit's key, a currency code, and a taken key", async () => {
    for (const key of ["sqft", "usd", "eur"]) {
      const res = await create({ ...DESK, key });
      expect(res.status).toBe(409);
      expect(res.body.code).toBe(ApiCode.UNIT_KEY_RESERVED);
    }
    await createOk();
    const taken = await create(DESK);
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe(ApiCode.UNIT_KEY_TAKEN);
  });

  it("refuses a malformed body and a key in a rename", async () => {
    const bad = await create({ key: "Desk", label: "Desks", suffix: "desks" });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe(ApiCode.UNIT_INVALID_PAYLOAD);
    const unit = await createOk();
    const rekey = await request(app)
      .patch(`${BASE}/${unit.id}`)
      .send({ key: "table" });
    expect(rekey.status).toBe(400);
    expect(rekey.body.code).toBe(ApiCode.UNIT_INVALID_PAYLOAD);
  });

  it("refuses deleting a unit in use, naming the columns", async () => {
    const unit = await createOk();
    const columnId = await columnUsing(unit.id, { label: "Desk count" });
    const res = await request(app).delete(`${BASE}/${unit.id}`);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.UNIT_IN_USE);
    expect(res.body.details).toEqual({
      referrers: [
        { type: "column_definition", id: columnId, name: "Desk count" },
      ],
      hiddenCount: 0,
    });
  });

  it("deletes once the only column using it is deleted", async () => {
    const unit = await createOk();
    const columnId = await columnUsing(unit.id);
    await db
      .update(schema.columnDefinitions)
      .set({ deleted: Date.now(), deletedBy: fx.ownerId })
      .where(eq(schema.columnDefinitions.id, columnId));
    expect((await request(app).delete(`${BASE}/${unit.id}`)).status).toBe(204);
  });
});
