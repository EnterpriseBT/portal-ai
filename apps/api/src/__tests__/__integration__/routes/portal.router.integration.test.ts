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
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

const AUTH0_ID = "auth0|portal-router-test";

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

// Mock AnalyticsService.loadStation — it would need full DB setup with
// connector entities, records, etc. which is covered by its own tests.
jest.unstable_mockModule("../../../services/analytics.service.js", () => ({
  AnalyticsService: {
    loadStation: jest.fn<() => Promise<unknown>>().mockResolvedValue({
      entities: [],
      entityGroups: [],
      records: new Map(),
    }),
  },
}));

const { app } = await import("../../../app.js");
const { AgentTurnCeilingService } =
  await import("../../../services/agent-turn-ceiling.service.js");
const { DbService } = await import("../../../services/db.service.js");
const { PortalTurnGuardService } =
  await import("../../../services/portal-turn-guard.service.js");
const { getRedisClient } = await import("../../../utils/redis.util.js");
const { stations, stationToolpacks, portals, portalMessages, portalResults } =
  schema;

const now = Date.now();

function createStation(
  organizationId: string,
  overrides?: Partial<Record<string, unknown>> & { toolPacks?: string[] }
) {
  // Tests pass `toolPacks` as a sugar over the join-table seed.
  const { toolPacks: _toolPacks, ...rest } = overrides ?? {};
  return {
    id: generateId(),
    organizationId,
    name: "Test Station",
    description: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...rest,
  };
}

async function seedStationToolpacks(
  db: ReturnType<typeof drizzle>,
  stationId: string,
  slugs: string[]
): Promise<void> {
  if (slugs.length === 0) return;
  await db.insert(stationToolpacks).values(
    slugs.map((slug) => ({
      id: generateId(),
      stationId,
      builtinSlug: slug,
      organizationToolpackId: null,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    })) as never
  );
}

/**
 * Insert a station row and seed its toolpack join rows in one step,
 * matching the legacy `toolPacks` jsonb default of `["data_query"]`.
 */
async function insertStation(
  db: ReturnType<typeof drizzle>,
  station: ReturnType<typeof createStation>,
  options: { toolPacks?: string[] } = {}
): Promise<void> {
  await db.insert(stations).values(station as never);
  const slugs = options.toolPacks ?? ["data_query"];
  await seedStationToolpacks(db, station.id, slugs);
}

