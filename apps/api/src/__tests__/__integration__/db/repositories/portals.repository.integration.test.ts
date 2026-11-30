/**
 * Integration tests for the PortalsRepository.
 *
 * Tests run against a real PostgreSQL database provided by the docker-compose postgres-test service (see `__integration__/setup.ts`).
 */

import { describe, it, expect, beforeEach, afterEach } from "@jest/globals";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";

import { PortalsRepository } from "../../../../db/repositories/portals.repository.js";
import type { DbClient } from "../../../../db/repositories/base.repository.js";
import * as schema from "../../../../db/schema/index.js";
import type { PortalInsert } from "../../../../db/schema/zod.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../../utils/application.util.js";

describe("PortalsRepository Integration Tests", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let repo: PortalsRepository;
  let orgId: string;
  let stationId: string;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set - setup.ts should have set this");
    }

    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    repo = new PortalsRepository();

    await teardownOrg(db as ReturnType<typeof drizzle>);

    const user = createUser(`auth0|${generateId()}`);
    await (db as ReturnType<typeof drizzle>)
      .insert(schema.users)
      .values(user as never);
    const org = createOrganization(user.id);
    await (db as ReturnType<typeof drizzle>)
      .insert(schema.organizations)
      .values(org as never);
    orgId = org.id;

    // Seed a station for portal tests
    const now = Date.now();
    stationId = generateId();
    await (db as ReturnType<typeof drizzle>).insert(schema.stations).values({
      id: stationId,
      organizationId: orgId,
      name: "Test Station",
      description: null,
      toolPacks: ["data_query"],
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
  });

  afterEach(async () => {
    await connection.end();
  });

  // ── Helpers ──────────────────────────────────────────────────────

  function makePortal(overrides?: Partial<PortalInsert>): PortalInsert {
    const now = Date.now();
    return {
      id: generateId(),
      organizationId: orgId,
      stationId,
      name: `portal-${generateId().slice(0, 8)}`,
      lastOpened: null,
      created: now,
      createdBy: "test-system",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
      ...overrides,
    } as PortalInsert;
  }

  // ── create ───────────────────────────────────────────────────────

  describe("create", () => {
    it("should insert and return the full row", async () => {
      const data = makePortal({ name: "my-portal" });
      const created = await repo.create(data, db);

      expect(created.id).toBe(data.id);
      expect(created.name).toBe("my-portal");
      expect(created.stationId).toBe(stationId);
      expect(created.organizationId).toBe(orgId);
    });
  });

  // ── findById ───────────────────────────────────────────────────

  describe("findById", () => {
    it("should return a portal by id", async () => {
      const data = makePortal({ name: "find-me" });
      await repo.create(data, db);

      const found = await repo.findById(data.id, db);
      expect(found).toBeDefined();
      expect(found!.id).toBe(data.id);
      expect(found!.name).toBe("find-me");
    });

    it("should exclude soft-deleted portals", async () => {
      const portal = await repo.create(makePortal(), db);
      await repo.softDelete(portal.id, "test-system", db);

      const found = await repo.findById(portal.id, db);
      expect(found).toBeUndefined();
    });
  });

  // ── findByStation ──────────────────────────────────────────────

  describe("findByStation", () => {
    it("should return portals for a station", async () => {
      await repo.create(makePortal({ name: "alpha" }), db);
      await repo.create(makePortal({ name: "beta" }), db);

      const results = await repo.findByStation(stationId, {}, db);
      expect(results).toHaveLength(2);
      results.forEach((p) => expect(p.stationId).toBe(stationId));
    });

    it("should exclude soft-deleted portals", async () => {
      const portal = await repo.create(makePortal(), db);
      await repo.create(makePortal(), db);
      await repo.softDelete(portal.id, "test-system", db);

      const results = await repo.findByStation(stationId, {}, db);
      expect(results).toHaveLength(1);
      expect(results[0].id).not.toBe(portal.id);
    });

    it("should return empty array for unknown station", async () => {
      const results = await repo.findByStation("unknown-station", {}, db);
      expect(results).toHaveLength(0);
    });
  });

  // ── findRecentByOrg ────────────────────────────────────────────

  // #1142: the include=station path orders exactly as the plain list does.
  describe("findMany with include station", () => {
    it("puts never-opened portals last and breaks ties by id, with the station's name", async () => {
      const now = Date.now();
      const opened = await repo.create(
        makePortal({ name: "opened", created: now - 5000, lastOpened: now }),
        db
      );
      const tiedA = await repo.create(
        makePortal({ name: "never-a", created: now, lastOpened: null }),
        db
      );
      const tiedB = await repo.create(
        makePortal({ name: "never-b", created: now, lastOpened: null }),
        db
      );
      const order = {
        orderBy: {
          column: schema.portals.lastOpened,
          direction: "desc" as const,
        },
      };

      const withStation = (await repo.findMany(
        eq(schema.portals.organizationId, orgId),
        { ...order, include: ["station"] },
        db
      )) as unknown as { id: string; stationName: string | null }[];
      const plain = await repo.findMany(
        eq(schema.portals.organizationId, orgId),
        order,
        db
      );

      const ties = [tiedA.id, tiedB.id].sort().reverse();
      expect(withStation.map((p) => p.id)).toEqual([opened.id, ...ties]);
      expect(plain.map((p) => p.id)).toEqual(withStation.map((p) => p.id));
      expect(withStation[0].stationName).toBe("Test Station");
    });
  });

  describe("findRecentByOrg", () => {
    it("should return portals ordered by lastOpened desc", async () => {
      const now = Date.now();
      await repo.create(
        makePortal({ name: "oldest", created: now, lastOpened: now - 2000 }),
        db
      );
      await repo.create(
        makePortal({ name: "middle", created: now, lastOpened: now - 1000 }),
        db
      );
      await repo.create(
        makePortal({ name: "newest", created: now, lastOpened: now }),
        db
      );

      const results = await repo.findRecentByOrg(orgId, 10, db);
      expect(results).toHaveLength(3);
      expect(results[0].name).toBe("newest");
      expect(results[1].name).toBe("middle");
      expect(results[2].name).toBe("oldest");
    });

    it("should order by lastOpened independent of created", async () => {
      const now = Date.now();
      // Portal created first but opened most recently
      await repo.create(
        makePortal({
          name: "old-but-recent",
          created: now - 5000,
          lastOpened: now,
        }),
        db
      );
      // Portal created last but opened earlier
      await repo.create(
        makePortal({
          name: "new-but-stale",
          created: now,
          lastOpened: now - 3000,
        }),
        db
      );

      const results = await repo.findRecentByOrg(orgId, 10, db);
      expect(results[0].name).toBe("old-but-recent");
      expect(results[1].name).toBe("new-but-stale");
    });

    it("should respect the limit parameter", async () => {
      const now = Date.now();
      await repo.create(makePortal({ lastOpened: now - 2000 }), db);
      await repo.create(makePortal({ lastOpened: now - 1000 }), db);
      await repo.create(makePortal({ lastOpened: now }), db);

      const results = await repo.findRecentByOrg(orgId, 2, db);
      expect(results).toHaveLength(2);
    });

    it("should exclude soft-deleted portals", async () => {
      const now = Date.now();
      const portal = await repo.create(makePortal({ lastOpened: now }), db);
      await repo.create(makePortal({ lastOpened: now - 1000 }), db);
      await repo.softDelete(portal.id, "test-system", db);

      const results = await repo.findRecentByOrg(orgId, 10, db);
      expect(results).toHaveLength(1);
      expect(results[0].id).not.toBe(portal.id);
    });
  });

  // ── lastActivityByStation (#1080) ─────────────────────────────

  describe("lastActivityByStation", () => {
    const ME = "user-me";

    async function seedStation(organizationId = orgId): Promise<string> {
      const id = generateId();
      await (db as ReturnType<typeof drizzle>).insert(schema.stations).values({
        id,
        organizationId,
        name: `station-${id.slice(0, 8)}`,
        description: null,
        toolPacks: ["data_query"],
        created: Date.now(),
        createdBy: "SYSTEM_TEST",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      return id;
    }

    it("returns each station's latest activity across the user's portals", async () => {
      const other = await seedStation();
      await repo.create(
        makePortal({ createdBy: ME, created: 1_000, lastOpened: 5_000 }),
        db
      );
      await repo.create(
        makePortal({ createdBy: ME, created: 2_000, lastOpened: 9_000 }),
        db
      );
      await repo.create(
        makePortal({
          stationId: other,
          createdBy: ME,
          created: 3_000,
          lastOpened: 4_000,
        }),
        db
      );

      const map = await repo.lastActivityByStation(
        orgId,
        ME,
        [stationId, other],
        db
      );
      expect(map.get(stationId)).toBe(9_000);
      expect(map.get(other)).toBe(4_000);
      expect(typeof map.get(stationId)).toBe("number");
    });

    it("counts a never-opened portal by its created time", async () => {
      await repo.create(
        makePortal({ createdBy: ME, created: 1_000, lastOpened: 2_000 }),
        db
      );
      await repo.create(
        makePortal({ createdBy: ME, created: 7_000, lastOpened: null }),
        db
      );

      const map = await repo.lastActivityByStation(orgId, ME, [stationId], db);
      expect(map.get(stationId)).toBe(7_000);
    });

    it("ignores another user's portals", async () => {
      await repo.create(
        makePortal({ createdBy: ME, created: 1_000, lastOpened: 2_000 }),
        db
      );
      await repo.create(
        makePortal({
          createdBy: "user-other",
          created: 1_000,
          lastOpened: 9_000,
        }),
        db
      );

      const map = await repo.lastActivityByStation(orgId, ME, [stationId], db);
      expect(map.get(stationId)).toBe(2_000);
    });

    it("ignores portals in another organization", async () => {
      const user = createUser(`auth0|${generateId()}`);
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.users)
        .values(user as never);
      const otherOrg = createOrganization(user.id);
      await (db as ReturnType<typeof drizzle>)
        .insert(schema.organizations)
        .values(otherOrg as never);
      await repo.create(
        makePortal({
          organizationId: otherOrg.id,
          createdBy: ME,
          created: 1_000,
          lastOpened: 9_000,
        }),
        db
      );

      const map = await repo.lastActivityByStation(orgId, ME, [stationId], db);
      expect(map.has(stationId)).toBe(false);
    });

    it("ignores soft-deleted portals", async () => {
      await repo.create(
        makePortal({ createdBy: ME, created: 1_000, lastOpened: 2_000 }),
        db
      );
      await repo.create(
        makePortal({
          createdBy: ME,
          created: 1_000,
          lastOpened: 9_000,
          deleted: Date.now(),
          deletedBy: ME,
        }),
        db
      );

      const map = await repo.lastActivityByStation(orgId, ME, [stationId], db);
      expect(map.get(stationId)).toBe(2_000);
    });

    it("leaves a station with no portals out of the map", async () => {
      const empty = await seedStation();
      await repo.create(
        makePortal({ createdBy: ME, created: 1_000, lastOpened: 2_000 }),
        db
      );

      const map = await repo.lastActivityByStation(
        orgId,
        ME,
        [stationId, empty],
        db
      );
      expect(map.has(empty)).toBe(false);
      expect(map.size).toBe(1);
    });

    it("returns an empty map for no station ids", async () => {
      await repo.create(makePortal({ createdBy: ME }), db);
      const map = await repo.lastActivityByStation(orgId, ME, [], db);
      expect(map.size).toBe(0);
    });
  });

  // ── update ─────────────────────────────────────────────────────

  describe("update", () => {
    it("should modify fields and return updated row", async () => {
      const portal = await repo.create(makePortal({ name: "original" }), db);

      const updated = await repo.update(portal.id, { name: "renamed" }, db);

      expect(updated?.name).toBe("renamed");
    });
  });

  // ── softDelete ─────────────────────────────────────────────────

  describe("softDelete", () => {
    it("should set deleted timestamp and exclude row from subsequent reads", async () => {
      const portal = await repo.create(makePortal(), db);

      await repo.softDelete(portal.id, "test-system", db);

      const found = await repo.findById(portal.id, db);
      expect(found).toBeUndefined();

      const list = await repo.findByStation(stationId, {}, db);
      expect(list.find((p) => p.id === portal.id)).toBeUndefined();
    });
  });
});
