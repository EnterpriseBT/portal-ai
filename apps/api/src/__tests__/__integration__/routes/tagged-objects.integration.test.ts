/**
 * #1082: `GET /api/entity-tags/:id/objects` lists the objects carrying a tag
 * that the caller can read, across every taggable type, with a total over
 * only those. An unknown, other-org, deleted or unreadable tag is a 404.
 *
 * Fixture (as tag-usage's): a member owns one object of each type ("mine"),
 * the owner another set ("owners"), all tagged "Shared". The member can't
 * read the owner's set. A member holds no tag permission by default, so the
 * member tests grant tag read; the unreadable-tag test doesn't.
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

import { TAG_TARGET_TYPES, type TagTargetType } from "@portalai/core/models";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { EntityTagAssignmentsRepository } from "../../../db/repositories/entity-tag-assignments.repository.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  allowForUser,
  generateId,
  seedTenancyFixture,
  teardownOrg,
  type TenancyFixture,
} from "../utils/application.util.js";
import { seedTag, seedTagTargets } from "../utils/tag-targets.util.js";

const OWNER_SUB = "auth0|tagged-objects-owner";
const MEMBER_SUB = "auth0|tagged-objects-member";
const OTHER_SUB = "auth0|tagged-objects-other";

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

interface Listed {
  objects: { type: TagTargetType; id: string; name: string }[];
  total: number;
  limit: number;
  offset: number;
}

describe("GET /api/entity-tags/:id/objects (#1082)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let fx!: TenancyFixture;
  let shared!: string;
  let mine!: Record<TagTargetType, string>;
  let owners!: Record<TagTargetType, string>;
  const repo = new EntityTagAssignmentsRepository();

  const tagAll = async (targets: Record<TagTargetType, string>) => {
    for (const type of TAG_TARGET_TYPES) {
      await repo.insertIfAbsent(
        { type, id: targets[type] },
        shared,
        {
          id: generateId(),
          organizationId: fx.orgId,
          created: Date.now(),
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        },
        db as DbClient
      );
    }
  };

  const grantTagRead = () =>
    allowForUser(db, {
      organizationId: fx.orgId,
      userId: fx.memberId,
      verb: "read",
      resourceType: "tag",
    });

  const list = (tagId: string, query = "") =>
    request(app).get(`/api/entity-tags/${tagId}/objects${query}`);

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
    shared = await seedTag(db, fx.orgId, fx.ownerId, "Shared");
    mine = await seedTagTargets(db, fx.orgId, fx.memberId, "mine");
    owners = await seedTagTargets(db, fx.orgId, fx.ownerId, "owners");
    await tagAll(mine);
    await tagAll(owners);
    currentSub = OWNER_SUB;
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("lists every tagged object for the owner, with the total", async () => {
    const res = await list(shared);
    expect(res.status).toBe(200);
    const body = res.body.payload as Listed;
    expect(body.total).toBe(10);
    expect(body.limit).toBe(20);
    expect(body.offset).toBe(0);
    expect(body.objects.map((o) => o.id).sort()).toEqual(
      [...Object.values(mine), ...Object.values(owners)].sort()
    );
  });

  it("pages, with the total over every match", async () => {
    const res = await list(shared, "?limit=3&offset=3");
    expect(res.status).toBe(200);
    const body = res.body.payload as Listed;
    expect(body.objects).toHaveLength(3);
    expect(body.total).toBe(10);
  });

  it("lists only the objects a member can read, and counts only those", async () => {
    await grantTagRead();
    currentSub = MEMBER_SUB;
    const res = await list(shared);
    expect(res.status).toBe(200);
    const body = res.body.payload as Listed;
    const ids = body.objects.map((o) => o.id);
    for (const id of Object.values(owners)) expect(ids).not.toContain(id);
    for (const id of Object.values(mine)) expect(ids).toContain(id);
    expect(body.total).toBe(ids.length);

    // The chips' counts and the list agree.
    const usage = await request(app).get("/api/entity-tags?include=usage");
    const row = (
      usage.body.payload.entityTags as {
        id: string;
        usage: Record<string, number>;
      }[]
    ).find((t) => t.id === shared)!;
    expect(Object.values(row.usage).reduce((a, b) => a + b, 0)).toBe(
      body.total
    );
  });

  it("is a 404 for a tag the caller can't read", async () => {
    currentSub = MEMBER_SUB;
    const res = await list(shared);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.ENTITY_TAG_NOT_FOUND);
  });

  it("is a 404 for another org's tag", async () => {
    const far = await seedTag(db, fx.otherOrgId, fx.otherOwnerId, "Far");
    const res = await list(far);
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.ENTITY_TAG_NOT_FOUND);
  });

  it("is a 404 for a deleted or unknown tag", async () => {
    await db
      .update(schema.entityTags)
      .set({ deleted: Date.now(), deletedBy: "SYSTEM_TEST" })
      .where(eq(schema.entityTags.id, shared));
    expect((await list(shared)).status).toBe(404);
    expect((await list(generateId())).status).toBe(404);
  });

  it("refuses a malformed query", async () => {
    const res = await list(shared, "?limit=abc");
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.ENTITY_TAG_INVALID_QUERY);
  });

  it("accepts the pagination toolbar's sort keys", async () => {
    const res = await list(shared, "?sortBy=created&sortOrder=asc");
    expect(res.status).toBe(200);
  });

  it("narrows the objects and the total with search", async () => {
    const res = await list(shared, "?search=MINE");
    expect(res.status).toBe(200);
    const body = res.body.payload as Listed;
    expect(body.total).toBe(5);
    expect(body.objects.map((o) => o.id).sort()).toEqual(
      Object.values(mine).sort()
    );
  });
});
