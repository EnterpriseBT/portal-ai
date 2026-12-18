/**
 * #1248: `GET /api/portal-results/:id/exposure`: what sharing a pin shows.
 * Counted as the pin's execution (its definer or group), never the caller;
 * needs `share`; a pin that runs as each viewer lists nothing.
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

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  seedPinDealsFixture,
  BIG_DEALS_SQL,
  type PinDealsFixture,
} from "../utils/pin-deals-fixture.util.js";

const OWNER_SUB = `auth0|exposure-owner-${generateId().slice(0, 8)}`;
const MEMBER_SUB = `auth0|exposure-member-${generateId().slice(0, 8)}`;
const READER_SUB = `auth0|exposure-reader-${generateId().slice(0, 8)}`;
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

describe("what sharing a pin shows (#1248)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let fx!: PinDealsFixture;

  const exposure = (pinId: string, sub: string) => {
    currentSub = sub;
    return request(app).get(`/api/portal-results/${pinId}/exposure`);
  };

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 4 });
    db = drizzle(connection, { schema });
    wideTableStatementCache.clear();
    await teardownOrg(db as Db);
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

  it("counts what the definer reads, not the caller", async () => {
    // The owner reads both views; the member who defines the pin reads only
    // big deals, so that is all the pin exposes.
    const pinId = await fx.insertPin({
      sql: BIG_DEALS_SQL,
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.memberId },
    });
    const res = await exposure(pinId, OWNER_SUB).expect(200);
    expect(res.body.payload).toEqual({
      mode: "user",
      sources: [
        {
          key: "big_deals",
          label: "Big deals",
          rowCount: 1,
          columnCount: expect.any(Number),
        },
      ],
    });
    expect(res.body.payload.sources[0].columnCount).toBeGreaterThanOrEqual(2);
  });

  it("counts a group pin as the group", async () => {
    await fx.grantRead("group", fx.groupId, "curated_view", fx.allDealsViewId);
    const pinId = await fx.insertPin({
      sql: BIG_DEALS_SQL,
      createdBy: fx.ownerId,
      definer: { type: "group", id: fx.groupId },
    });
    const res = await exposure(pinId, OWNER_SUB).expect(200);
    expect(res.body.payload.mode).toBe("group");
    expect(
      res.body.payload.sources.map((s: { key: string; rowCount: number }) => [
        s.key,
        s.rowCount,
      ])
    ).toEqual([
      ["all_deals", 2],
      ["big_deals", 1],
    ]);
  });

  it("needs share on the pin", async () => {
    const pinId = await fx.insertPin({
      sql: BIG_DEALS_SQL,
      createdBy: fx.ownerId,
      definer: { type: "user", id: fx.ownerId },
    });
    await fx.grantRead("user", fx.readerId, "pin", pinId);
    const res = await exposure(pinId, READER_SUB).expect(403);
    expect(res.body.code).toBe(ApiCode.PERMISSION_DENIED);
    // Unreadable reads as absent.
    const hidden = await exposure(pinId, MEMBER_SUB).expect(404);
    expect(hidden.body.code).toBe(ApiCode.PORTAL_RESULT_NOT_FOUND);
  });

  it("lists nothing for a pin that runs as each viewer", async () => {
    const pinId = await fx.insertPin({
      sql: BIG_DEALS_SQL,
      createdBy: fx.ownerId,
      definer: { type: "viewer", id: null },
    });
    const res = await exposure(pinId, OWNER_SUB).expect(200);
    expect(res.body.payload).toEqual({ mode: "viewer", sources: [] });
  });
});
