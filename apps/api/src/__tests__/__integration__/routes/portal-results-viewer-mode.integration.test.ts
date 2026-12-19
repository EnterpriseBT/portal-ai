/**
 * #1248: a pin that runs as each viewer.
 *
 * The issue's acceptance case, on the deals fixture: the owner pins "every
 * deal" and switches it to each viewer. A rep who reads only big deals sees
 * big deals, through their own view standing in for the one the pin names;
 * the owner, who reads everything, sees everything; a reader with no view of
 * deals gets the neutral state. Each reader may choose among their views.
 * Two readers never share a result, handle or tile scope.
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

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { PinDefinerService } from "../../../services/pin-definer.service.js";
import { PortalSqlHandleService } from "../../../services/portal-sql-handle.service.js";
import {
  PortalSqlService,
  resolveScopeHash,
  stationScope,
} from "../../../services/portal-sql.service.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  audit,
  seedPinDealsFixture,
  ALL_DEALS_SQL,
  type PinDealsFixture,
} from "../utils/pin-deals-fixture.util.js";

const OWNER_SUB = `auth0|viewer-owner-${generateId().slice(0, 8)}`;
const MEMBER_SUB = `auth0|viewer-member-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|viewer-reader-${generateId().slice(0, 8)}`;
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
type As = "owner" | "member" | "reader";
const SUBS: Record<As, string> = {
  owner: OWNER_SUB,
  member: MEMBER_SUB,
  reader: READER_SUB,
};

describe("a pin that runs as each viewer (#1248)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let fx!: PinDealsFixture;

  const typed = () => db as Db;
  const as = (who: As) => {
    currentSub = SUBS[who];
    return request(app);
  };

  /** Grant `verb` on the pin to a user. */
  const grantPin = (userId: string, pinId: string, verb: "read" | "write") =>
    typed()
      .insert(schema.permissionGrants)
      .values({
        ...audit(Date.now(), fx.ownerId),
        id: generateId(),
        organizationId: fx.orgId,
        principalType: "user",
        principalId: userId,
        effect: "allow",
        verb,
        resourceType: "pin",
        resourceId: pinId,
        condition: null,
        conditionParam: null,
      } as never);

  /** The owner's pin over every deal, switched to each viewer through the
   *  API and shared (read) with the member and the reader. */
  const viewerPin = async () => {
    const pinId = await fx.insertPin({
      sql: ALL_DEALS_SQL,
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    await as("owner")
      .put(`/api/portal-results/${pinId}/definer`)
      .send({ type: "viewer" })
      .expect(200);
    await grantPin(fx.memberId, pinId, "read");
    await grantPin(fx.readerId, pinId, "read");
    return pinId;
  };

  const rowsOf = async (pinId: string, who: As) => {
    const res = await as(who).get(`/api/portal-results/${pinId}/data`);
    expect(res.status).toBe(200);
    return (res.body.payload.rows as Array<{ name: string }>).map(
      (r) => r.name
    );
  };

  const pinRow = async (pinId: string) => {
    const [row] = await typed()
      .select()
      .from(schema.portalResults)
      .where(eq(schema.portalResults.id, pinId));
    return row!;
  };

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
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

  it("records the views its query names when it switches", async () => {
    const pinId = await viewerPin();
    const row = await pinRow(pinId);
    expect(row.definerPrincipalType).toBe("viewer");
    expect(row.definerPrincipalId).toBeNull();
    expect(
      (row.content as { pipeline: { sources: unknown } }).pipeline.sources
    ).toEqual([
      {
        key: "all_deals",
        viewId: fx.allDealsViewId,
        connectorEntityId: fx.dealsEntityId,
      },
    ]);
    // Nothing is precomputed at switch time: a viewer's map fills on first
    // serve.
    const dissolves = await typed()
      .select({ id: schema.jobs.id })
      .from(schema.jobs)
      .where(eq(schema.jobs.type, "dissolve_precompute"));
    expect(dissolves).toEqual([]);
  });

  it("shows the rep their slice and the owner everything", async () => {
    const pinId = await viewerPin();
    expect(await rowsOf(pinId, "member")).toEqual(["big"]);
    expect(await rowsOf(pinId, "owner")).toEqual(["big", "small"]);
  });

  it("is labelled as each viewer's own access", async () => {
    const pinId = await viewerPin();
    const res = await as("member")
      .get(`/api/portal-results/${pinId}`)
      .expect(200);
    expect(res.body.payload.portalResult).toMatchObject({
      mode: "viewer",
      viewerIsDefiner: true,
    });
    expect(res.body.payload.portalResult.definer).toBeUndefined();
    const sources = await as("member")
      .get(`/api/portal-results/${pinId}/viewer-sources`)
      .expect(200);
    expect(sources.body.payload.sources).toEqual([
      {
        key: "all_deals",
        connectorEntityId: fx.dealsEntityId,
        entityLabel: "Deals",
        views: [{ id: fx.bigDealsViewId, label: "Big deals" }],
        chosenViewId: null,
        effectiveViewId: fx.bigDealsViewId,
      },
    ]);
  });

  it("shows a reader with no view of deals the neutral state", async () => {
    const pinId = await viewerPin();
    const res = await as("reader").get(`/api/portal-results/${pinId}/data`);
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
  });

  it("lets a reader choose among their views, and refuses one they can't use", async () => {
    const pinId = await viewerPin();
    // The owner reads both; "All deals" sorts first.
    expect(await rowsOf(pinId, "owner")).toEqual(["big", "small"]);
    await as("owner")
      .put(`/api/portal-results/${pinId}/viewer-sources/all_deals`)
      .send({ curatedViewId: fx.bigDealsViewId })
      .expect(200);
    expect(await rowsOf(pinId, "owner")).toEqual(["big"]);
    // The member can't read all deals, so can't choose it.
    const refused = await as("member")
      .put(`/api/portal-results/${pinId}/viewer-sources/all_deals`)
      .send({ curatedViewId: fx.allDealsViewId });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCE_INVALID);
    // The owner's choice is theirs alone.
    expect(await rowsOf(pinId, "member")).toEqual(["big"]);
  });

  // #1389: choosing the whole entity is for a pin of a view or an entity.
  it("refuses the whole entity as a source of a portal-result pin", async () => {
    const pinId = await viewerPin();
    const res = await as("owner")
      .put(`/api/portal-results/${pinId}/viewer-sources/all_deals`)
      .send({ curatedViewId: null });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCE_INVALID);
  });

  it("answers 409 for sources of a pin that doesn't run as each viewer", async () => {
    const pinId = await fx.insertPin({
      sql: ALL_DEALS_SQL,
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    const res = await as("owner").get(
      `/api/portal-results/${pinId}/viewer-sources`
    );
    expect(res.status).toBe(409);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_NOT_VIEWER_MODE);
  });

  it("never serves one viewer's handle to another", async () => {
    const pinId = await viewerPin();
    const row = await pinRow(pinId);
    const execution = await PinDefinerService.resolveExecution(row, {
      userId: fx.memberId,
    });
    const { envelope } = await PortalSqlHandleService.produce({
      sql: ALL_DEALS_SQL,
      stationId: fx.stationId,
      organizationId: fx.orgId,
      userId: fx.memberId,
      portalResultId: pinId,
      principal: execution.principal,
      ...(execution.aliases ? { session: { aliases: execution.aliases } } : {}),
    });
    await as("member")
      .get(`/api/portal-sql/handle/${envelope.queryHandle}`)
      .expect(200);
    // Another reader's handle is stale for the owner: the same 404 as an
    // expired one, which names no one's access.
    const owner = await as("owner").get(
      `/api/portal-sql/handle/${envelope.queryHandle}`
    );
    expect(owner.status).toBe(404);
    expect(owner.body.code).toBe(ApiCode.READ_HANDLE_EXPIRED);
  });

  it("gives each viewer their own execution and tile scope", async () => {
    const pinId = await viewerPin();
    const row = await pinRow(pinId);
    const scopeOf = async (userId: string) => {
      const e = await PinDefinerService.resolveExecution(row, { userId });
      const build = await PortalSqlService.resolveViewsForSession(
        stationScope(fx.stationId),
        fx.orgId,
        e.principal,
        db,
        e.aliases ? { aliases: e.aliases } : undefined
      );
      return { key: e.key, scope: resolveScopeHash(build) };
    };
    const member = await scopeOf(fx.memberId);
    const owner = await scopeOf(fx.ownerId);
    expect(member.key).not.toBe(owner.key);
    expect(member.scope).not.toBe(owner.scope);
  });

  it("needs write, not publish, to switch to each viewer", async () => {
    const pinId = await fx.insertPin({
      sql: ALL_DEALS_SQL,
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    await grantPin(fx.readerId, pinId, "read");
    await grantPin(fx.readerId, pinId, "write");
    const publish = await as("reader")
      .put(`/api/portal-results/${pinId}/definer`)
      .send({ type: "user" });
    expect(publish.status).toBe(403);
    expect(publish.body.code).toBe(ApiCode.PERMISSION_DENIED);
    await as("reader")
      .put(`/api/portal-results/${pinId}/definer`)
      .send({ type: "viewer" })
      .expect(200);
  });

  it("refuses to switch when its views can't be recorded", async () => {
    // Defined by the member, who can't read all deals: its query's view
    // can't be resolved with the pin's current access.
    const pinId = await fx.insertPin({
      sql: ALL_DEALS_SQL,
      createdBy: fx.memberId,
      definer: { type: "user", id: fx.memberId },
    });
    const res = await as("member")
      .put(`/api/portal-results/${pinId}/definer`)
      .send({ type: "viewer" });
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCES_UNRESOLVED);
    expect((await pinRow(pinId)).definerPrincipalType).toBe("user");
  });
});
