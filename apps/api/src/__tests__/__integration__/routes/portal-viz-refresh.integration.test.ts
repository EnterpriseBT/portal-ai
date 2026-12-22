/**
 * Integration tests for POST /api/portal-sql/widget-refresh (#270 slice 2):
 * reference-based, org-scoped, rate-limited re-execution of a persisted d3
 * widget's durable pipeline, through the real app mount. Auth is stubbed
 * (jwtCheck injects the caller's auth0 id); the SQL re-executes for real.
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
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { VIZ_REFRESH_RATE_PER_MIN } from "@portalai/core/constants";
import { getRedisClient } from "../../../utils/redis.util.js";
import {
  generateId,
  createUser,
  createOrganization,
  createOrganizationUser,
  seedRbacForOrg,
  teardownOrg,
} from "../utils/application.util.js";

let currentAuth0Id: string | null = null;
jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, res: Response, next: NextFunction) => {
    if (!currentAuth0Id) return res.status(401).end();
    req.auth = { payload: { sub: currentAuth0Id } } as never;
    next();
  },
}));

const { app } = await import("../../../app.js");

const OWNER_AUTH0 = `auth0|viz-owner-${generateId().slice(0, 8)}`;
const OTHER_AUTH0 = `auth0|viz-other-${generateId().slice(0, 8)}`;

const PIPELINE_SQL = "SELECT 1 AS n";

describe("POST /api/portal-sql/widget-refresh", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let orgId!: string;
  let messageId!: string;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);

    const owner = createUser(OWNER_AUTH0);
    const other = createUser(OTHER_AUTH0);
    await db.insert(schema.users).values([owner, other] as never);

    const org = createOrganization(owner.id);
    const otherOrg = createOrganization(other.id);
    orgId = org.id;
    await db.insert(schema.organizations).values([org, otherOrg] as never);
    await db
      .insert(schema.organizationUsers)
      .values([
        createOrganizationUser(org.id, owner.id),
        createOrganizationUser(otherOrg.id, other.id),
      ] as never);
    // #685: widget refresh now checks the caller may read the widget's portal,
    // so the RBAC system policies must exist (without them the set is empty and
    // fails closed). The caller created the portal, so the member grant allows it.
    await seedRbacForOrg(db as never, org.id);
    await seedRbacForOrg(db as never, otherOrg.id);

    const now = Date.now();
    const station = {
      id: generateId(),
      created: now,
      createdBy: owner.id,
      organizationId: orgId,
      name: "Viz station",
    };
    await db.insert(schema.stations).values(station as never);

    const portal = {
      id: generateId(),
      created: now,
      createdBy: owner.id,
      organizationId: orgId,
      stationId: station.id,
      name: "Viz portal",
    };
    await db.insert(schema.portals).values(portal as never);

    messageId = generateId();
    await db.insert(schema.portalMessages).values({
      id: messageId,
      created: now,
      createdBy: owner.id,
      organizationId: orgId,
      portalId: portal.id,
      role: "assistant",
      blocks: [
        { type: "text", content: "here's your chart" },
        // Wrapped `{ type, content }` exactly as resolveDisplayBlock persists a
        // d3 display block — the pipeline rides under `content`.
        {
          type: "d3",
          content: {
            type: "d3",
            program: "api.d3.select(api.container);",
            pipeline: {
              sql: PIPELINE_SQL,
              stationId: station.id,
              organizationId: orgId,
            },
          },
        },
        // #349: a query-backed table — index 2.
        {
          type: "data-table",
          content: {
            type: "data-table",
            columns: ["n"],
            rows: [{ n: 1 }],
            pipeline: {
              sql: PIPELINE_SQL,
              stationId: station.id,
              organizationId: orgId,
            },
          },
        },
        // #349: a pre-#349 table with no pipeline — index 3.
        {
          type: "data-table",
          content: { type: "data-table", columns: ["n"], rows: [{ n: 1 }] },
        },
      ],
    } as never);

    currentAuth0Id = OWNER_AUTH0;
  });

  afterEach(async () => {
    await teardownOrg(db);
    await connection.end();
  });

  it("re-executes the widget's pipeline and returns a fresh inline delivery", async () => {
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 1 });

    expect(res.status).toBe(200);
    expect(res.body.payload).toEqual({
      kind: "inline",
      rows: [{ n: 1 }],
      // #1349: the result's number columns, a computed one unitless.
      numberColumns: { n: { unit: null, scale: null } },
    });
  });

  it("never runs client-supplied SQL — only { messageId, blockIndex } is accepted", async () => {
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 1, sql: "SELECT 999 AS n" });

    // #1038: refused outright (the body is strict) rather than ignored; the
    // persisted pipeline is still the only query a refresh can run.
    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.VIZ_WIDGET_INVALID_PAYLOAD);
    expect(JSON.stringify(res.body)).not.toContain("999");
  });

  // #1038 (adversarial B): the body is strict, so a smuggled `sql` or
  // `pipeline` is a 400 naming it rather than a key silently dropped.
  it("refuses an unknown body key with 400, naming it", async () => {
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 1, pipeline: { sql: "SELECT 999" } });

    expect(res.status).toBe(400);
    expect(res.body.code).toBe(ApiCode.VIZ_WIDGET_INVALID_PAYLOAD);
    expect(res.body.message).toMatch(/pipeline/);
  });

  it("refuses a negative or non-integer block index with 400", async () => {
    for (const blockIndex of [-1, 1.5, "1"]) {
      const res = await request(app)
        .post("/api/portal-sql/widget-refresh")
        .send({ messageId, blockIndex });
      expect(res.status).toBe(400);
      expect(res.body.code).toBe(ApiCode.VIZ_WIDGET_INVALID_PAYLOAD);
    }
  });

  it("a member of another org gets 404, never data", async () => {
    currentAuth0Id = OTHER_AUTH0;
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 1 });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.VIZ_WIDGET_NOT_FOUND);
  });

  it("an unknown message → 404", async () => {
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId: generateId(), blockIndex: 1 });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.VIZ_WIDGET_NOT_FOUND);
  });

  // ── data-table blocks (#349) ──────────────────────────────────────

  it("re-executes a data-table block's pipeline and returns a fresh inline delivery", async () => {
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 2 });

    expect(res.status).toBe(200);
    expect(res.body.payload).toEqual({
      kind: "inline",
      rows: [{ n: 1 }],
      // #1349: the result's number columns, a computed one unitless.
      numberColumns: { n: { unit: null, scale: null } },
    });
  });

  // The deliberate status change: before #349 this block type fell out of the
  // type gate as 404. It is now recognised as a widget that simply has no
  // durable pipeline — which is what the client renders as `notRefreshable`.
  it("a pre-#349 data-table block with no pipeline → 422, not 404", async () => {
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 3 });

    expect(res.status).toBe(422);
    expect(res.body.code).toBe(ApiCode.VIZ_WIDGET_NOT_REFRESHABLE);
  });

  it("a member of another org gets 404 for a data-table block too", async () => {
    currentAuth0Id = OTHER_AUTH0;
    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 2 });

    expect(res.status).toBe(404);
    expect(res.body.code).toBe(ApiCode.VIZ_WIDGET_NOT_FOUND);
  });

  it("data-table refreshes share the per-org rate limit → 429", async () => {
    const minute = Math.floor(Date.now() / 60_000);
    await getRedisClient().set(
      `usage:rate:viz-refresh:${orgId}:${minute}`,
      String(VIZ_REFRESH_RATE_PER_MIN)
    );

    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 2 });

    expect(res.status).toBe(429);
    expect(res.body.code).toBe(ApiCode.VIZ_REFRESH_RATE_LIMITED);
  });

  it("over the per-org rate limit → 429", async () => {
    // Pre-seed the current wall-clock-minute window to the cap so the next
    // call trips it (the route increments to cap+1).
    const minute = Math.floor(Date.now() / 60_000);
    await getRedisClient().set(
      `usage:rate:viz-refresh:${orgId}:${minute}`,
      String(VIZ_REFRESH_RATE_PER_MIN)
    );

    const res = await request(app)
      .post("/api/portal-sql/widget-refresh")
      .send({ messageId, blockIndex: 1 });

    expect(res.status).toBe(429);
    expect(res.body.code).toBe(ApiCode.VIZ_REFRESH_RATE_LIMITED);
  });
});
