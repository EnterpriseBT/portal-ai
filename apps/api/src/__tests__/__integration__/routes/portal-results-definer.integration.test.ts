/**
 * #1248: `PUT /api/portal-results/:id/definer` and its preview.
 *
 * A member may run their own pin as a group they belong to: they need
 * `publish` on the pin, membership, read on the group, and every view the
 * group reads must be one they read too. Each refusal names what's missing,
 * every change is audited, and a publish serializes with the group's delete
 * through the group's principal lock.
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
import { and, eq, sql } from "drizzle-orm";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { GrantService } from "../../../services/grant.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import { eventually } from "../utils/eventually.util.js";
import {
  audit,
  seedPinDealsFixture,
  BIG_DEALS_SQL,
  ALL_DEALS_SQL,
  type PinDealsFixture,
} from "../utils/pin-deals-fixture.util.js";

const OWNER_SUB = `auth0|definer-owner-${generateId().slice(0, 8)}`;
const MEMBER_SUB = `auth0|definer-member-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|definer-reader-${generateId().slice(0, 8)}`;
let currentSub = MEMBER_SUB;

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
type As = "owner" | "member" | "reader";
const SUBS: Record<As, string> = {
  owner: OWNER_SUB,
  member: MEMBER_SUB,
  reader: READER_SUB,
};

describe("choosing whose access a pin runs with (#1248)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let fx!: PinDealsFixture;

  const typed = () => db as Db;

  /** The member's own pin over big deals, running as the member. */
  const memberPin = (sqlText = BIG_DEALS_SQL) =>
    fx.insertPin({
      sql: sqlText,
      createdBy: fx.memberId,
      definer: { type: "user", id: fx.memberId },
    });

  const put = (pinId: string, body: unknown, as: As = "member") => {
    currentSub = SUBS[as];
    return request(app)
      .put(`/api/portal-results/${pinId}/definer`)
      .send(body as object);
  };

  const preview = (pinId: string, body: unknown, as: As = "member") => {
    currentSub = SUBS[as];
    return request(app)
      .post(`/api/portal-results/${pinId}/definer/preview`)
      .send(body as object);
  };

  const definerOf = async (pinId: string) => {
    const [row] = await typed()
      .select({
        type: schema.portalResults.definerPrincipalType,
        id: schema.portalResults.definerPrincipalId,
      })
      .from(schema.portalResults)
      .where(eq(schema.portalResults.id, pinId));
    return row;
  };

  const asGroup = () => ({ type: "group", groupId: fx.groupId });

  /** An admin's deny on the member: one `deny read <type>:<id>` statement. */
  const denyMember = async (
    resourceType: "group" | "curated_view",
    resourceId: string
  ) => {
    const policyId = generateId();
    const now = Date.now();
    await typed()
      .insert(schema.permissionPolicies)
      .values({
        ...audit(now, fx.ownerId),
        id: policyId,
        organizationId: fx.orgId,
        name: `Deny ${policyId.slice(0, 6)}`,
        kind: "custom",
        description: null,
      } as never);
    await typed()
      .insert(schema.permissionStatements)
      .values({
        ...audit(now, fx.ownerId),
        id: generateId(),
        organizationId: fx.orgId,
        policyId,
        effect: "deny",
        verb: "read",
        resourceType,
        resourceId,
        condition: null,
      } as never);
    await typed()
      .insert(schema.policyAttachments)
      .values({
        ...audit(now, fx.ownerId),
        id: generateId(),
        organizationId: fx.orgId,
        policyId,
        principalType: "user",
        principalId: fx.memberId,
      } as never);
  };

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 6 });
    db = drizzle(connection, { schema });
    wideTableStatementCache.clear();
    await teardownOrg(typed());
    fx = await seedPinDealsFixture(db, {
      owner: OWNER_SUB,
      member: MEMBER_SUB,
      reader: READER_SUB,
    });
  });

  afterEach(async () => {
    await fx.cleanup();
    wideTableStatementCache.clear();
    await connection.end();
  });

  it("lets a member run their own pin as a group they belong to", async () => {
    const pinId = await memberPin();
    await fx.addToGroup(fx.memberId);
    const res = await put(pinId, asGroup()).expect(200);
    expect(res.body.payload.portalResult).toMatchObject({
      id: pinId,
      mode: "group",
      definer: { id: fx.groupId, displayName: "Sales" },
      viewerIsDefiner: false,
    });
    expect(await definerOf(pinId)).toEqual({
      type: "group",
      id: fx.groupId,
    });
  });

  it("refuses a reader without publish on the pin", async () => {
    const pinId = await memberPin();
    await fx.grantRead("user", fx.readerId, "pin", pinId);
    const res = await put(pinId, { type: "user" }, "reader").expect(403);
    expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    expect(res.body.message).toMatch(/whose access/);
    expect(await definerOf(pinId)).toEqual({ type: "user", id: fx.memberId });
  });

  it("refuses a group the caller isn't in", async () => {
    const pinId = await memberPin();
    const res = await put(pinId, asGroup()).expect(403);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER);
    expect(res.body.message).toMatch(/Sales/);
  });

  it("answers a group the caller can't read as absent", async () => {
    const pinId = await memberPin();
    await fx.addToGroup(fx.memberId);
    // An admin hides the group from the member: deny read group:<id>.
    await denyMember("group", fx.groupId);
    const res = await put(pinId, asGroup()).expect(404);
    expect(res.body.code).toBe(ApiCode.GROUP_NOT_FOUND);
    // And a group id from nowhere reads the same.
    const missing = await put(pinId, {
      type: "group",
      groupId: generateId(),
    }).expect(404);
    expect(missing.body.code).toBe(ApiCode.GROUP_NOT_FOUND);
  });

  // A member inherits their groups' access, so a group can only exceed them
  // through a deny on the member: the deny must not be bypassed by
  // publishing as the group.
  it("refuses a group that reads a view the caller is denied, naming it", async () => {
    const pinId = await memberPin();
    await fx.addToGroup(fx.memberId);
    await fx.grantRead("group", fx.groupId, "curated_view", fx.allDealsViewId);
    await denyMember("curated_view", fx.allDealsViewId);
    const res = await put(pinId, asGroup()).expect(403);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER);
    expect(res.body.details).toEqual({ views: ["All deals"] });
    expect(res.body.message).toMatch(/All deals/);
    expect(await definerOf(pinId)).toEqual({ type: "user", id: fx.memberId });
  });

  it("runs a group pin as the caller again (unpublish)", async () => {
    const pinId = await memberPin();
    await fx.addToGroup(fx.memberId);
    await put(pinId, asGroup()).expect(200);
    const res = await put(pinId, { type: "user" }).expect(200);
    expect(res.body.payload.portalResult).toMatchObject({
      mode: "user",
      definer: { id: fx.memberId },
      viewerIsDefiner: true,
    });
  });

  it("refuses a malformed body", async () => {
    const pinId = await memberPin();
    const bad = await put(pinId, { type: "group" }).expect(400);
    expect(bad.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_INVALID_PAYLOAD);
  });

  it("audits every change, from and to", async () => {
    const pinId = await memberPin();
    await fx.addToGroup(fx.memberId);
    await put(pinId, asGroup()).expect(200);
    await put(pinId, { type: "user" }).expect(200);
    const rows = await eventually(
      () =>
        typed()
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.action, "pin.definer.change"),
              eq(schema.auditLog.targetId, pinId)
            )
          ),
      (r) => r.length >= 2
    );
    const metadata = rows
      .sort((a, b) => a.created - b.created)
      .map((r) => r.metadata);
    expect(metadata).toEqual([
      {
        from: { type: "user", id: fx.memberId },
        to: { type: "group", id: fx.groupId },
      },
      {
        from: { type: "group", id: fx.groupId },
        to: { type: "user", id: fx.memberId },
      },
    ]);
    expect(rows.every((r) => r.userId === fx.memberId)).toBe(true);
  });

  it("writes and audits nothing for the access the pin already has", async () => {
    const pinId = await memberPin();
    const res = await put(pinId, { type: "user" }).expect(200);
    expect(res.body.payload.portalResult).toMatchObject({ mode: "user" });
    // A real change after it, so the audit write has had its turn.
    await fx.addToGroup(fx.memberId);
    await put(pinId, asGroup()).expect(200);
    const rows = await eventually(
      () =>
        typed()
          .select()
          .from(schema.auditLog)
          .where(
            and(
              eq(schema.auditLog.action, "pin.definer.change"),
              eq(schema.auditLog.targetId, pinId)
            )
          ),
      (r) => r.length >= 1
    );
    expect(rows.map((r) => r.metadata)).toEqual([
      {
        from: { type: "user", id: fx.memberId },
        to: { type: "group", id: fx.groupId },
      },
    ]);
  });

  it("refuses to change a pin with no query to run, and audits nothing", async () => {
    const pinId = await fx.insertPin({
      sql: "",
      type: "text",
      createdBy: fx.memberId,
      definer: { type: "user", id: fx.memberId },
    });
    for (const body of [{ type: "user" }, { type: "viewer" }]) {
      const res = await put(pinId, body).expect(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_NOT_REEXECUTABLE);
    }
    await fx.addToGroup(fx.memberId);
    const res = await put(pinId, asGroup()).expect(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_NOT_REEXECUTABLE);
    expect(await definerOf(pinId)).toEqual({ type: "user", id: fx.memberId });
    const rows = await typed()
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.targetId, pinId));
    expect(rows).toEqual([]);
  });

  describe("against a group delete", () => {
    it("waits for a delete holding the group's lock, then refuses the gone group", async () => {
      const pinId = await memberPin();
      await fx.addToGroup(fx.memberId);
      let publish!: Promise<request.Response>;
      await typed().transaction(async (tx) => {
        await GrantService.lockPrincipal(
          tx as never,
          fx.orgId,
          "group",
          fx.groupId,
          "exclusive"
        );
        publish = put(pinId, asGroup()).then((r) => r);
        // The publish is now waiting on the lock.
        await eventually(
          () =>
            typed().execute(
              sql`SELECT 1 FROM pg_locks WHERE locktype = 'advisory' AND NOT granted`
            ),
          (r) => (r as unknown as unknown[]).length > 0
        );
        await tx
          .update(schema.groups)
          .set({ deleted: Date.now(), deletedBy: fx.ownerId } as never)
          .where(eq(schema.groups.id, fx.groupId));
      });
      const res = await publish;
      expect(res.status).toBe(404);
      expect(res.body.code).toBe(ApiCode.GROUP_NOT_FOUND);
      expect(await definerOf(pinId)).toEqual({
        type: "user",
        id: fx.memberId,
      });
    });

    it("a delete after a publish leaves the pin bound and refusing", async () => {
      const pinId = await memberPin();
      await fx.addToGroup(fx.memberId);
      await put(pinId, asGroup()).expect(200);
      await typed()
        .update(schema.groups)
        .set({ deleted: Date.now(), deletedBy: fx.ownerId } as never)
        .where(eq(schema.groups.id, fx.groupId));
      currentSub = MEMBER_SUB;
      const res = await request(app)
        .get(`/api/portal-results/${pinId}/data`)
        .expect(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_GROUP_DELETED);
    });
  });

  describe("preview", () => {
    it("shows the data now and as the group, and writes nothing", async () => {
      // The member reads big deals only; the pin asks for every deal, so as
      // the member it can't run, and as a group that reads all deals it can.
      // The owner (who reads everything) publishes it.
      const pinId = await fx.insertPin({
        sql: ALL_DEALS_SQL,
        createdBy: fx.ownerId,
        definer: { type: "user", id: fx.memberId },
      });
      await fx.addToGroup(fx.ownerId);
      await fx.grantRead(
        "group",
        fx.groupId,
        "curated_view",
        fx.allDealsViewId
      );
      const res = await preview(pinId, asGroup(), "owner").expect(200);
      expect(res.body.payload).toEqual({
        before: {
          kind: "unavailable",
          code: ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST,
        },
        after: {
          kind: "rows",
          rows: [{ name: "big" }, { name: "small" }],
          truncated: false,
        },
      });
      expect(await definerOf(pinId)).toEqual({
        type: "user",
        id: fx.memberId,
      });
    });

    it("runs the same checks as the change", async () => {
      const pinId = await memberPin();
      const res = await preview(pinId, asGroup()).expect(403);
      expect(res.body.code).toBe(
        ApiCode.PORTAL_RESULT_PUBLISH_NOT_GROUP_MEMBER
      );
    });
  });
});
