/**
 * #1389: a pin of a view or an entity that runs as each viewer.
 *
 * The pinned view's filter is a condition, not data: each reader sees it
 * applied over their own base, the entity if they read it or one of their
 * views of it. A view qualifies only if it projects every column the filter
 * names, so the filter never tests a value the reader can't read; with no
 * qualifying base the pin is empty, never refused.
 *
 * Deals here: big (100), small (10), plus huge (500) and mid (60). The pin
 * is of `big_deals` (amount > 50). The reader's own view is "Under 400".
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
import { eq, sql } from "drizzle-orm";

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

const OWNER_SUB = `auth0|srcv-owner-${generateId().slice(0, 8)}`;
const MEMBER_SUB = `auth0|srcv-member-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|srcv-reader-${generateId().slice(0, 8)}`;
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

describe("a pin of a view or an entity, as each viewer (#1389)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let fx!: PinDealsFixture;

  const typed = () => db as Db;
  const as = (who: As) => {
    currentSub = SUBS[who];
    return request(app);
  };

  const fieldMappingId = async (key: string) => {
    const all = await typed()
      .select()
      .from(schema.fieldMappings)
      .where(eq(schema.fieldMappings.connectorEntityId, fx.dealsEntityId));
    return all.find((m) => m.normalizedKey === key)!.id;
  };

  /** A view of deals read by the reader: a structured or SQL filter, and
   *  an optional projection (every column when none). */
  const readersView = async (args: {
    label: string;
    filter?: unknown;
    filterSql?: { sql: string; keys: string[] };
    projection?: string[];
  }) => {
    const id = generateId();
    await typed()
      .insert(schema.curatedViews)
      .values({
        ...audit(Date.now(), fx.ownerId),
        id,
        organizationId: fx.orgId,
        connectorEntityId: fx.dealsEntityId,
        key: args.label.toLowerCase().replace(/\W+/g, "_"),
        label: args.label,
        description: null,
        filter: args.filter ?? null,
        filterSql: args.filterSql?.sql ?? null,
        filterSqlKeys: args.filterSql?.keys ?? [],
      } as never);
    for (const key of args.projection ?? []) {
      await typed()
        .insert(schema.curatedViewFieldMappings)
        .values({
          ...audit(Date.now(), fx.ownerId),
          id: generateId(),
          organizationId: fx.orgId,
          curatedViewId: id,
          fieldMappingId: await fieldMappingId(key),
        } as never);
    }
    await fx.grantRead("user", fx.readerId, "curated_view", id);
    return id;
  };

  /** The fixture's entity is system-owned, which every member reads: deny
   *  it to the reader, so their own views are all they read of it. */
  let entityDenyId = "";
  const denyEntityToReader = async () => {
    entityDenyId = generateId();
    await typed()
      .insert(schema.permissionGrants)
      .values({
        ...audit(Date.now(), fx.ownerId),
        id: entityDenyId,
        organizationId: fx.orgId,
        principalType: "user",
        principalId: fx.readerId,
        effect: "deny",
        verb: "read",
        resourceType: "entity",
        resourceId: fx.dealsEntityId,
        condition: null,
        conditionParam: null,
      } as never);
  };
  const allowEntityToReader = () =>
    typed()
      .delete(schema.permissionGrants)
      .where(eq(schema.permissionGrants.id, entityDenyId));

  const UNDER_400 = {
    combinator: "and",
    conditions: [{ field: "amount", operator: "lt", value: 400 }],
  };

  /** The owner's pin of big deals, each viewer, shared with the reader. */
  const viewerPinOf = async (
    source: { curatedViewId: string } | { connectorEntityId: string }
  ) => {
    const pinId = await fx.insertSourcePin({
      source,
      createdBy: fx.ownerId,
      definer: { type: "viewer", id: null },
    });
    await fx.grantRead("user", fx.readerId, "pin", pinId);
    return pinId;
  };

  const namesOf = async (pinId: string, who: As) => {
    const res = await as(who).get(`/api/portal-results/${pinId}/data`);
    expect(res.status).toBe(200);
    return (res.body.payload.rows as Array<{ name: string }>)
      .map((r) => r.name)
      .sort();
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
    const now = Date.now();
    const more: Array<[string, number]> = [
      ["huge", 500],
      ["mid", 60],
    ];
    const ids = more.map(() => generateId());
    await typed()
      .insert(schema.entityRecords)
      .values(
        more.map(([name], i) => ({
          ...audit(now, "SYSTEM_TEST"),
          id: ids[i],
          organizationId: fx.orgId,
          connectorEntityId: fx.dealsEntityId,
          sourceId: `x-${name}`,
          isValid: true,
          validationErrors: null,
          normalizedData: {},
          syncedAt: now,
          data: {},
          checksum: `x-${name}`,
          origin: "sync",
        })) as never
      );
    await typed().execute(
      sql`INSERT INTO ${sql.raw(`"er__${fx.dealsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_amount") VALUES ${sql.join(
        more.map(
          ([name, amount], i) =>
            sql`(${ids[i]}, ${fx.orgId}, ${now}, true, ${`x-${name}`}, ${name}, ${amount})`
        ),
        sql`, `
      )}`
    );
    await denyEntityToReader();
  });

  afterEach(async () => {
    await fx.cleanup();
    wideTableStatementCache.clear();
    await connection.end();
  });

  it("applies the pinned view's filter over each reader's own view", async () => {
    await readersView({ label: "Under 400", filter: UNDER_400 });
    const pinId = await viewerPinOf({ curatedViewId: fx.bigDealsViewId });
    // The reader: big deals among the ones they can see.
    expect(await namesOf(pinId, "reader")).toEqual(["big", "mid"]);
    // The owner reads the entity: every big deal.
    expect(await namesOf(pinId, "owner")).toEqual(["big", "huge", "mid"]);
  });

  it("composes a SQL-filtered view in the reader's session", async () => {
    await readersView({
      label: "Under 400",
      filterSql: { sql: "amount < 400", keys: ["amount"] },
    });
    const pinId = await viewerPinOf({ curatedViewId: fx.bigDealsViewId });
    expect(await namesOf(pinId, "reader")).toEqual(["big", "mid"]);
  });

  it("never filters on a column the reader's view hides: the pin is empty", async () => {
    // Names only: the reader can't read amounts, so "amount > 50" must not
    // pick their rows for them.
    const namesOnly = await readersView({
      label: "Names",
      projection: ["name"],
    });
    const pinId = await viewerPinOf({ curatedViewId: fx.bigDealsViewId });
    const sources = await as("reader")
      .get(`/api/portal-results/${pinId}/viewer-sources`)
      .expect(200);
    expect(sources.body.payload.sources).toEqual([
      expect.objectContaining({
        key: "source",
        entityLabel: "Deals",
        entityReadable: false,
        views: [],
        effectiveViewId: null,
      }),
    ]);
    expect(await namesOf(pinId, "reader")).toEqual([]);
    // Choosing it is refused, and a choice written around the route still
    // serves nothing.
    const refused = await as("reader")
      .put(`/api/portal-results/${pinId}/viewer-sources/source`)
      .send({ curatedViewId: namesOnly });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCE_INVALID);
    await typed()
      .insert(schema.pinViewerSources)
      .values({
        ...audit(Date.now(), fx.readerId),
        id: generateId(),
        organizationId: fx.orgId,
        portalResultId: pinId,
        userId: fx.readerId,
        viewKey: "source",
        curatedViewId: namesOnly,
      } as never);
    expect(await namesOf(pinId, "reader")).toEqual([]);
  });

  it("shows only the columns both views project", async () => {
    // The pinned entity reads every column; the reader's view only names.
    await readersView({ label: "Names", projection: ["name"] });
    const pinId = await viewerPinOf({ connectorEntityId: fx.dealsEntityId });
    const res = await as("reader").get(`/api/portal-results/${pinId}/data`);
    expect(res.status).toBe(200);
    const rows = res.body.payload.rows as Array<Record<string, unknown>>;
    expect(rows.map((r) => r.name).sort()).toEqual([
      "big",
      "huge",
      "mid",
      "small",
    ]);
    expect(Object.keys(rows[0]!)).toEqual(["name"]);
  });

  it("chooses the entity itself only for a reader who reads it", async () => {
    const under = await readersView({ label: "Under 400", filter: UNDER_400 });
    const pinId = await viewerPinOf({ curatedViewId: fx.bigDealsViewId });
    const refused = await as("reader")
      .put(`/api/portal-results/${pinId}/viewer-sources/source`)
      .send({ curatedViewId: null });
    expect(refused.status).toBe(422);
    expect(refused.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCE_INVALID);

    await allowEntityToReader();
    // The entity is now their default; a view chosen over it narrows it, and
    // choosing the entity again forgets that choice.
    expect(await namesOf(pinId, "reader")).toEqual(["big", "huge", "mid"]);
    await as("reader")
      .put(`/api/portal-results/${pinId}/viewer-sources/source`)
      .send({ curatedViewId: under })
      .expect(200);
    expect(await namesOf(pinId, "reader")).toEqual(["big", "mid"]);
    await as("reader")
      .put(`/api/portal-results/${pinId}/viewer-sources/source`)
      .send({ curatedViewId: null })
      .expect(200);
    expect(await namesOf(pinId, "reader")).toEqual(["big", "huge", "mid"]);
  });

  it("lets the creator switch it to each viewer and preview it", async () => {
    await readersView({ label: "Under 400", filter: UNDER_400 });
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    const preview = await as("owner")
      .post(`/api/portal-results/${pinId}/definer/preview`)
      .send({ type: "viewer" });
    expect(preview.status).toBe(200);
    expect(preview.body.payload.before.kind).toBe("rows");
    expect(preview.body.payload.after.kind).toBe("rows");
    await as("owner")
      .put(`/api/portal-results/${pinId}/definer`)
      .send({ type: "viewer" })
      .expect(200);
    await fx.grantRead("user", fx.readerId, "pin", pinId);
    expect(await namesOf(pinId, "reader")).toEqual(["big", "mid"]);
  });

  it("previews a pin of a deleted view as unavailable, not a failed request", async () => {
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    await typed()
      .update(schema.curatedViews)
      .set({ deleted: Date.now(), deletedBy: fx.ownerId } as never)
      .where(eq(schema.curatedViews.id, fx.bigDealsViewId));
    const preview = await as("owner")
      .post(`/api/portal-results/${pinId}/definer/preview`)
      .send({ type: "viewer" });
    expect(preview.status).toBe(200);
    expect(preview.body.payload.before).toEqual({
      kind: "unavailable",
      code: ApiCode.PORTAL_RESULT_SOURCE_DELETED,
    });
  });

  it("refuses running it as a group that reads a source the caller can't", async () => {
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.readerId,
      definer: { type: "user", id: fx.readerId },
    });
    await fx.addToGroup(fx.readerId);
    await typed()
      .insert(schema.permissionGrants)
      .values({
        ...audit(Date.now(), fx.ownerId),
        id: generateId(),
        organizationId: fx.orgId,
        principalType: "user",
        principalId: fx.readerId,
        effect: "allow",
        verb: "publish",
        resourceType: "pin",
        resourceId: pinId,
        condition: null,
        conditionParam: null,
      } as never);
    await fx.grantRead("user", fx.readerId, "group", fx.groupId);
    // A member reads what their group reads, unless denied it themselves.
    await typed()
      .insert(schema.permissionGrants)
      .values({
        ...audit(Date.now(), fx.ownerId),
        id: generateId(),
        organizationId: fx.orgId,
        principalType: "user",
        principalId: fx.readerId,
        effect: "deny",
        verb: "read",
        resourceType: "curated_view",
        resourceId: fx.bigDealsViewId,
        condition: null,
        conditionParam: null,
      } as never);
    const res = await as("reader")
      .put(`/api/portal-results/${pinId}/definer`)
      .send({ type: "group", groupId: fx.groupId });
    expect(res.status).toBe(403);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_PUBLISH_EXCEEDS_CALLER);
    expect(res.body.details.views).toEqual(["Big deals"]);
  });

  it("never serves one reader's base to another", async () => {
    await readersView({ label: "Under 400", filter: UNDER_400 });
    const pinId = await viewerPinOf({ curatedViewId: fx.bigDealsViewId });
    const reader = await as("reader").get(`/api/portal-results/${pinId}/data`);
    const owner = await as("owner").get(`/api/portal-results/${pinId}/data`);
    expect(reader.body.payload.rows).toHaveLength(2);
    expect(owner.body.payload.rows).toHaveLength(3);
  });
});
