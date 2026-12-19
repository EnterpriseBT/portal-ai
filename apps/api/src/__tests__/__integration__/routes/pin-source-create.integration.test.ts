/**
 * #1389: pinning a saved view or an entity, and naming a pin's source.
 *
 * `POST /api/portal-results/sources` makes a pin with no station: its data
 * is its source's rows. A source the caller can't read is absent (404). A
 * pin's source is named to every reader of the pin, even one who can't read
 * the source: a name carries no record data.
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
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  audit,
  seedPinDealsFixture,
  type PinDealsFixture,
} from "../utils/pin-deals-fixture.util.js";

const OWNER_SUB = `auth0|srcc-owner-${generateId().slice(0, 8)}`;
const MEMBER_SUB = `auth0|srcc-member-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|srcc-reader-${generateId().slice(0, 8)}`;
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

describe("pinning a view or an entity (#1389)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let fx!: PinDealsFixture;

  const typed = () => db as Db;
  const as = (who: As) => {
    currentSub = SUBS[who];
    return request(app);
  };
  const pin = (who: As, body: unknown) =>
    as(who)
      .post("/api/portal-results/sources")
      .send(body as object);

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

  it("pins a view the caller reads, named after it, as the caller", async () => {
    const res = await pin("member", { curatedViewId: fx.bigDealsViewId });
    expect(res.status).toBe(201);
    const created = res.body.payload.portalResult;
    expect(created).toMatchObject({
      name: "Big deals",
      type: "data-table",
      content: {},
      stationId: null,
      portalId: null,
      curatedViewId: fx.bigDealsViewId,
      connectorEntityId: null,
      definerPrincipalType: "user",
      definerPrincipalId: fx.memberId,
      createdBy: fx.memberId,
    });
    // Its data is the view's rows, as the member reads them.
    const data = await as("member").get(
      `/api/portal-results/${created.id}/data`
    );
    expect(data.status).toBe(200);
    expect(data.body.payload.rows.map((r: { name: string }) => r.name)).toEqual(
      ["big"]
    );
  });

  it("pins an entity under the name given", async () => {
    const res = await pin("owner", {
      connectorEntityId: fx.dealsEntityId,
      name: "Every deal",
    });
    expect(res.status).toBe(201);
    expect(res.body.payload.portalResult).toMatchObject({
      name: "Every deal",
      connectorEntityId: fx.dealsEntityId,
      curatedViewId: null,
    });
  });

  it("refuses a body naming both, neither or an unknown key", async () => {
    for (const body of [
      { curatedViewId: fx.bigDealsViewId, connectorEntityId: fx.dealsEntityId },
      {},
      { curatedViewId: fx.bigDealsViewId, stationId: fx.stationId },
    ]) {
      const res = await pin("owner", body);
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_INVALID_PAYLOAD);
    }
  });

  it("answers a view the caller can't read as absent", async () => {
    const res = await pin("member", { curatedViewId: fx.allDealsViewId });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.CURATED_VIEW_NOT_FOUND);
    const unknown = await pin("member", { connectorEntityId: generateId() });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe(ApiCode.CONNECTOR_ENTITY_NOT_FOUND);
  });

  it("answers a deleted source as absent", async () => {
    await typed()
      .update(schema.curatedViews)
      .set({ deleted: Date.now(), deletedBy: fx.ownerId } as never)
      .where(eq(schema.curatedViews.id, fx.bigDealsViewId));
    const res = await pin("owner", { curatedViewId: fx.bigDealsViewId });
    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.CURATED_VIEW_NOT_FOUND);
  });

  it("refuses a caller who can't create pins", async () => {
    await typed()
      .insert(schema.permissionGrants)
      .values({
        ...audit(Date.now(), fx.ownerId),
        id: generateId(),
        organizationId: fx.orgId,
        principalType: "user",
        principalId: fx.memberId,
        effect: "deny",
        verb: "write",
        resourceType: "pin",
        resourceId: null,
        condition: null,
        conditionParam: null,
      } as never);
    const res = await pin("member", { curatedViewId: fx.bigDealsViewId });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
  });

  it("names the source to every reader, and says when it was deleted", async () => {
    const created = await pin("member", { curatedViewId: fx.bigDealsViewId });
    const pinId = created.body.payload.portalResult.id as string;
    await fx.grantRead("user", fx.readerId, "pin", pinId);
    // The reader can't read the view, but is told what the pin is of.
    const detail = await as("reader").get(`/api/portal-results/${pinId}`);
    expect(detail.status).toBe(200);
    expect(detail.body.payload.portalResult).toMatchObject({
      sourceKind: "curated_view",
      sourceName: "Big deals",
      sourceDeleted: false,
      sourceReadable: false,
    });
    const mine = await as("member").get(`/api/portal-results/${pinId}`);
    expect(mine.body.payload.portalResult.sourceReadable).toBe(true);
    const list = await as("reader").get("/api/portal-results?include=source");
    expect(list.status).toBe(200);
    const row = (
      list.body.payload.portalResults as Array<Record<string, unknown>>
    ).find((r) => r.id === pinId);
    expect(row).toMatchObject({
      sourceKind: "curated_view",
      sourceName: "Big deals",
      sourceDeleted: false,
    });

    await typed()
      .update(schema.curatedViews)
      .set({ deleted: Date.now(), deletedBy: fx.ownerId } as never)
      .where(eq(schema.curatedViews.id, fx.bigDealsViewId));
    const after = await as("reader").get(`/api/portal-results/${pinId}`);
    expect(after.body.payload.portalResult).toMatchObject({
      sourceName: "Big deals",
      sourceDeleted: true,
    });
    const data = await as("reader").get(`/api/portal-results/${pinId}/data`);
    expect(data.status).toBe(422);
    expect(data.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCE_DELETED);
  });

  it("names a portal result's source a station", async () => {
    const list = await as("owner").get("/api/portal-results?include=source");
    expect(list.status).toBe(200);
    for (const row of list.body.payload.portalResults) {
      expect(row.sourceKind).toBeDefined();
    }
  });
});
