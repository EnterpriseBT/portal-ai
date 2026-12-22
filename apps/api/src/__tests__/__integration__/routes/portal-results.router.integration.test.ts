import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import request from "supertest";
import { eq } from "drizzle-orm";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";
import { PeriodSetService } from "../../../services/period-set.service.js";

const AUTH0_ID = "auth0|portal-results-router-test";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: AUTH0_ID } } as never;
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
const { stations, portals, portalMessages, portalResults } = schema;

const now = Date.now();

function createStation(organizationId: string) {
  return {
    id: generateId(),
    organizationId,
    name: "Test Station",
    description: null,
    toolPacks: ["data_query"],
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createPortal(organizationId: string, stationId: string) {
  return {
    id: generateId(),
    organizationId,
    stationId,
    name: "Test Portal",
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createPortalMessage(
  organizationId: string,
  portalId: string,
  role: "user" | "assistant",
  blocks: unknown[]
) {
  return {
    id: generateId(),
    organizationId,
    portalId,
    role,
    blocks,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  };
}

function createPortalResult(
  organizationId: string,
  stationId: string,
  portalId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    stationId,
    portalId,
    name: "My Result",
    type: "text" as const,
    content: { value: "hello" },
    created: now,
    createdBy: "SYSTEM_TEST",
    definerPrincipalType: "user" as const,
    definerPrincipalId: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

describe("Portal Results Router", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    await connection.end();
  });

  // ── POST /api/portal-results ──────────────────────────────────────

  describe("POST /api/portal-results (pin result)", () => {
    // #745: an unknown key is a 400 naming it, not silently dropped.
    it("#745: returns 400 for an unknown key", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: "p", blockIndex: 0, name: "X", pinned: true })
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        'Invalid pin result payload: Unrecognized key: "pinned"'
      );
    });

    it("#742: an invalid body is 400 PORTAL_RESULT_INVALID_PAYLOAD, not PORTAL_RESULT_NOT_FOUND", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/portal-results")
        .send({})
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/^Invalid pin result payload: /);
    });

    it("pins a block from the latest assistant message", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const assistantMsg = createPortalMessage(
        organizationId,
        portal.id,
        "assistant",
        [{ type: "text", content: "Analysis complete." }]
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(assistantMsg as never);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 0, name: "My Analysis" })
        .expect(201);

      expect(res.body.payload.portalResult).toBeDefined();
      expect(res.body.payload.portalResult.name).toBe("My Analysis");
      expect(res.body.payload.portalResult.stationId).toBe(station.id);
      // #640: the pin's data executes as the user who pinned it.
      expect(res.body.payload.portalResult.definerPrincipalType).toBe("user");
      expect(res.body.payload.portalResult.definerPrincipalId).toBe(userId);
    });

    it("#1127: an owner can't pin from another user's portal (404)", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);
      const portal = {
        ...createPortal(organizationId, station.id),
        createdBy: "another-user",
      };
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(
          createPortalMessage(organizationId, portal.id, "assistant", [
            { type: "text", content: "Theirs." },
          ]) as never
        );

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 0, name: "Not mine" })
        .expect(404);
      expect(res.body.code).toBe(ApiCode.PORTAL_NOT_FOUND);
    });

    it("returns 404 for unknown portal", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: generateId(), blockIndex: 0, name: "X" })
        .expect(404);

      expect(res.body.code).toBe(ApiCode.PORTAL_NOT_FOUND);
    });

    it("returns 400 for out-of-range blockIndex", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const assistantMsg = createPortalMessage(
        organizationId,
        portal.id,
        "assistant",
        [{ type: "text", content: "Hello" }]
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(assistantMsg as never);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 99, name: "X" })
        .expect(400);

      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_BLOCK_INDEX_INVALID);
    });

    // #312 (supersedes the #273 gate): durable viz kinds now pin; the
    // server-side rejection remains for transient kinds, with the same
    // typed code.
    it("returns 400 PORTAL_RESULT_TYPE_NOT_PINNABLE for a transient block", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const assistantMsg = createPortalMessage(
        organizationId,
        portal.id,
        "assistant",
        [
          { type: "text", content: "Import running." },
          {
            type: "bulk-job-progress",
            content: {
              jobId: "job-1",
              expectedRecords: 500,
            },
          },
        ]
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(assistantMsg as never);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 1, name: "My Import" })
        .expect(400);

      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_TYPE_NOT_PINNABLE);

      // The text block in the same message still pins.
      await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 0, name: "The narrative" })
        .expect(201);
    });

    // #640: a viz pin stores its recipe — the program and its query — never
    // the block's rows.
    it("pins a d3 block as its program and query, without rows", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const pipeline = {
        sql: "SELECT 1 AS x",
        stationId: station.id,
        organizationId,
      };
      const assistantMsg = createPortalMessage(
        organizationId,
        portal.id,
        "assistant",
        [
          { type: "text", content: "Here is the chart." },
          {
            type: "d3",
            content: {
              program: "api.svg.append('g');",
              rows: [{ x: 1 }],
              pipeline,
            },
          },
        ]
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(assistantMsg as never);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 1, name: "My Chart" })
        .expect(201);

      const pr = res.body.payload.portalResult;
      expect(pr.type).toBe("d3");
      expect(pr.content).toEqual({
        program: "api.svg.append('g');",
        pipeline,
      });
    });

    // #640: rows staged with no query (a produceFromRows handle) have nothing
    // to re-run, so they can't be pinned — never a snapshot.
    it("refuses a handle-backed table with no query to re-run", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const { PortalSqlHandleService } =
        await import("../../../services/portal-sql-handle.service.js");
      const { envelope } = await PortalSqlHandleService.produceFromRows({
        rows: [{ a: 1 }, { a: 2 }, { a: 3 }],
        stationId: station.id,
        organizationId,
      });

      const assistantMsg = createPortalMessage(
        organizationId,
        portal.id,
        "assistant",
        [{ type: "data-table", content: { ...envelope } }]
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(assistantMsg as never);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 0, name: "My Table" })
        .expect(422);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_NOT_REEXECUTABLE);
      const stored = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portalResults);
      expect(stored).toHaveLength(0);
    });

    // #312 smoke find: the display block for a query-backed handle carries no
    // `sql` — the pipeline must derive from the server-side handle meta.
    it("derives a query-backed table pin's pipeline from the handle meta", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const { PortalSqlHandleService } =
        await import("../../../services/portal-sql-handle.service.js");
      const { envelope } = await PortalSqlHandleService.produce({
        sql: "SELECT 1 AS x",
        stationId: station.id,
        organizationId,
        userId,
      });

      // The persisted display block strips the envelope's sql — mirror that.
      const blockContent: Record<string, unknown> = { ...envelope };
      delete blockContent.sql;
      const assistantMsg = createPortalMessage(
        organizationId,
        portal.id,
        "assistant",
        [{ type: "data-table", content: blockContent }]
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(assistantMsg as never);

      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 0, name: "Query Table" })
        .expect(201);

      const pr = res.body.payload.portalResult;
      expect(pr.content.pipeline).toEqual({
        sql: "SELECT 1 AS x",
        stationId: station.id,
        organizationId,
      });
      expect(pr.content.queryHandle).toBeUndefined();
      expect(pr.content.rows).toBeUndefined();
    });

    /**
     * #349/#640: an INLINE table block carries its own pipeline, so pinning one
     * yields a live pin: its stored rows are dropped and its data re-runs on
     * read. A failure here points upstream at the sink or the block
     * projection, not at `portal-result-pin.service.ts`.
     */
    it("an inline data-table pin reads live data end to end", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const pipeline = {
        sql: "SELECT 1 AS x",
        stationId: station.id,
        organizationId,
      };
      const assistantMsg = createPortalMessage(
        organizationId,
        portal.id,
        "assistant",
        [
          {
            type: "data-table",
            content: {
              type: "data-table",
              columns: ["x"],
              rows: [{ x: 999 }], // the block's rows, never stored
              pipeline,
            },
          },
        ]
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalMessages)
        .values(assistantMsg as never);

      const pinRes = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 0, name: "Inline Table" })
        .expect(201);

      const pin = pinRes.body.payload.portalResult;
      expect(pin.type).toBe("data-table");
      expect(pin.content).toEqual({ columns: ["x"], pipeline });

      const live = await request(app)
        .get(`/api/portal-results/${pin.id}/data`)
        .expect(200);

      // #1349: a number column is described; a computed one is unitless.
      expect(live.body.payload).toEqual({
        kind: "inline",
        rows: [{ x: 1 }],
        numberColumns: { x: { unit: null, scale: null } },
      });
    });
  });

  // #1370: a pin registers the period sets its SQL names when it's saved,
  // in the pin's own transaction, and frees them when it's deleted.
  describe("period sets a pin uses (#1370)", () => {
    const pinD3 = async (sqlText: string) => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const set = await PeriodSetService.create(organizationId, userId, {
        key: "goal_window",
        name: "Goal window",
        definition: {
          kind: "listed",
          periods: [
            { name: "Spring goal", start: "2025-03-15", end: "2025-09-14" },
          ],
        },
      });
      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      await (db as ReturnType<typeof drizzle>).insert(portalMessages).values(
        createPortalMessage(organizationId, portal.id, "assistant", [
          { type: "text", content: "Here is the chart." },
          {
            type: "d3",
            content: {
              program: "api.svg.append('g');",
              rows: [{ x: 1 }],
              pipeline: {
                sql: sqlText,
                stationId: station.id,
                organizationId,
              },
            },
          },
        ]) as never
      );
      const res = await request(app)
        .post("/api/portal-results")
        .send({ portalId: portal.id, blockIndex: 1, name: "By goal" });
      return { res, setId: set.periodSet.id, portalId: portal.id };
    };

    const referrers = async (setId: string) =>
      (
        await (db as ReturnType<typeof drizzle>)
          .select()
          .from(schema.periodSetReferences)
          .where(eq(schema.periodSetReferences.periodSetId, setId))
      ).map((r) => r.referrerId);

    it("registers the sets on pin, and frees them on delete", async () => {
      const { res, setId } = await pinD3(
        "SELECT period_of(DATE '2025-06-01', 'goal_window') AS x"
      );
      expect(res.status).toBe(201);
      const pinId = res.body.payload.portalResult.id as string;
      expect(await referrers(setId)).toEqual([pinId]);

      await request(app).delete(`/api/portal-results/${pinId}`).expect(200);
      expect(await referrers(setId)).toEqual([]);
    });

    it("refuses a pin naming a set the org doesn't have, leaving no pin", async () => {
      const { res, portalId } = await pinD3(
        "SELECT period_of(DATE '2025-06-01', 'campaign') AS x"
      );
      expect(res.status).toBe(400);
      expect(res.body.message).toBe(
        "unknown period set: 'campaign'. Known: calendar_month, calendar_quarter, calendar_year, fiscal_year, goal_window"
      );
      expect(res.body.details).toEqual({ reason: "unknown_period_set" });
      const pins = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portalResults)
        .where(eq(portalResults.portalId, portalId));
      expect(pins).toEqual([]);
    });
  });

  // #640: a pin stores no snapshot to refresh; its data is read live.
  describe("POST /api/portal-results/:id/refresh", () => {
    it("is gone", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);
      await request(app)
        .post(`/api/portal-results/${generateId()}/refresh`)
        .expect(404);
    });
  });

  // ── GET /api/portal-results ───────────────────────────────────────

  describe("GET /api/portal-results", () => {
    it("returns saved results for org", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const result = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app).get("/api/portal-results").expect(200);

      expect(res.body.payload.portalResults).toHaveLength(1);
      expect(res.body.payload.total).toBe(1);
      // #640: list rows carry the definer too.
      expect(res.body.payload.portalResults[0].definer.id).toBe("SYSTEM_TEST");
      expect(res.body.payload.portalResults[0].viewerIsDefiner).toBe(false);
    });

    it("filters by stationId", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const stationA = createStation(organizationId);
      const stationB = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values([stationA as never, stationB as never]);

      const portalA = createPortal(organizationId, stationA.id);
      const portalB = createPortal(organizationId, stationB.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([portalA as never, portalB as never]);

      const resultA = createPortalResult(
        organizationId,
        stationA.id,
        portalA.id
      );
      const resultB = createPortalResult(
        organizationId,
        stationB.id,
        portalB.id
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values([resultA as never, resultB as never]);

      const res = await request(app)
        .get(`/api/portal-results?stationId=${stationA.id}`)
        .expect(200);

      expect(res.body.payload.portalResults).toHaveLength(1);
      expect(res.body.payload.portalResults[0].id).toBe(resultA.id);
    });
    it("filters by portalId", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portalA = createPortal(organizationId, station.id);
      const portalB = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([portalA as never, portalB as never]);

      const resultA = createPortalResult(
        organizationId,
        station.id,
        portalA.id
      );
      const resultB = createPortalResult(
        organizationId,
        station.id,
        portalB.id
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values([resultA as never, resultB as never]);

      const res = await request(app)
        .get(`/api/portal-results?portalId=${portalA.id}`)
        .expect(200);

      expect(res.body.payload.portalResults).toHaveLength(1);
      expect(res.body.payload.portalResults[0].id).toBe(resultA.id);
    });

    it("attaches portalName when include=portal", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      (portal as Record<string, unknown>).name = "Sales Portal";
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const result = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app)
        .get("/api/portal-results?include=portal")
        .expect(200);

      expect(res.body.payload.portalResults).toHaveLength(1);
      expect(res.body.payload.portalResults[0].portalName).toBe("Sales Portal");
    });

    it("returns portalName as null when portalId is null", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const result = createPortalResult(
        organizationId,
        station.id,
        null as unknown as string,
        { portalId: null }
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app)
        .get("/api/portal-results?include=portal")
        .expect(200);

      expect(res.body.payload.portalResults).toHaveLength(1);
      expect(res.body.payload.portalResults[0].portalName).toBeNull();
    });

    it("omits portalName when include is absent", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const result = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app).get("/api/portal-results").expect(200);

      expect(res.body.payload.portalResults[0]).not.toHaveProperty(
        "portalName"
      );
    });
  });

  // ── GET /api/portal-results/:id ─────────────────────────────────

  describe("GET /api/portal-results/:id", () => {
    it("returns a portal result by ID", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const result = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app)
        .get(`/api/portal-results/${result.id}`)
        .expect(200);

      expect(res.body.payload.portalResult).toBeDefined();
      expect(res.body.payload.portalResult.id).toBe(result.id);
      expect(res.body.payload.portalResult.name).toBe("My Result");
    });

    // #640: a reader learns whose access the pin's data shows.
    it("#1127: says whether the caller can open the source portal", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);
      const own = {
        ...createPortal(organizationId, station.id),
        createdBy: userId,
      };
      const theirs = {
        ...createPortal(organizationId, station.id),
        createdBy: "another-user",
      };
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([own as never, theirs as never]);
      const fromOwn = createPortalResult(organizationId, station.id, own.id);
      const fromTheirs = createPortalResult(
        organizationId,
        station.id,
        theirs.id
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values([fromOwn as never, fromTheirs as never]);

      const a = await request(app)
        .get(`/api/portal-results/${fromOwn.id}`)
        .expect(200);
      expect(a.body.payload.portalResult.portalReadable).toBe(true);

      const b = await request(app)
        .get(`/api/portal-results/${fromTheirs.id}`)
        .expect(200);
      expect(b.body.payload.portalResult.portalReadable).toBe(false);
    });

    it("names the definer, and whether the caller is them", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      const mine = createPortalResult(organizationId, station.id, portal.id, {
        createdBy: userId,
        definerPrincipalId: userId,
      });
      const theirs = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values([mine, theirs] as never);

      const own = await request(app)
        .get(`/api/portal-results/${mine.id}`)
        .expect(200);
      expect(own.body.payload.portalResult.definer).toEqual({
        id: userId,
        displayName: "Test User",
      });
      expect(own.body.payload.portalResult.viewerIsDefiner).toBe(true);

      const other = await request(app)
        .get(`/api/portal-results/${theirs.id}`)
        .expect(200);
      expect(other.body.payload.portalResult.definer.id).toBe("SYSTEM_TEST");
      expect(other.body.payload.portalResult.viewerIsDefiner).toBe(false);
    });

    it("returns 404 for non-existent ID", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app).get(`/api/portal-results/${generateId()}`).expect(404);
    });

    it("returns 404 for soft-deleted result", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const result = createPortalResult(organizationId, station.id, portal.id, {
        deleted: now,
        deletedBy: "SYSTEM_TEST",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      await request(app).get(`/api/portal-results/${result.id}`).expect(404);
    });
  });

  // ── PATCH /api/portal-results/:id ────────────────────────────────

  describe("PATCH /api/portal-results/:id", () => {
    it("renames a portal result", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const result = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app)
        .patch(`/api/portal-results/${result.id}`)
        .send({ name: "Renamed Result" })
        .expect(200);

      expect(res.body.payload.portalResult.name).toBe("Renamed Result");
    });

    it("returns 404 for unknown result", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app)
        .patch(`/api/portal-results/${generateId()}`)
        .send({ name: "X" })
        .expect(404);
    });

    it("#742: a missing name is 400 PORTAL_RESULT_INVALID_PAYLOAD", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/portal-results/${generateId()}`)
        .send({})
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        "Invalid pin payload: name: " + res.body.details.issues[0].message
      );
      expect(res.body.details.issues[0].path).toEqual(["name"]);
    });

    // #745: a wrongly typed or unknown key is a 400 naming it.
    it("returns 400 naming name when it isn't a string", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/portal-results/${generateId()}`)
        .send({ name: 123 })
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_RESULT_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/^Invalid pin payload: name: /);
    });

    it("returns 400 for an unknown key", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/portal-results/${generateId()}`)
        .send({ name: "X", portalId: "p" })
        .expect(400);
      expect(res.body.details.issues[0].code).toBe("unrecognized_keys");
    });

    it("stores a trimmed name", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      const result = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app)
        .patch(`/api/portal-results/${result.id}`)
        .send({ name: "  Trimmed  " })
        .expect(200);
      expect(res.body.payload.portalResult.name).toBe("Trimmed");
    });
  });

  // ── DELETE /api/portal-results/:id ───────────────────────────────

  describe("DELETE /api/portal-results/:id", () => {
    it("soft-deletes a portal result", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const result = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values(result as never);

      const res = await request(app)
        .delete(`/api/portal-results/${result.id}`)
        .expect(200);

      expect(res.body.payload.id).toBe(result.id);
    });

    // #1171: a pin's shares go with it, as a curated view's do. They used to
    // stay in permission_grants, pointing at the deleted pin.
    it("hard-deletes the pin's share grants and no other object's", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const other = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        "auth0|portal-results-router-test-other-org"
      );
      const station = createStation(organizationId);
      await (db as ReturnType<typeof drizzle>)
        .insert(stations)
        .values(station as never);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      const doomed = createPortalResult(organizationId, station.id, portal.id);
      const kept = createPortalResult(organizationId, station.id, portal.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portalResults)
        .values([doomed, kept] as never);
      const grant = (
        orgId: string,
        principalType: "user" | "role",
        principalId: string,
        verb: "read" | "write",
        resourceId: string
      ) => ({
        id: generateId(),
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
        organizationId: orgId,
        principalType,
        principalId,
        effect: "allow",
        verb,
        resourceType: "pin",
        resourceId,
        condition: null,
        conditionParam: null,
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.permissionGrants)
        .values([
          grant(organizationId, "user", userId, "read", doomed.id),
          grant(organizationId, "user", userId, "write", doomed.id),
          // A team share's principal, as GrantService.granteePrincipal writes it.
          grant(
            organizationId,
            "role",
            `sysrole:${organizationId}:member`,
            "read",
            doomed.id
          ),
          grant(organizationId, "user", userId, "read", kept.id),
          // Another org's grant naming the same id is never touched.
          grant(other.organizationId, "user", other.userId, "read", doomed.id),
        ] as never);

      await request(app).delete(`/api/portal-results/${doomed.id}`).expect(200);

      const rows = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.permissionGrants);
      const left = rows.map((r) => [r.organizationId, r.resourceId, r.verb]);
      expect(left).toHaveLength(2);
      expect(left).toEqual(
        expect.arrayContaining([
          [organizationId, kept.id, "read"],
          [other.organizationId, doomed.id, "read"],
        ])
      );
    });

    it("returns 404 for unknown result", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app)
        .delete(`/api/portal-results/${generateId()}`)
        .expect(404);
    });
  });
});