function createPortal(
  organizationId: string,
  stationId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    stationId,
    name: "Test Portal",
    lastOpened: null,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

describe("Portal Router", () => {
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

  // ── POST /api/portals ─────────────────────────────────────────────

  describe("POST /api/portals", () => {
    it("creates a portal for a valid station", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const res = await request(app)
        .post("/api/portals")
        .send({ stationId: station.id })
        .expect(201);

      expect(res.body.success).toBe(true);
      expect(res.body.payload.portalId).toBeTruthy();
      expect(res.body.payload.stationContext).toBeDefined();
      // #1100: the caller's identity is for the prompt, not the response.
      expect(res.body.payload.stationContext).not.toHaveProperty("caller");
    });

    it("returns 404 when station does not exist", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/portals")
        .send({ stationId: generateId() })
        .expect(404);

      expect(res.body.code).toBe(ApiCode.STATION_NOT_FOUND);
    });

    it("returns 400 when station has no tool packs", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station, {
        toolPacks: [],
      });

      const res = await request(app)
        .post("/api/portals")
        .send({ stationId: station.id })
        .expect(400);

      expect(res.body.code).toBe(ApiCode.PORTAL_STATION_NO_TOOLS);
    });

    it("returns 400 for invalid payload", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app).post("/api/portals").send({}).expect(400);
      // #742: a bad body is a payload error, not a missing portal.
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/^Invalid portal payload: /);
    });

    // #745: an unknown key is a 400 naming it, not silently dropped.
    it("#745: returns 400 for an unknown key", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post("/api/portals")
        .send({ stationId: generateId(), stationID: "typo" })
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        'Invalid portal payload: Unrecognized key: "stationID"'
      );
    });

    // #1079: the first question rides on create.
    describe("with an initialMessage (#1079)", () => {
      afterEach(() => {
        jest.restoreAllMocks();
      });

      const portalsOf = (organizationId: string) =>
        (db as ReturnType<typeof drizzle>)
          .select()
          .from(portals)
          .where(eq(portals.organizationId, organizationId));

      const messagesOf = (portalId: string) =>
        (db as ReturnType<typeof drizzle>)
          .select()
          .from(portalMessages)
          .where(eq(portalMessages.portalId, portalId));

      it("creates the portal with one trimmed user row and answers pending", async () => {
        const { organizationId, userId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station);

        const res = await request(app)
          .post("/api/portals")
          .send({
            stationId: station.id,
            initialMessage: "  What was Q3 revenue?  ",
          })
          .expect(201);

        expect(res.body.payload.initialMessage).toEqual({ status: "pending" });
        expect(res.headers["retry-after"]).toBeUndefined();
        const messages = await messagesOf(res.body.payload.portal.id);
        expect(messages).toHaveLength(1);
        expect(messages[0].role).toBe("user");
        expect(messages[0].createdBy).toBe(userId);
        expect(messages[0].organizationId).toBe(organizationId);
        expect(messages[0].blocks).toEqual([
          { type: "text", content: "What was Q3 revenue?" },
        ]);
      });

      // #1407: the sender's zone is stored on the message it sent.
      it("stores the sender's time zone on the initial message", async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station);

        const res = await request(app)
          .post("/api/portals")
          .send({
            stationId: station.id,
            initialMessage: "What time is it?",
            timeZone: "Asia/Tokyo",
          })
          .expect(201);

        const [message] = await messagesOf(res.body.payload.portal.id);
        expect(message.timeZone).toBe("Asia/Tokyo");
      });

      it("without one, answers no initialMessage and writes no message", async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station);
        const admission = jest.spyOn(AgentTurnCeilingService, "checkAdmission");

        const res = await request(app)
          .post("/api/portals")
          .send({ stationId: station.id })
          .expect(201);

        expect(res.body.payload).not.toHaveProperty("initialMessage");
        expect(await messagesOf(res.body.payload.portal.id)).toHaveLength(0);
        // No question, no turn: the ceiling isn't consulted.
        expect(admission).not.toHaveBeenCalled();
      });

      it.each([
        ["a blank", "   ", "Initial message is required"],
        [
          "an over-limit",
          "x".repeat(20_001),
          "Initial message must be 20000 characters or fewer",
        ],
      ])(
        "%s initialMessage is a 400 naming it, with no portal",
        async (_label, initialMessage, message) => {
          const { organizationId } = await seedUserAndOrg(
            db as ReturnType<typeof drizzle>,
            AUTH0_ID
          );
          const station = createStation(organizationId);
          await insertStation(db as ReturnType<typeof drizzle>, station);

          const res = await request(app)
            .post("/api/portals")
            .send({ stationId: station.id, initialMessage })
            .expect(400);

          expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
          expect(res.body.message).toBe(
            `Invalid portal payload: initialMessage: ${message}`
          );
          expect(await portalsOf(organizationId)).toHaveLength(0);
        }
      );

      it("a station with no tool packs is a 400 that consumes no turn", async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station, {
          toolPacks: [],
        });
        const admission = jest.spyOn(AgentTurnCeilingService, "checkAdmission");

        const res = await request(app)
          .post("/api/portals")
          .send({ stationId: station.id, initialMessage: "Hello" })
          .expect(400);

        expect(res.body.code).toBe(ApiCode.PORTAL_STATION_NO_TOOLS);
        expect(admission).not.toHaveBeenCalled();
        expect(await portalsOf(organizationId)).toHaveLength(0);
      });

      it("an unknown station is a 404 that consumes no turn", async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const admission = jest.spyOn(AgentTurnCeilingService, "checkAdmission");

        const res = await request(app)
          .post("/api/portals")
          .send({ stationId: generateId(), initialMessage: "Hello" })
          .expect(404);

        expect(res.body.code).toBe(ApiCode.STATION_NOT_FOUND);
        expect(admission).not.toHaveBeenCalled();
        expect(await portalsOf(organizationId)).toHaveLength(0);
      });

      it("a failed message insert leaves no portal behind", async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station);
        jest
          .spyOn(DbService.repository.portalMessages, "create")
          .mockRejectedValue(new Error("insert failed"));

        await request(app)
          .post("/api/portals")
          .send({ stationId: station.id, initialMessage: "Hello" })
          .expect(500);

        expect(await portalsOf(organizationId)).toHaveLength(0);
      });
    });
  });

  // ── GET /api/portals ──────────────────────────────────────────────

  describe("GET /api/portals", () => {
    it("returns portals scoped to org", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app).get("/api/portals").expect(200);

      expect(res.body.payload.portals).toHaveLength(1);
      expect(res.body.payload.portals[0].id).toBe(portal.id);
    });

    it("filters by stationId", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const stationA = createStation(organizationId);
      const stationB = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, stationA);
      await insertStation(db as ReturnType<typeof drizzle>, stationB);

      const portalA = createPortal(organizationId, stationA.id);
      const portalB = createPortal(organizationId, stationB.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([portalA as never, portalB as never]);

      const res = await request(app)
        .get(`/api/portals?stationId=${stationA.id}`)
        .expect(200);

      expect(res.body.payload.portals).toHaveLength(1);
      expect(res.body.payload.portals[0].id).toBe(portalA.id);
    });

    it("sorts portals by lastOpened desc", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const older = createPortal(organizationId, station.id, {
        name: "Older",
        lastOpened: now - 10000,
      });
      const newer = createPortal(organizationId, station.id, {
        name: "Newer",
        lastOpened: now,
      });

      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([older as never, newer as never]);

      const res = await request(app)
        .get("/api/portals?sortBy=lastOpened&sortOrder=desc")
        .expect(200);

      const names = res.body.payload.portals.map(
        (p: { name: string }) => p.name
      );
      expect(names[0]).toBe("Newer");
      expect(names[1]).toBe("Older");
    });

    it("#1075: puts never-opened portals last in a lastOpened desc sort", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const opened = createPortal(organizationId, station.id, {
        name: "Opened",
        lastOpened: now,
      });
      const neverOpened = createPortal(organizationId, station.id, {
        name: "Never opened",
        lastOpened: null,
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([neverOpened as never, opened as never]);

      const res = await request(app)
        .get("/api/portals?sortBy=lastOpened&sortOrder=desc&limit=1")
        .expect(200);
      expect(
        res.body.payload.portals.map((p: { name: string }) => p.name)
      ).toEqual(["Opened"]);
    });

    // #1142: include=station took its own path, with no NULLS LAST and no
    // tiebreaker; the dashboard and the launcher both ask for it.
    it("#1142: include=station puts never-opened portals last, opened ones newest first", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const older = createPortal(organizationId, station.id, {
        name: "Opened earlier",
        lastOpened: now - 60_000,
        createdBy: userId,
      });
      const newer = createPortal(organizationId, station.id, {
        name: "Opened last",
        lastOpened: now,
        createdBy: userId,
      });
      // Created after both: by creation time it would lead.
      const neverOpened = createPortal(organizationId, station.id, {
        name: "Never opened",
        lastOpened: null,
        created: now + 60_000,
        createdBy: userId,
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([neverOpened as never, older as never, newer as never]);

      for (const query of [
        "sortBy=lastOpened&sortOrder=desc&include=station",
        // The launcher's and the palette's params (RECENT_PORTALS_PARAMS).
        "mine=true&sortBy=lastOpened&sortOrder=desc&include=station",
      ]) {
        const res = await request(app).get(`/api/portals?${query}`).expect(200);
        expect(
          res.body.payload.portals.map((p: { name: string }) => p.name)
        ).toEqual(["Opened last", "Opened earlier", "Never opened"]);
        expect(res.body.payload.portals[0].stationName).toBe(station.name);
      }
    });

    it("#1142: include=station pages ties by id, without repeats or skips", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const tied = [1, 2, 3].map((n) =>
        createPortal(organizationId, station.id, {
          name: `Never opened ${n}`,
          lastOpened: null,
          // The caller's own, so the test doesn't lean on reading others'.
          createdBy: userId,
        })
      );
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(tied as never[]);

      const seen: string[] = [];
      for (const offset of [0, 1, 2]) {
        const res = await request(app)
          .get(
            `/api/portals?sortBy=lastOpened&sortOrder=desc&include=station&limit=1&offset=${offset}`
          )
          .expect(200);
        seen.push(res.body.payload.portals[0].id);
      }
      // The tiebreaker runs in the sort's direction.
      expect(seen).toEqual(
        tied
          .map((p) => p.id)
          .sort()
          .reverse()
      );
    });

    it("#1075: mine=true returns only the caller's own portals", async () => {
      const { organizationId, userId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const own = createPortal(organizationId, station.id, {
        name: "Mine",
        createdBy: userId,
      });
      const other = createPortal(organizationId, station.id, {
        name: "Someone else's",
        createdBy: "another-user",
      });
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values([own as never, other as never]);

      // #1127: the owner's role reaches only their own portals; an explicit
      // grant on portals lists the other one too, which `mine` then drops.
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.permissionGrants)
        .values({
          id: generateId(),
          organizationId,
          principalType: "user",
          principalId: userId,
          effect: "allow",
          verb: "read",
          resourceType: "portal",
          resourceId: null,
          condition: null,
          conditionParam: null,
          created: Date.now(),
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      const all = await request(app).get("/api/portals").expect(200);
      expect(all.body.payload.portals).toHaveLength(2);

      const mine = await request(app).get("/api/portals?mine=true").expect(200);
      expect(
        mine.body.payload.portals.map((p: { name: string }) => p.name)
      ).toEqual(["Mine"]);
      expect(mine.body.payload.total).toBe(1);
    });

    it("#1075: rejects a mine value other than true", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);
      await request(app).get("/api/portals?mine=yes").expect(400);
    });

    it("attaches stationName when include=station", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId, { name: "Research Lab" });
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .get("/api/portals?include=station")
        .expect(200);

      expect(res.body.payload.portals).toHaveLength(1);
      expect(res.body.payload.portals[0].stationName).toBe("Research Lab");
    });

    it("#1079: names no deleted station when include=station", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId, {
        name: "Gone Lab",
        deleted: Date.now(),
        deletedBy: "SYSTEM_TEST",
      });
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .get("/api/portals?include=station")
        .expect(200);

      expect(res.body.payload.portals).toHaveLength(1);
      expect(res.body.payload.portals[0].stationName).toBeNull();
    });

    it("omits stationName when include is absent", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app).get("/api/portals").expect(200);

      expect(res.body.payload.portals[0]).not.toHaveProperty("stationName");
    });
  });

  // ── GET /api/portals/:id ──────────────────────────────────────────

  describe("GET /api/portals/:id", () => {
    it("returns portal with messages", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .get(`/api/portals/${portal.id}`)
        .expect(200);

      expect(res.body.payload.portal.id).toBe(portal.id);
      expect(Array.isArray(res.body.payload.messages)).toBe(true);
    });

    it("returns 404 for unknown portal", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .get(`/api/portals/${generateId()}`)
        .expect(404);

      expect(res.body.code).toBe(ApiCode.PORTAL_NOT_FOUND);
    });
  });

  // ── DELETE /api/portals/:id ───────────────────────────────────────

  describe("DELETE /api/portals/:id", () => {
    it("soft-deletes a portal", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .delete(`/api/portals/${portal.id}`)
        .expect(200);

      expect(res.body.payload.id).toBe(portal.id);

      const [row] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portals)
        .where(eq(portals.id, portal.id));
      expect(row.deleted).not.toBeNull();
    });

    it("hard-deletes associated messages", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      await (db as ReturnType<typeof drizzle>).insert(portalMessages).values([
        {
          id: generateId(),
          portalId: portal.id,
          organizationId,
          role: "user",
          blocks: [{ type: "text", content: "Hello" }],
          created: now,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never,
        {
          id: generateId(),
          portalId: portal.id,
          organizationId,
          role: "assistant",
          blocks: [{ type: "text", content: "Hi" }],
          created: now + 1000,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never,
      ]);

      await request(app).delete(`/api/portals/${portal.id}`).expect(200);

      const remaining = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portalMessages)
        .where(eq(portalMessages.portalId, portal.id));
      expect(remaining).toHaveLength(0);
    });

    it("detaches pinned results but preserves them", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const resultId = generateId();
      await (db as ReturnType<typeof drizzle>).insert(portalResults).values({
        id: resultId,
        organizationId,
        stationId: station.id,
        portalId: portal.id,
        name: "Pinned Result",
        type: "text",
        content: { value: "kept" },
        created: now,
        createdBy: "SYSTEM_TEST",
        definerPrincipalType: "user",
        definerPrincipalId: "SYSTEM_TEST",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);

      await request(app).delete(`/api/portals/${portal.id}`).expect(200);

      const [row] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portalResults)
        .where(eq(portalResults.id, resultId));
      expect(row).toBeDefined();
      expect(row.portalId).toBeNull();
      expect(row.name).toBe("Pinned Result");
    });

    it("returns 404 for unknown portal", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app).delete(`/api/portals/${generateId()}`).expect(404);
    });
  });

  // ── PATCH /api/portals/:id ───────────────────────────────────────

  describe("PATCH /api/portals/:id", () => {
    it("renames a portal", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .patch(`/api/portals/${portal.id}`)
        .send({ name: "Updated Name" })
        .expect(200);

      expect(res.body.payload.portal.name).toBe("Updated Name");

      const [row] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portals)
        .where(eq(portals.id, portal.id));
      expect(row.name).toBe("Updated Name");
      expect(row.updated).not.toBeNull();
    });

    it("updates lastOpened", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const timestamp = Date.now();
      const res = await request(app)
        .patch(`/api/portals/${portal.id}`)
        .send({ lastOpened: timestamp })
        .expect(200);

      expect(res.body.payload.portal.lastOpened).toBe(timestamp);

      const [row] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portals)
        .where(eq(portals.id, portal.id));
      expect(row.lastOpened).toBe(timestamp);
      expect(row.updated).not.toBeNull();
    });

    it("updates both name and lastOpened simultaneously", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const timestamp = Date.now();
      const res = await request(app)
        .patch(`/api/portals/${portal.id}`)
        .send({ name: "New Name", lastOpened: timestamp })
        .expect(200);

      expect(res.body.payload.portal.name).toBe("New Name");
      expect(res.body.payload.portal.lastOpened).toBe(timestamp);
    });

    it("returns 400 when neither name nor lastOpened is provided", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/portals/${generateId()}`)
        .send({})
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        "Invalid portal payload: At least one field must be provided"
      );
    });

    // #745: a wrongly typed or unknown key is a 400 naming it. It used to be
    // ignored, or answered as though it hadn't been sent.
    it("returns 400 naming lastOpened when it isn't a number", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/portals/${generateId()}`)
        .send({ lastOpened: "1700000000" })
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/^Invalid portal payload: lastOpened: /);
      expect(res.body.details.issues[0].path).toEqual(["lastOpened"]);
    });

    it("returns 400 rather than dropping a wrongly typed name", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .patch(`/api/portals/${portal.id}`)
        .send({ name: 123, lastOpened: Date.now() })
        .expect(400);
      expect(res.body.details.issues[0].path).toEqual(["name"]);

      const [row] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(portals)
        .where(eq(portals.id, portal.id));
      expect(row.lastOpened).toBe(portal.lastOpened);
    });

    it("returns 400 for an unknown key", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .patch(`/api/portals/${generateId()}`)
        .send({ name: "New Name", extra: 1 })
        .expect(400);
      expect(res.body.message).toBe(
        'Invalid portal payload: Unrecognized key: "extra"'
      );
      expect(res.body.details.issues[0].code).toBe("unrecognized_keys");
    });

    it("stores a trimmed name", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .patch(`/api/portals/${portal.id}`)
        .send({ name: "  Trimmed  " })
        .expect(200);
      expect(res.body.payload.portal.name).toBe("Trimmed");
    });

    it("returns 400 when name is empty and lastOpened is absent", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app)
        .patch(`/api/portals/${generateId()}`)
        .send({ name: "   " })
        .expect(400);
    });

    it("returns 404 for unknown portal", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app)
        .patch(`/api/portals/${generateId()}`)
        .send({ name: "New Name" })
        .expect(404);
    });
  });

  // ── DELETE /api/portals/:id/messages ──────────────────────────────

  describe("DELETE /api/portals/:id/messages", () => {
    // #1244: a turn's answer can't land in a conversation just cleared.
    it("answers 409 PORTAL_TURN_IN_PROGRESS while a turn runs, and clears once it ends", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      const pendingId = generateId();
      await (db as ReturnType<typeof drizzle>).insert(portalMessages).values({
        id: pendingId,
        portalId: portal.id,
        organizationId,
        role: "user",
        blocks: [{ type: "text", content: "Hello" }],
        created: Date.now(),
        createdBy: "SYSTEM_TEST",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      const lockKey = PortalTurnGuardService.turnLockKey(portal.id, pendingId);
      await getRedisClient().set(lockKey, "tok", "PX", 60_000);

      try {
        const refused = await request(app)
          .delete(`/api/portals/${portal.id}/messages`)
          .expect(409);
        expect(refused.body.code).toBe(ApiCode.PORTAL_TURN_IN_PROGRESS);
        expect(refused.body.message).toBe(
          "This portal is still answering. Cancel the answer, then clear the conversation."
        );

        await getRedisClient().del(lockKey);
        const cleared = await request(app)
          .delete(`/api/portals/${portal.id}/messages`)
          .expect(200);
        expect(cleared.body.payload.deletedMessages).toBe(1);
      } finally {
        await getRedisClient().del(lockKey);
      }
    });

    // #1244 code review: a message just posted, whose stream hasn't taken
    // the turn yet, holds only the send claim.
    it("answers 409 PORTAL_TURN_IN_PROGRESS while a send holds the portal", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      const claimKey = PortalTurnGuardService.sendClaimKey(portal.id);
      await getRedisClient().set(claimKey, "1", "PX", 60_000);

      try {
        const refused = await request(app)
          .delete(`/api/portals/${portal.id}/messages`)
          .expect(409);
        expect(refused.body.code).toBe(ApiCode.PORTAL_TURN_IN_PROGRESS);
      } finally {
        await getRedisClient().del(claimKey);
      }
    });

    it("deletes all messages and returns count", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      // Seed two messages
      const baseTime = Date.now();
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.portalMessages)
        .values([
          {
            id: generateId(),
            portalId: portal.id,
            organizationId,
            role: "user",
            blocks: [{ type: "text", content: "Hello" }],
            created: baseTime,
            createdBy: "SYSTEM_TEST",
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          } as never,
          {
            id: generateId(),
            portalId: portal.id,
            organizationId,
            role: "assistant",
            blocks: [{ type: "text", content: "Hi there" }],
            created: baseTime + 1000,
            createdBy: "SYSTEM_TEST",
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          } as never,
        ]);

      const res = await request(app)
        .delete(`/api/portals/${portal.id}/messages`)
        .expect(200);

      expect(res.body.success).toBe(true);
      expect(res.body.payload.portalId).toBe(portal.id);
      expect(res.body.payload.deletedMessages).toBe(2);

      // Verify messages are gone
      const remaining = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.portalMessages)
        .where(eq(schema.portalMessages.portalId, portal.id));
      expect(remaining).toHaveLength(0);
    });

    it("returns 200 with zero count when portal has no messages", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .delete(`/api/portals/${portal.id}/messages`)
        .expect(200);

      expect(res.body.payload.deletedMessages).toBe(0);
    });

    it("returns 404 for unknown portal", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app)
        .delete(`/api/portals/${generateId()}/messages`)
        .expect(404);
    });
  });

  // ── POST /api/portals/:id/messages ────────────────────────────────

  // #1244: cancelling the running turn signals whichever instance runs it.
  describe("POST /api/portals/:id/turn/cancel (#1244)", () => {
    // An unanswered newest row is held by its turn lock unless `hold` says
    // otherwise: a cancel only lands on a turn something holds.
    const seedPortal = async (
      newestRole: "user" | "assistant" | null,
      hold: "lock" | "claim" | "none" = "lock"
    ) => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);
      const newestId = generateId();
      if (newestRole) {
        await (db as ReturnType<typeof drizzle>).insert(portalMessages).values({
          id: newestId,
          portalId: portal.id,
          organizationId,
          role: newestRole,
          blocks: [{ type: "text", content: "Chart the carriers" }],
          created: Date.now(),
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      }
      if (newestRole === "user" && hold !== "none") {
        const key =
          hold === "lock"
            ? PortalTurnGuardService.turnLockKey(portal.id, newestId)
            : PortalTurnGuardService.sendClaimKey(portal.id);
        await getRedisClient().set(key, "tok", "PX", 60_000);
        flagKeys.push(key);
      }
      return { portal, newestId };
    };
    const flagKeys: string[] = [];
    afterEach(async () => {
      if (flagKeys.length) await getRedisClient().del(...flagKeys);
      flagKeys.length = 0;
      jest.restoreAllMocks();
    });

    it("answers 202 with the pending message, records the flag and publishes the cancel", async () => {
      const { portal, newestId } = await seedPortal("user");
      const flagKey = PortalTurnGuardService.turnCancelKey(portal.id, newestId);
      flagKeys.push(flagKey);
      const subscriber = getRedisClient().duplicate();
      const received = new Promise<string>((resolve) =>
        subscriber.on("message", (_channel, message) => resolve(message))
      );
      await subscriber.subscribe(`portal-turn-cancel:${portal.id}`);

      try {
        const res = await request(app)
          .post(`/api/portals/${portal.id}/turn/cancel`)
          .send({})
          .expect(202);

        expect(res.body.payload).toEqual({ messageId: newestId });
        const published = JSON.parse(await received);
        expect(published).toEqual({
          messageId: newestId,
          cancelledBy: expect.any(String),
        });
        expect(await getRedisClient().get(flagKey)).toBe(published.cancelledBy);
        expect(await getRedisClient().pttl(flagKey)).toBeGreaterThan(0);
      } finally {
        await subscriber.quit();
      }
    });

    it("a cancel Redis runs after its deadline writes and announces nothing", async () => {
      // The shared client replays a command queued while Redis was down once
      // it reconnects; by then the caller has answered 503, so the late
      // script must be a no-op (#1244 smoke walk).
      const { portal, newestId } = await seedPortal("user");
      const flagKey = PortalTurnGuardService.turnCancelKey(portal.id, newestId);
      flagKeys.push(flagKey);
      const subscriber = getRedisClient().duplicate();
      const messages: string[] = [];
      subscriber.on("message", (_channel, message) => messages.push(message));
      await subscriber.subscribe(`portal-turn-cancel:${portal.id}`);

      try {
        // The deadline is read from Date.now() once, as the call starts.
        jest.spyOn(Date, "now").mockReturnValueOnce(Date.now() - 60_000);
        await expect(
          PortalTurnGuardService.requestCancel(portal.id, newestId, "u-late")
        ).rejects.toThrow(/deadline/);

        await new Promise((resolve) => setTimeout(resolve, 200));
        expect(await getRedisClient().exists(flagKey)).toBe(0);
        expect(messages).toEqual([]);
      } finally {
        await subscriber.quit();
      }
    });

    it("answers 202 again on a repeat cancel", async () => {
      const { portal, newestId } = await seedPortal("user");
      flagKeys.push(PortalTurnGuardService.turnCancelKey(portal.id, newestId));

      for (let i = 0; i < 2; i++) {
        const res = await request(app)
          .post(`/api/portals/${portal.id}/turn/cancel`)
          .send({})
          .expect(202);
        expect(res.body.payload).toEqual({ messageId: newestId });
      }
    });

    it("answers 409 PORTAL_TURN_NOT_RUNNING when the newest message is answered", async () => {
      const { portal } = await seedPortal("assistant");

      const res = await request(app)
        .post(`/api/portals/${portal.id}/turn/cancel`)
        .send({})
        .expect(409);

      expect(res.body.code).toBe(ApiCode.PORTAL_TURN_NOT_RUNNING);
      expect(res.body.message).toBe(
        "There's no answer being generated to cancel."
      );
    });

    // #1244 code review: a flag recorded with nothing running cancelled the
    // row's next run on sight.
    it("answers 409 PORTAL_TURN_NOT_RUNNING when nothing holds the unanswered row's turn", async () => {
      const { portal, newestId } = await seedPortal("user", "none");

      const res = await request(app)
        .post(`/api/portals/${portal.id}/turn/cancel`)
        .send({})
        .expect(409);

      expect(res.body.code).toBe(ApiCode.PORTAL_TURN_NOT_RUNNING);
      expect(
        await getRedisClient().exists(
          PortalTurnGuardService.turnCancelKey(portal.id, newestId)
        )
      ).toBe(0);
    });

    it("answers 202 for a message whose stream hasn't taken the turn yet (its send claim)", async () => {
      const { portal, newestId } = await seedPortal("user", "claim");
      flagKeys.push(PortalTurnGuardService.turnCancelKey(portal.id, newestId));

      const res = await request(app)
        .post(`/api/portals/${portal.id}/turn/cancel`)
        .send({})
        .expect(202);

      expect(res.body.payload).toEqual({ messageId: newestId });
    });

    it("answers 409 PORTAL_TURN_NOT_RUNNING for an empty conversation", async () => {
      const { portal } = await seedPortal(null);

      const res = await request(app)
        .post(`/api/portals/${portal.id}/turn/cancel`)
        .send({})
        .expect(409);

      expect(res.body.code).toBe(ApiCode.PORTAL_TURN_NOT_RUNNING);
    });

    it("answers 400 PORTAL_INVALID_PAYLOAD on an unknown key", async () => {
      const { portal } = await seedPortal("user");

      const res = await request(app)
        .post(`/api/portals/${portal.id}/turn/cancel`)
        .send({ messageId: "someone-elses" })
        .expect(400);

      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
    });

    it("answers 503 PORTAL_TURN_CANCEL_UNAVAILABLE when the cancel can't be recorded", async () => {
      const { portal } = await seedPortal("user");
      jest
        .spyOn(PortalTurnGuardService, "requestCancel")
        .mockRejectedValue(new Error("Redis timed out"));

      const res = await request(app)
        .post(`/api/portals/${portal.id}/turn/cancel`)
        .send({})
        .expect(503);

      expect(res.body.code).toBe(ApiCode.PORTAL_TURN_CANCEL_UNAVAILABLE);
      expect(res.body.message).toBe(
        "The answer couldn't be cancelled right now. Try again in a moment."
      );
    });

    it("answers 404 for a portal that doesn't exist", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post(`/api/portals/${generateId()}/turn/cancel`)
        .send({})
        .expect(404);

      expect(res.body.code).toBe(ApiCode.PORTAL_NOT_FOUND);
    });
  });

  describe("POST /api/portals/:id/messages", () => {
    // #745: an unknown key is a 400 naming it, not silently dropped.
    it("#745: returns 400 for an unknown key", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post(`/api/portals/${generateId()}/messages`)
        .send({ message: "hi", attachments: [] })
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        'Invalid message payload: Unrecognized key: "attachments"'
      );
    });

    it("persists a user message and returns streaming status", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .post(`/api/portals/${portal.id}/messages`)
        .send({ message: "What is the average revenue?" })
        .expect(200);

      expect(res.body.payload.portalId).toBe(portal.id);
      expect(res.body.payload.status).toBe("streaming");

      // Verify message was persisted
      const messages = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.portalMessages)
        .where(eq(schema.portalMessages.portalId, portal.id));
      expect(messages).toHaveLength(1);
      expect(messages[0].role).toBe("user");
    });

    // #1407: the turn answering this message resolves the sender's times
    // in the zone stored on it.
    it("stores the sender's time zone on the message, and none without one", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      await request(app)
        .post(`/api/portals/${portal.id}/messages`)
        .send({ message: "Book it for tomorrow 9am", timeZone: "Asia/Tokyo" })
        .expect(200);

      const [message] = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.portalMessages)
        .where(eq(schema.portalMessages.portalId, portal.id));
      expect(message.timeZone).toBe("Asia/Tokyo");
    });

    it("refuses a time zone that isn't one, writing nothing", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );
      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);
      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .post(`/api/portals/${portal.id}/messages`)
        .send({ message: "Hi", timeZone: "Mars/Olympus" })
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/timeZone/);
      const messages = await (db as ReturnType<typeof drizzle>)
        .select()
        .from(schema.portalMessages)
        .where(eq(schema.portalMessages.portalId, portal.id));
      expect(messages).toHaveLength(0);
    });

    it("returns 404 for unknown portal", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      await request(app)
        .post(`/api/portals/${generateId()}/messages`)
        .send({ message: "Hello" })
        .expect(404);
    });

    it("returns 400 for missing message", async () => {
      const { organizationId } = await seedUserAndOrg(
        db as ReturnType<typeof drizzle>,
        AUTH0_ID
      );

      const station = createStation(organizationId);
      await insertStation(db as ReturnType<typeof drizzle>, station);

      const portal = createPortal(organizationId, station.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(portals)
        .values(portal as never);

      const res = await request(app)
        .post(`/api/portals/${portal.id}/messages`)
        .send({})
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toMatch(/^Invalid message payload: /);
    });

    // #1139: a send while the portal's newest turn is still generating is
    // refused before anything is written or counted, so a second tab (or the
    // dashboard's start box) can't interleave two turns.
    describe("while a turn is in progress (#1139)", () => {
      const seedPortalWithPendingTurn = async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station);
        const portal = createPortal(organizationId, station.id);
        await (db as ReturnType<typeof drizzle>)
          .insert(portals)
          .values(portal as never);
        const pendingId = generateId();
        await (db as ReturnType<typeof drizzle>).insert(portalMessages).values({
          id: pendingId,
          portalId: portal.id,
          organizationId,
          role: "user",
          blocks: [{ type: "text", content: "First question" }],
          created: Date.now(),
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
        const lockKey = PortalTurnGuardService.turnLockKey(
          portal.id,
          pendingId
        );
        return { organizationId, station, portal, lockKey };
      };
      const lockKeys: string[] = [];
      const holdLock = async (key: string) => {
        lockKeys.push(key);
        await getRedisClient().set(key, "1", "PX", 60_000);
      };
      afterEach(async () => {
        if (lockKeys.length) await getRedisClient().del(...lockKeys);
        lockKeys.length = 0;
        jest.restoreAllMocks();
      });

      const userRows = async (portalId: string) =>
        (db as ReturnType<typeof drizzle>)
          .select()
          .from(portalMessages)
          .where(eq(portalMessages.portalId, portalId));

      it("answers 409 PORTAL_TURN_IN_PROGRESS, writing nothing and counting nothing", async () => {
        const { portal, lockKey } = await seedPortalWithPendingTurn();
        await holdLock(lockKey);
        const admission = jest.spyOn(AgentTurnCeilingService, "checkAdmission");

        const res = await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "Second question" })
          .expect(409);

        expect(res.body.code).toBe(ApiCode.PORTAL_TURN_IN_PROGRESS);
        expect(res.body.message).toBe(
          "This portal is still answering. Wait for the reply, then send again."
        );
        expect(admission).not.toHaveBeenCalled();
        expect(await userRows(portal.id)).toHaveLength(1);
      });

      it("accepts the send once the turn's lock is released", async () => {
        const { portal, lockKey } = await seedPortalWithPendingTurn();
        await holdLock(lockKey);
        await getRedisClient().del(lockKey);

        await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "Second question" })
          .expect(200);
        expect(await userRows(portal.id)).toHaveLength(2);
      });

      it("answers 404 for a deleted station before the 409", async () => {
        const { station, portal, lockKey } = await seedPortalWithPendingTurn();
        await holdLock(lockKey);
        await (db as ReturnType<typeof drizzle>)
          .update(stations)
          .set({ deleted: Date.now(), deletedBy: "SYSTEM_TEST" } as never)
          .where(eq(stations.id, station.id));

        const res = await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "Second question" })
          .expect(404);
        expect(res.body.code).toBe(ApiCode.STATION_NOT_FOUND);
      });

      it("ignores a lock held for an older message", async () => {
        const { organizationId, portal, lockKey } =
          await seedPortalWithPendingTurn();
        await holdLock(lockKey);
        // The pending turn was answered; its lock is a leftover the TTL
        // would reap.
        await (db as ReturnType<typeof drizzle>).insert(portalMessages).values({
          id: generateId(),
          portalId: portal.id,
          organizationId,
          role: "assistant",
          blocks: [{ type: "text", content: "An answer" }],
          created: Date.now() + 1000,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);

        await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "Second question" })
          .expect(200);
      });
    });

    // #1139 code review: the turn lock is only taken when the reply starts
    // streaming, after the message is saved. A short per-portal claim, taken
    // atomically with the check, covers that gap.
    describe("a second send before the reply starts (#1139)", () => {
      const seedPortal = async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station);
        const portal = createPortal(organizationId, station.id);
        await (db as ReturnType<typeof drizzle>)
          .insert(portals)
          .values(portal as never);
        return portal;
      };
      const claimKey = (portalId: string) => `portal-send:${portalId}`;
      const portalIds: string[] = [];
      afterEach(async () => {
        if (portalIds.length) {
          await getRedisClient().del(...portalIds.map(claimKey));
        }
        portalIds.length = 0;
        jest.restoreAllMocks();
      });

      it("refuses the second of two sends, keeping one message", async () => {
        const portal = await seedPortal();
        portalIds.push(portal.id);

        await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "First" })
          .expect(200);
        const res = await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "Second" })
          .expect(409);

        expect(res.body.code).toBe(ApiCode.PORTAL_TURN_IN_PROGRESS);
        const rows = await (db as ReturnType<typeof drizzle>)
          .select()
          .from(portalMessages)
          .where(eq(portalMessages.portalId, portal.id));
        expect(rows).toHaveLength(1);
      });

      it("accepts a send once the reply took over the claim", async () => {
        const portal = await seedPortal();
        portalIds.push(portal.id);
        await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "First" })
          .expect(200);
        await PortalTurnGuardService.releaseSendClaim(portal.id);

        await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "Second" })
          .expect(200);
      });

      it("releases the claim when the turn ceiling refuses the send", async () => {
        const portal = await seedPortal();
        portalIds.push(portal.id);
        jest
          .spyOn(AgentTurnCeilingService, "checkAdmission")
          .mockResolvedValue({
            allowed: false,
            retryAfterSeconds: 30,
          } as never);
        jest
          .spyOn(AgentTurnCeilingService, "refusalMessage")
          .mockReturnValue("Too many");

        await request(app)
          .post(`/api/portals/${portal.id}/messages`)
          .send({ message: "First" })
          .expect(429);
        expect(await getRedisClient().exists(claimKey(portal.id))).toBe(0);
      });
    });

    describe("PortalMessagesRepository.findNewest (#1139)", () => {
      it("returns the newest row, breaking a created tie by id", async () => {
        const { organizationId } = await seedUserAndOrg(
          db as ReturnType<typeof drizzle>,
          AUTH0_ID
        );
        const station = createStation(organizationId);
        await insertStation(db as ReturnType<typeof drizzle>, station);
        const portal = createPortal(organizationId, station.id);
        await (db as ReturnType<typeof drizzle>)
          .insert(portals)
          .values(portal as never);
        const at = Date.now();
        const row = (id: string, role: string, created: number) => ({
          id,
          portalId: portal.id,
          organizationId,
          role,
          blocks: [{ type: "text", content: id }],
          created,
          createdBy: "SYSTEM_TEST",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        });
        await (db as ReturnType<typeof drizzle>)
          .insert(portalMessages)
          .values([
            row("msg-a", "user", at),
            row("msg-c", "assistant", at + 1000),
            row("msg-b", "user", at + 1000),
          ] as never);

        const newest = await DbService.repository.portalMessages.findNewest(
          portal.id
        );
        expect(newest?.id).toBe("msg-c");
      });

      it("returns null for a portal with no messages", async () => {
        expect(
          await DbService.repository.portalMessages.findNewest(generateId())
        ).toBeNull();
      });
    });

    // #1079: the send route shares the portal message limit.
    it("returns 400 naming Message when it's over the limit", async () => {
      await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

      const res = await request(app)
        .post(`/api/portals/${generateId()}/messages`)
        .send({ message: "x".repeat(20_001) })
        .expect(400);
      expect(res.body.code).toBe(ApiCode.PORTAL_INVALID_PAYLOAD);
      expect(res.body.message).toBe(
        "Invalid message payload: message: Message must be 20000 characters or fewer"
      );
    });
  });
});
