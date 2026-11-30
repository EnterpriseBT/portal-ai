/**
 * #1083: `GET /api/jobs?mine=true` lists only the caller's jobs, and
 * `include=target` names the object each job ran on (its first lock scope),
 * only when that object is live, in the caller's org and readable to them.
 * Otherwise `target` is null. A job whose payload is redacted (#692) has
 * its scopes emptied too, so it never gets a target.
 *
 * Fixture: the owner and the member each own a connector and an entity
 * (`seedTagTargets`). The member can't read the owner's.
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
import { eq } from "drizzle-orm";

import type { TagTargetType } from "@portalai/core/models";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";
import { seedTagTargets } from "../utils/tag-targets.util.js";

const OWNER_SUB = "auth0|jobs-mine-owner";
const MEMBER_SUB = "auth0|jobs-mine-member";
const OTHER_SUB = "auth0|jobs-mine-other";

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

interface Row {
  id: string;
  createdBy: string;
  metadata: Record<string, unknown>;
  lockScopes: string[];
  target?: { kind: string; id: string; name: string } | null;
}

describe("GET /api/jobs?mine=true&include=target (#1083)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let fx!: TenancyFixture;
  let mine!: Record<TagTargetType, string>;
  let owners!: Record<TagTargetType, string>;
  let far!: Record<TagTargetType, string>;

  const job = async (
    orgId: string,
    createdBy: string,
    lockScopes: string[],
    overrides: Record<string, unknown> = {}
  ) => {
    const row = {
      id: generateId(),
      organizationId: orgId,
      type: "connector_sync",
      status: "failed",
      progress: 0,
      metadata: { note: "secret" },
      result: null,
      error: "boom",
      startedAt: null,
      completedAt: null,
      bullJobId: null,
      attempts: 1,
      maxAttempts: 3,
      lockScopes,
      created: Date.now(),
      createdBy,
      updated: Date.now(),
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      ...overrides,
    };
    await db.insert(schema.jobs).values(row as never);
    return row.id;
  };

  const list = async (query: string) => {
    const res = await request(app).get(`/api/jobs${query}`);
    return res;
  };
  const byId = (rows: Row[], id: string) => rows.find((r) => r.id === id);

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
    fx = await seedTenancyFixture(db, {
      owner: OWNER_SUB,
      member: MEMBER_SUB,
      otherOwner: OTHER_SUB,
    });
    mine = await seedTagTargets(db, fx.orgId, fx.memberId, "Member CRM");
    owners = await seedTagTargets(db, fx.orgId, fx.ownerId, "Owner CRM");
    far = await seedTagTargets(db, fx.otherOrgId, fx.otherOwnerId, "Far CRM");
    currentSub = OWNER_SUB;
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("mine=true lists only the caller's jobs", async () => {
    const memberJob = await job(fx.orgId, fx.memberId, []);
    const ownerJob = await job(fx.orgId, fx.ownerId, []);

    currentSub = MEMBER_SUB;
    const asMember = (await list("?mine=true")).body.payload;
    expect(asMember.jobs.map((j: Row) => j.id)).toEqual([memberJob]);
    expect(asMember.total).toBe(1);

    // The owner reads every job, but mine still narrows to their own.
    currentSub = OWNER_SUB;
    const asOwner = (await list("?mine=true")).body.payload;
    expect(asOwner.jobs.map((j: Row) => j.id)).toEqual([ownerJob]);
    const all = (await list("")).body.payload;
    expect(all.total).toBe(2);
  });

  it("refuses a mine other than true", async () => {
    const res = await list("?mine=yes");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.JOB_INVALID_QUERY);
  });

  it("names a connector and an entity target", async () => {
    const onInstance = await job(fx.orgId, fx.memberId, [
      `instance:${mine.connector_instance}`,
    ]);
    const onEntity = await job(fx.orgId, fx.memberId, [
      `entity:${mine.entity}`,
    ]);
    currentSub = MEMBER_SUB;
    const rows = (await list("?mine=true&include=target")).body.payload
      .jobs as Row[];
    expect(byId(rows, onInstance)?.target).toEqual({
      kind: "connector_instance",
      id: mine.connector_instance,
      name: "Member CRM",
    });
    expect(byId(rows, onEntity)?.target).toEqual({
      kind: "entity",
      id: mine.entity,
      name: "Member CRM",
    });
  });

  it("gives no target for an unreadable, deleted or other-org object, or no scope", async () => {
    const unreadable = await job(fx.orgId, fx.memberId, [
      `instance:${owners.connector_instance}`,
    ]);
    const forged = await job(fx.orgId, fx.memberId, [
      `instance:${far.connector_instance}`,
    ]);
    const deletedEntity = await job(fx.orgId, fx.memberId, [
      `entity:${mine.entity}`,
    ]);
    const noScope = await job(fx.orgId, fx.memberId, [], {
      type: "sql_query",
    });
    await db
      .update(schema.connectorEntities)
      .set({ deleted: Date.now(), deletedBy: "SYSTEM_TEST" })
      .where(eq(schema.connectorEntities.id, mine.entity));

    currentSub = MEMBER_SUB;
    const rows = (await list("?mine=true&include=target")).body.payload
      .jobs as Row[];
    for (const id of [unreadable, forged, deletedEntity, noScope]) {
      expect(byId(rows, id)?.target).toBeNull();
    }
    // The scopes stay, so the web can tell "gone" from "ran on nothing".
    expect(byId(rows, unreadable)?.lockScopes).toEqual([
      `instance:${owners.connector_instance}`,
    ]);
    expect(byId(rows, noScope)?.lockScopes).toEqual([]);
  });

  it("never names the object of another creator's redacted job", async () => {
    const ownerJob = await job(fx.orgId, fx.ownerId, [
      `instance:${mine.connector_instance}`,
    ]);
    currentSub = MEMBER_SUB;
    const row = byId(
      (await list("?include=target")).body.payload.jobs as Row[],
      ownerJob
    );
    expect(row?.metadata).toEqual({});
    expect(row?.lockScopes).toEqual([]);
    expect(row?.target).toBeNull();
  });

  it("leaves target off without include=target", async () => {
    await job(fx.orgId, fx.memberId, [`instance:${mine.connector_instance}`]);
    currentSub = MEMBER_SUB;
    const rows = (await list("?mine=true")).body.payload.jobs as Row[];
    expect(rows[0]).not.toHaveProperty("target");
  });
});
