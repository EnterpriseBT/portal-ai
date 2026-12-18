/**
 * #1248: a pin that runs as a group.
 *
 * Its data is the group's own access, whoever reads it: a reader with no
 * access of their own sees exactly what the group sees, membership changes
 * nothing, and only the group's own grants and policies move it. A statement
 * that needs a caller (`created_by_caller`) grants a group nothing. Once the
 * group is deleted the pin answers 422: the reason for a caller who can
 * choose whose access it runs with, a neutral state for everyone else.
 *
 * The group-definer row is written directly; choosing a group through the API
 * arrives with the definer route.
 */
import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { and, eq } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  audit as base,
  seedPinDealsFixture,
  BIG_DEALS_SQL as BIG,
  ALL_DEALS_SQL as ALL,
  type PinDealsFixture,
} from "../utils/pin-deals-fixture.util.js";

const OWNER_SUB = `auth0|group-exec-owner-${generateId().slice(0, 8)}`;
const MEMBER_SUB = `auth0|group-exec-member-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|group-exec-reader-${generateId().slice(0, 8)}`;
let currentSub = OWNER_SUB;

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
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

type Db = ReturnType<typeof drizzle>;

describe("a pin that runs as a group (#1248)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let fx!: PinDealsFixture;
  let orgId!: string;
  let ownerId!: string;
  let readerId!: string;
  let groupId!: string;
  let bigDealsViewId!: string;
  let allDealsViewId!: string;

  const typed = () => db as Db;

  /** A custom policy with one `read curated_view` statement, on the group. */
  const attachGroupPolicy = async (statement: {
    resourceId: string | null;
    condition: "created_by_caller" | null;
  }) => {
    const now = Date.now();
    const policyId = generateId();
    await typed()
      .insert(schema.permissionPolicies)
      .values({
        ...base(now, ownerId),
        id: policyId,
        organizationId: orgId,
        name: `Group views ${policyId.slice(0, 6)}`,
        kind: "custom",
        description: null,
      } as never);
    await typed()
      .insert(schema.permissionStatements)
      .values({
        ...base(now, ownerId),
        id: generateId(),
        organizationId: orgId,
        policyId,
        effect: "allow",
        verb: "read",
        resourceType: "curated_view",
        resourceId: statement.resourceId,
        condition: statement.condition,
      } as never);
    await typed()
      .insert(schema.policyAttachments)
      .values({
        ...base(now, ownerId),
        id: generateId(),
        organizationId: orgId,
        policyId,
        principalType: "group",
        principalId: groupId,
      } as never);
  };

  /** A pin over `sqlText` created by the owner, running as the group, shared
   *  with the reader (read only: no write, no publish). */
  const groupPin = async (sqlText: string) => {
    const pinId = await fx.insertPin({
      sql: sqlText,
      createdBy: ownerId,
      definer: { type: "group", id: groupId },
    });
    await fx.grantRead("user", readerId, "pin", pinId);
    return pinId;
  };

  const readData = (pinId: string, as: "owner" | "reader") => {
    currentSub = as === "owner" ? OWNER_SUB : READER_SUB;
    return request(app).get(`/api/portal-results/${pinId}/data`);
  };

  const rowsOf = async (pinId: string, as: "owner" | "reader") => {
    const res = await readData(pinId, as);
    expect(res.status).toBe(200);
    expect(res.body.payload.kind).toBe("inline");
    return (res.body.payload.rows as Array<{ name: string }>).map(
      (r) => r.name
    );
  };

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
    wideTableStatementCache.clear();
    await teardownOrg(typed());
    currentSub = OWNER_SUB;
    fx = await seedPinDealsFixture(db, {
      owner: OWNER_SUB,
      member: MEMBER_SUB,
      reader: READER_SUB,
    });
    ({ orgId, ownerId, readerId, groupId, bigDealsViewId, allDealsViewId } =
      fx);
  });

  afterEach(async () => {
    await fx.cleanup();
    wideTableStatementCache.clear();
    await connection.end();
  });

  it("serves the group's data to every reader, including one with no access of their own", async () => {
    const pinId = await groupPin(BIG);
    expect(await rowsOf(pinId, "reader")).toEqual(["big"]);
    expect(await rowsOf(pinId, "owner")).toEqual(["big"]);
  });

  it("names the group as whose access the pin runs with", async () => {
    const pinId = await groupPin(BIG);
    for (const as of ["owner", "reader"] as const) {
      currentSub = as === "owner" ? OWNER_SUB : READER_SUB;
      const res = await request(app)
        .get(`/api/portal-results/${pinId}`)
        .expect(200);
      expect(res.body.payload.portalResult).toMatchObject({
        mode: "group",
        definer: { id: groupId, displayName: "Sales" },
        viewerIsDefiner: false,
      });
    }
  });

  it("doesn't change when a member joins or leaves the group", async () => {
    const pinId = await groupPin(BIG);
    const membershipId = generateId();
    await typed()
      .insert(schema.userGroup)
      .values({
        ...base(Date.now(), ownerId),
        id: membershipId,
        organizationId: orgId,
        userId: ownerId,
        groupId,
      } as never);
    expect(await rowsOf(pinId, "reader")).toEqual(["big"]);
    await typed()
      .delete(schema.userGroup)
      .where(eq(schema.userGroup.id, membershipId));
    expect(await rowsOf(pinId, "reader")).toEqual(["big"]);
  });

  it("follows the group's own grants: revoking its view empties the pin", async () => {
    const pinId = await groupPin(BIG);
    await typed()
      .delete(schema.permissionGrants)
      .where(
        and(
          eq(schema.permissionGrants.principalId, groupId),
          eq(schema.permissionGrants.resourceId, bigDealsViewId)
        )
      );
    const reader = await readData(pinId, "reader");
    expect(reader.status).toBe(422);
    expect(reader.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
    const owner = await readData(pinId, "owner");
    expect(owner.status).toBe(422);
    expect(owner.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST);
    expect(owner.body.message).toMatch(/^The group /);
  });

  it("follows the group's policies: one granting another view opens it", async () => {
    const pinId = await groupPin(ALL);
    expect((await readData(pinId, "reader")).status).toBe(422);
    await attachGroupPolicy({ resourceId: allDealsViewId, condition: null });
    expect(await rowsOf(pinId, "reader")).toEqual(["big", "small"]);
  });

  it("gets nothing from a statement that needs a caller (created_by_caller)", async () => {
    const pinId = await groupPin(ALL);
    await attachGroupPolicy({
      resourceId: null,
      condition: "created_by_caller",
    });
    const res = await readData(pinId, "reader");
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
  });

  describe("once the group is deleted", () => {
    const deleteGroup = () =>
      typed()
        .update(schema.groups)
        .set({ deleted: Date.now(), deletedBy: ownerId } as never)
        .where(eq(schema.groups.id, groupId));

    it("reports the group as deleted to its readers", async () => {
      const pinId = await groupPin(BIG);
      await deleteGroup();
      currentSub = READER_SUB;
      const res = await request(app)
        .get(`/api/portal-results/${pinId}`)
        .expect(200);
      expect(res.body.payload.portalResult).toMatchObject({
        mode: "group",
        definer: { id: groupId, displayName: "", deleted: true },
      });
    });

    it("tells a caller who can choose whose access it runs with", async () => {
      const pinId = await groupPin(BIG);
      await deleteGroup();
      const res = await readData(pinId, "owner");
      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_GROUP_DELETED);
    });

    it("serves data again once it runs with someone's access", async () => {
      const pinId = await groupPin(BIG);
      await deleteGroup();
      currentSub = OWNER_SUB;
      await request(app)
        .put(`/api/portal-results/${pinId}/definer`)
        .send({ type: "user" })
        .expect(200);
      expect(await rowsOf(pinId, "reader")).toEqual(["big"]);
    });

    it("shows any other reader the neutral state", async () => {
      const pinId = await groupPin(BIG);
      await deleteGroup();
      const res = await readData(pinId, "reader");
      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
    });
  });
});
