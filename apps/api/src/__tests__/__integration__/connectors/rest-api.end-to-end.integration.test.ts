/**
 * End-to-end happy-path integration test for the REST API connector.
 *
 * Drives the full pipeline:
 *   1. seed org + user + rest-api connector definition + instance
 *   2. POST a new endpoint via the slice-4 route
 *   3. stub globalThis.fetch with two successive payloads
 *   4. call restApiAdapter.syncInstance directly, so the test stays focused
 *      on adapter behavior, not queue dispatch
 *   5. assert entity_records populate with correct sourceIds + checksums
 *   6. re-sync with a modified payload and assert created/updated/
 *      deleted counts.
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
import type { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, and, isNull, sql } from "drizzle-orm";
import postgres from "postgres";
import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";
import { asIfReleasedAt } from "../utils/release-mark.util.js";

const AUTH0_ID = "auth0|ci-test-rest-api-e2e";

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
const { restApiAdapter } =
  await import("../../../adapters/rest-api/rest-api.adapter.js");
const { wideTableReconcilerService } =
  await import("../../../services/wide-table-reconciler.service.js");
const { DbService } = await import("../../../services/db.service.js");

let connection!: ReturnType<typeof postgres>;
let db!: ReturnType<typeof drizzle>;
let orgId: string;
let userId: string;
let connDefId: string;
let instanceId: string;
let originalFetch: typeof globalThis.fetch;

beforeEach(async () => {
  if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
  connection = postgres(process.env.DATABASE_URL, { max: 1 });
  db = drizzle(connection, { schema });

  await teardownOrg(db);
  const seed = await seedUserAndOrg(db, AUTH0_ID);
  orgId = seed.organizationId;
  userId = seed.userId;

  connDefId = generateId();
  await db.insert(schema.connectorDefinitions).values({
    id: connDefId,
    slug: "rest-api",
    display: "REST API",
    category: "api",
    authType: "none",
    configSchema: null,
    capabilityFlags: { sync: true, read: true },
    isActive: true,
    version: "0.1.0",
    created: Date.now(),
    createdBy: userId,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  } as never);

  instanceId = generateId();
  await db.insert(schema.connectorInstances).values({
    id: instanceId,
    connectorDefinitionId: connDefId,
    organizationId: orgId,
    name: "Test REST API",
    status: "active",
    config: {
      baseUrl: "https://mock.example.com",
      auth: { mode: "none" },
    },
    credentials: null,
    lastSyncAt: null,
    lastErrorMessage: null,
    enabledCapabilityFlags: null,
    created: Date.now(),
    createdBy: userId,
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
  } as never);

  originalFetch = globalThis.fetch;
});

afterEach(async () => {
  globalThis.fetch = originalFetch;
  await connection.end();
});

function stubFetchOnce(body: unknown, status = 200) {
  globalThis.fetch = jest.fn<typeof fetch>().mockResolvedValueOnce(
    new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    })
  ) as unknown as typeof globalThis.fetch;
}

async function loadInstance() {
  const [row] = await db
    .select()
    .from(schema.connectorInstances)
    .where(eq(schema.connectorInstances.id, instanceId));
  return row;
}

describe("REST API connector — end-to-end sync", () => {
  it("creates endpoint via route, then syncInstance populates entity_records, then resync reports created/updated/deleted", async () => {
    // ── Step 1: create endpoint via the slice-4 route ─────────────────
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "users",
        label: "Users",
        config: {
          path: "/users",
          method: "GET",
          recordsPath: "",
          idField: "id",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    // ── Step 2: first sync — three users ──────────────────────────────
    stubFetchOnce([
      { id: "a", name: "Alice" },
      { id: "b", name: "Bob" },
      { id: "c", name: "Carol" },
    ]);

    const instance = await loadInstance();
    const result1 = await restApiAdapter.syncInstance!(
      instance as never,
      userId
    );
    expect(result1.recordCounts).toEqual({
      created: 3,
      updated: 0,
      unchanged: 0,
      deleted: 0,
      repeated: 0,
    });

    const records1 = await db
      .select()
      .from(schema.entityRecords)
      .where(
        and(
          eq(schema.entityRecords.connectorEntityId, entityId),
          isNull(schema.entityRecords.deleted)
        )
      );
    expect(records1).toHaveLength(3);
    expect(records1.map((r) => r.sourceId).sort()).toEqual(["a", "b", "c"]);
    expect(records1.every((r) => r.origin === "sync")).toBe(true);

    // ── Step 3: second sync — Alice updated, Carol dropped, Dave added
    stubFetchOnce([
      { id: "a", name: "Alice (updated)" },
      { id: "b", name: "Bob" },
      { id: "d", name: "Dave" },
    ]);

    const instance2 = await loadInstance();
    const result2 = await restApiAdapter.syncInstance!(
      instance2 as never,
      userId
    );
    expect(result2.recordCounts.created).toBe(1); // Dave
    expect(result2.recordCounts.updated).toBe(1); // Alice
    expect(result2.recordCounts.unchanged).toBe(1); // Bob
    expect(result2.recordCounts.deleted).toBe(1); // Carol

    // ── Step 4: verify final DB shape ─────────────────────────────────
    const records2 = await db
      .select()
      .from(schema.entityRecords)
      .where(
        and(
          eq(schema.entityRecords.connectorEntityId, entityId),
          isNull(schema.entityRecords.deleted)
        )
      );
    expect(records2.map((r) => r.sourceId).sort()).toEqual(["a", "b", "d"]);

    // Carol is soft-deleted, not hard-deleted.
    const allRecords = await db
      .select()
      .from(schema.entityRecords)
      .where(eq(schema.entityRecords.connectorEntityId, entityId));
    const carol = allRecords.find((r) => r.sourceId === "c");
    expect(carol).toBeTruthy();
    expect(carol!.deleted).not.toBeNull();

    // ── Step 5: instance.lastSyncAt updated ──────────────────────────
    const finalInstance = await loadInstance();
    expect(finalInstance.lastSyncAt).not.toBeNull();
    expect(finalInstance.lastErrorMessage).toBeNull();
  });

  it("walks recordsPath into a nested array", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "items",
        label: "Items",
        config: {
          path: "/items",
          method: "GET",
          recordsPath: "data.items",
          idField: "id",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    stubFetchOnce({
      data: { items: [{ id: "x" }, { id: "y" }] },
      meta: { total: 2 },
    });

    const instance = await loadInstance();
    const result = await restApiAdapter.syncInstance!(
      instance as never,
      userId
    );
    expect(result.recordCounts.created).toBe(2);

    const records = await db
      .select()
      .from(schema.entityRecords)
      .where(
        and(
          eq(schema.entityRecords.connectorEntityId, entityId),
          isNull(schema.entityRecords.deleted)
        )
      );
    expect(records.map((r) => r.sourceId).sort()).toEqual(["x", "y"]);
  });

  it("uses synthetic source ids when idField is unset (full replacement on resync)", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "events",
        label: "Events",
        config: {
          path: "/events",
          method: "GET",
          recordsPath: "",
          idField: null,
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    stubFetchOnce([{ name: "first" }, { name: "second" }]);
    const inst1 = await loadInstance();
    const r1 = await restApiAdapter.syncInstance!(inst1 as never, userId);
    expect(r1.recordCounts.created).toBe(2);

    stubFetchOnce([{ name: "third" }, { name: "fourth" }, { name: "fifth" }]);
    const inst2 = await loadInstance();
    const r2 = await restApiAdapter.syncInstance!(inst2 as never, userId);
    // Synthetic ids are run-keyed, so every prior record is "missing"
    // and every new record is "new" → full replacement diff.
    expect(r2.recordCounts.created).toBe(3);
    expect(r2.recordCounts.deleted).toBe(2);
    expect(r2.recordCounts.updated).toBe(0);

    const live = await db
      .select()
      .from(schema.entityRecords)
      .where(
        and(
          eq(schema.entityRecords.connectorEntityId, entityId),
          isNull(schema.entityRecords.deleted)
        )
      );
    expect(live).toHaveLength(3);
  });

  it("does not orphan wide rows on resync — the reap cleans er__ (#327)", async () => {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "widgets",
        label: "Widgets",
        config: {
          path: "/widgets",
          method: "GET",
          recordsPath: "",
          idField: null, // synthetic source ids → full replacement each run
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    // A field mapping so a wide table materializes (endpoint creation alone
    // doesn't map columns).
    const colDefId = generateId();
    await db.insert(schema.columnDefinitions).values({
      id: colDefId,
      organizationId: orgId,
      key: "widget_name",
      label: "Name",
      type: "string",
      description: null,
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
      system: false,
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    await db.insert(schema.fieldMappings).values({
      id: generateId(),
      organizationId: orgId,
      connectorEntityId: entityId,
      columnDefinitionId: colDefId,
      sourceField: "name",
      isPrimaryKey: false,
      normalizedKey: "name",
      required: false,
      defaultValue: null,
      format: null,
      enumValues: null,
      refNormalizedKey: null,
      refEntityKey: null,
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    // Reconcile via the singleton client (same test DB; the inserts above are
    // committed and visible). Avoids a DbClient-vs-drizzle-generic cast.
    await wideTableReconcilerService.reconcileEntity(entityId);

    const wideCount = async (): Promise<number> => {
      const r = (await db.execute(
        sql.raw(`SELECT count(*)::int AS n FROM "er__${entityId}"`)
      )) as unknown as Array<{ n: number }>;
      return r[0].n;
    };

    // First sync → 2 records, 2 wide rows.
    stubFetchOnce([{ name: "x" }, { name: "y" }]);
    await restApiAdapter.syncInstance!((await loadInstance()) as never, userId);
    expect(await wideCount()).toBe(2);

    // Resync (new run watermark → synthetic ids differ → full replacement).
    stubFetchOnce([{ name: "p" }, { name: "q" }]);
    const r2 = await restApiAdapter.syncInstance!(
      (await loadInstance()) as never,
      userId
    );
    // Precondition: the reap actually fired (old run replaced).
    expect(r2.recordCounts.deleted).toBe(2);
    expect(r2.recordCounts.created).toBe(2);

    const live = await db
      .select()
      .from(schema.entityRecords)
      .where(
        and(
          eq(schema.entityRecords.connectorEntityId, entityId),
          isNull(schema.entityRecords.deleted)
        )
      );
    expect(live).toHaveLength(2);

    // The reap deletes the reaped records' wide rows: only the current run's
    // 2 rows remain. Before #327 this would have been 4 orphans.
    expect(await wideCount()).toBe(2);
  });
  it("backfills a wide row that went missing, without the blind re-upsert (#440)", async () => {
    // The per-record path re-upserted EVERY unchanged record's wide row on
    // every sync, which incidentally backfilled rows missing from the mirror.
    // The batched writer stops doing that — ~398,000 speculative upserts per
    // sync on a large layer, each carrying a geometry audit — and instead asks
    // which unchanged records have no wide row.
    //
    // This is the guard on that swap. It needs a *keyed* endpoint: with
    // `idField: null` every sync mints a fresh generation, nothing is ever
    // classified unchanged, and the anti-join path never runs at all (which is
    // precisely what the #327 case above exercises).
    //
    // A regression here is silent, unbounded wide-table drift — the failure
    // #327 exists to prevent.
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "keyed_widgets",
        label: "Keyed Widgets",
        config: {
          path: "/keyed-widgets",
          method: "GET",
          recordsPath: "",
          idField: "name", // stable identity → resync classifies as unchanged
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;

    const colDefId = generateId();
    await db.insert(schema.columnDefinitions).values({
      id: colDefId,
      organizationId: orgId,
      key: "keyed_widget_name",
      label: "Name",
      type: "string",
      description: null,
      validationPattern: null,
      validationMessage: null,
      canonicalFormat: null,
      system: false,
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    await db.insert(schema.fieldMappings).values({
      id: generateId(),
      organizationId: orgId,
      connectorEntityId: entityId,
      columnDefinitionId: colDefId,
      sourceField: "name",
      isPrimaryKey: false,
      normalizedKey: "name",
      required: false,
      defaultValue: null,
      format: null,
      enumValues: null,
      refNormalizedKey: null,
      refEntityKey: null,
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    await wideTableReconcilerService.reconcileEntity(entityId);

    const wideCount = async (): Promise<number> => {
      const r = (await db.execute(
        sql.raw(`SELECT count(*)::int AS n FROM "er__${entityId}"`)
      )) as unknown as Array<{ n: number }>;
      return r[0].n;
    };

    // First sync → 2 records, 2 wide rows.
    stubFetchOnce([{ name: "x" }, { name: "y" }]);
    const first = await restApiAdapter.syncInstance!(
      (await loadInstance()) as never,
      userId
    );
    expect(first.recordCounts.created).toBe(2);
    expect(await wideCount()).toBe(2);

    // Delete one wide row behind the sync's back.
    const rows = (await db.execute(
      sql.raw(
        `SELECT "entity_record_id" AS id FROM "er__${entityId}" ORDER BY "entity_record_id" LIMIT 1`
      )
    )) as unknown as Array<{ id: string }>;
    const victim = rows[0].id;
    await db.execute(
      sql.raw(
        `DELETE FROM "er__${entityId}" WHERE "entity_record_id" = '${victim}'`
      )
    );
    expect(await wideCount()).toBe(1);

    // Resync with IDENTICAL data → both records unchanged, so the blind
    // re-upsert would no longer run. The anti-join must find the gap.
    stubFetchOnce([{ name: "x" }, { name: "y" }]);
    const second = await restApiAdapter.syncInstance!(
      (await loadInstance()) as never,
      userId
    );
    expect(second.recordCounts.unchanged).toBe(2);
    expect(second.recordCounts.created).toBe(0);

    expect(await wideCount()).toBe(2);
    const restored = (await db.execute(
      sql.raw(
        `SELECT "entity_record_id" AS id FROM "er__${entityId}" WHERE "entity_record_id" = '${victim}'`
      )
    )) as unknown as Array<{ id: string }>;
    expect(restored).toHaveLength(1);
  });

  /** A keyed endpoint whose `name` and `color` fields have table columns. */
  async function keyedEndpointWithColumns(): Promise<string> {
    const created = await request(app)
      .post(`/api/connector-instances/${instanceId}/api-endpoints`)
      .send({
        key: "colored_widgets",
        label: "Colored Widgets",
        config: {
          path: "/colored-widgets",
          method: "GET",
          recordsPath: "",
          idField: "name",
          pagination: { strategy: "none" },
        },
      })
      .expect(201);
    const entityId: string = created.body.payload.entity.id;
    for (const field of ["name", "color"]) {
      const colDefId = generateId();
      await db.insert(schema.columnDefinitions).values({
        id: colDefId,
        organizationId: orgId,
        key: `colored_widget_${field}`,
        label: field,
        type: "string",
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        system: false,
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
      await db.insert(schema.fieldMappings).values({
        id: generateId(),
        organizationId: orgId,
        connectorEntityId: entityId,
        columnDefinitionId: colDefId,
        sourceField: field,
        isPrimaryKey: false,
        normalizedKey: field,
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        refNormalizedKey: null,
        refEntityKey: null,
        created: Date.now(),
        createdBy: userId,
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
    }
    await wideTableReconcilerService.reconcileEntity(entityId);
    return entityId;
  }

  async function wideRows(
    entityId: string
  ): Promise<Array<{ id: string; color: string | null }>> {
    const [{ col }] = (await db.execute(
      sql`SELECT "column_name" AS col FROM information_schema.columns
          WHERE table_name = ${`er__${entityId}`} AND column_name LIKE 'c\_%color%'`
    )) as unknown as Array<{ col: string }>;
    return (await db.execute(
      sql.raw(
        `SELECT "entity_record_id" AS id, "${col}" AS color FROM "er__${entityId}" ORDER BY "source_id"`
      )
    )) as unknown as Array<{ id: string; color: string | null }>;
  }

  // #1470: another writer can add a record under a source id between the
  // sync reading the entity and writing to it. The sync then updates that
  // record, and its table row carries the sync's values.
  it("a source id another writer added meanwhile ends with its table row carrying the sync's values", async () => {
    const entityId = await keyedEndpointWithColumns();
    const repo = DbService.repository.entityRecords;
    const original = repo.findBySourceIdsForSync.bind(repo);
    const otherId = generateId();
    let added = false;
    const spy = jest
      .spyOn(repo, "findBySourceIdsForSync")
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        const found = await original(...args);
        if (!added) {
          added = true;
          await db.insert(schema.entityRecords).values({
            id: otherId,
            organizationId: orgId,
            connectorEntityId: entityId,
            data: { name: "x", color: "grey" },
            sourceId: "x",
            checksum: "other",
            syncedAt: Date.now(),
            origin: "manual",
            validationErrors: null,
            isValid: true,
            created: Date.now(),
            createdBy: userId,
            updated: null,
            updatedBy: null,
            deleted: null,
            deletedBy: null,
          } as never);
        }
        return found;
      });
    try {
      stubFetchOnce([{ name: "x", color: "red" }]);
      await restApiAdapter.syncInstance!(
        (await loadInstance()) as never,
        userId
      );
    } finally {
      spy.mockRestore();
    }

    expect(added).toBe(true);
    expect(await wideRows(entityId)).toEqual([{ id: otherId, color: "red" }]);
  });

  // #1470: a delete by a task on the previous release can leave a deleted
  // record's table row behind. Within a day of the release, the next sync of
  // the entity removes it.
  it("a REST sync removes a table row an earlier delete left behind", async () => {
    const entityId = await keyedEndpointWithColumns();
    stubFetchOnce([
      { name: "x", color: "red" },
      { name: "y", color: "blue" },
    ]);
    await restApiAdapter.syncInstance!((await loadInstance()) as never, userId);
    const [left] = await db
      .select({ id: schema.entityRecords.id })
      .from(schema.entityRecords)
      .where(
        and(
          eq(schema.entityRecords.connectorEntityId, entityId),
          eq(schema.entityRecords.sourceId, "x")
        )
      );
    // Deleted without its row, as the previous release did.
    await db
      .update(schema.entityRecords)
      .set({ deleted: Date.now(), deletedBy: userId })
      .where(eq(schema.entityRecords.id, left!.id));
    expect((await wideRows(entityId)).map((r) => r.id)).toContain(left!.id);

    stubFetchOnce([{ name: "y", color: "blue" }]);
    // Within a day of the release.
    await asIfReleasedAt(db, Date.now() - 60 * 60 * 1000, async () => {
      await restApiAdapter.syncInstance!(
        (await loadInstance()) as never,
        userId
      );
    });

    const rows = await wideRows(entityId);
    expect(rows.map((r) => r.id)).not.toContain(left!.id);
    expect(rows.map((r) => r.color)).toEqual(["blue"]);
  });
});
