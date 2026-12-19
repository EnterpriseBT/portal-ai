/**
 * #1389: the data of a pin of a saved view or an entity, as its creator or a
 * group reads it.
 *
 * On the deals fixture: `big_deals` (amount > 50) is read by `member` and the
 * group; `all_deals` only by the owner; `reader` reads nothing but the pins
 * shared with them. A source pin stores no query: its rows are the source's,
 * each column named by its field key, read as whoever the pin runs as.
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
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  audit,
  seedPinDealsFixture,
  type PinDealsFixture,
} from "../utils/pin-deals-fixture.util.js";

const OWNER_SUB = `auth0|src-owner-${generateId().slice(0, 8)}`;
const MEMBER_SUB = `auth0|src-member-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|src-reader-${generateId().slice(0, 8)}`;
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

describe("the data of a pin of a view or an entity (#1389)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let fx!: PinDealsFixture;

  const typed = () => db as Db;
  const as = (who: As) => {
    currentSub = SUBS[who];
    return request(app);
  };

  const sharePin = (userId: string, pinId: string) =>
    fx.grantRead("user", userId, "pin", pinId);

  const dataOf = (pinId: string, who: As) =>
    as(who).get(`/api/portal-results/${pinId}/data`);

  const rowsOf = async (pinId: string, who: As) => {
    const res = await dataOf(pinId, who);
    expect(res.status).toBe(200);
    expect(res.body.payload.kind).toBe("inline");
    return res.body.payload.rows as Array<Record<string, unknown>>;
  };

  const softDelete = (
    table: typeof schema.curatedViews | typeof schema.connectorEntities,
    id: string
  ) =>
    typed()
      .update(table)
      .set({ deleted: Date.now(), deletedBy: fx.ownerId } as never)
      .where(eq(table.id, id));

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

  it("serves a view's rows to its creator, each column named by its key", async () => {
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    // A numeric column arrives as Postgres sends it, as for any pin.
    expect(await rowsOf(pinId, "owner")).toEqual([
      { name: "big", amount: "100" },
    ]);
  });

  it("serves an entity's every record and column", async () => {
    const pinId = await fx.insertSourcePin({
      source: { connectorEntityId: fx.dealsEntityId },
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    const rows = await rowsOf(pinId, "owner");
    expect(rows.map((r) => r.name).sort()).toEqual(["big", "small"]);
    expect(Object.keys(rows[0]!).sort()).toEqual(["amount", "name"]);
  });

  it("shows a reader the creator's rows, though the reader can't read the view", async () => {
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.memberId,
      definer: { type: "user", id: fx.memberId },
    });
    await sharePin(fx.readerId, pinId);
    expect((await rowsOf(pinId, "reader")).map((r) => r.name)).toEqual(["big"]);
  });

  it("runs as a group, with the group's access alone", async () => {
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.ownerId,
      definer: { type: "group", id: fx.groupId },
    });
    await sharePin(fx.readerId, pinId);
    expect((await rowsOf(pinId, "reader")).map((r) => r.name)).toEqual(["big"]);
  });

  it("stops serving data when its creator can no longer read the source", async () => {
    // The member can't read all deals, so a pin of it as the member serves
    // nothing: the reason to someone who manages the pin, neutral otherwise.
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.allDealsViewId },
      createdBy: fx.memberId,
      definer: { type: "user", id: fx.memberId },
    });
    await sharePin(fx.readerId, pinId);
    const definer = await dataOf(pinId, "member");
    expect(definer.status).toBe(422);
    expect(definer.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST);
    const reader = await dataOf(pinId, "reader");
    expect(reader.status).toBe(422);
    expect(reader.body.code).toBe(ApiCode.PORTAL_RESULT_DATA_UNAVAILABLE);
  });

  it("says a deleted view or entity was deleted, to every reader", async () => {
    const viewPin = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    await sharePin(fx.readerId, viewPin);
    await softDelete(schema.curatedViews, fx.bigDealsViewId);
    for (const who of ["owner", "reader"] as const) {
      const res = await dataOf(viewPin, who);
      expect(res.status).toBe(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCE_DELETED);
    }

    const entityPin = await fx.insertSourcePin({
      source: { connectorEntityId: fx.dealsEntityId },
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    await softDelete(schema.connectorEntities, fx.dealsEntityId);
    const res = await dataOf(entityPin, "owner");
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_SOURCE_DELETED);
  });

  it("reports a creator who left before a deleted source (#640 first)", async () => {
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.memberId },
    });
    await typed()
      .delete(schema.organizationUsers)
      .where(
        and(
          eq(schema.organizationUsers.organizationId, fx.orgId),
          eq(schema.organizationUsers.userId, fx.memberId)
        )
      );
    await softDelete(schema.curatedViews, fx.bigDealsViewId);
    const res = await dataOf(pinId, "owner");
    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_DEFINER_ACCESS_LOST);
  });

  it("pages a large source through a handle that re-reads the same source", async () => {
    // 150 more deals, past the inline threshold (100).
    const now = Date.now();
    const ids = Array.from({ length: 150 }, () => generateId());
    await typed()
      .insert(schema.entityRecords)
      .values(
        ids.map((id, i) => ({
          ...audit(now, "SYSTEM_TEST"),
          id,
          organizationId: fx.orgId,
          connectorEntityId: fx.dealsEntityId,
          sourceId: `bulk-${i}`,
          isValid: true,
          validationErrors: null,
          normalizedData: {},
          syncedAt: now,
          data: {},
          checksum: `bulk-${i}`,
          origin: "sync",
        })) as never
      );
    await typed().execute(
      sql`INSERT INTO ${sql.raw(`"er__${fx.dealsEntityId}"`)} ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_name", "c_amount") VALUES ${sql.join(
        ids.map(
          (id, i) =>
            sql`(${id}, ${fx.orgId}, ${now}, true, ${`bulk-${i}`}, ${`deal-${i}`}, ${1000 + i})`
        ),
        sql`, `
      )}`
    );
    const pinId = await fx.insertSourcePin({
      source: { curatedViewId: fx.bigDealsViewId },
      createdBy: fx.memberId,
      definer: { type: "user", id: fx.memberId },
    });
    await sharePin(fx.readerId, pinId);
    const res = await dataOf(pinId, "reader");
    expect(res.status).toBe(200);
    expect(res.body.payload.kind).toBe("handle");
    expect(res.body.payload.rowCount).toBe(151);
    const page = await as("reader").get(
      `/api/portal-sql/handle/${res.body.payload.queryHandle}?offset=140&limit=20`
    );
    expect(page.status).toBe(200);
    expect(page.body.payload.rows).toHaveLength(11);
  });
});
