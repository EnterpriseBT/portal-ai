/**
 * The wide-table search-index sweep (#649).
 *
 * The reconciler builds a text column's trigram index when it adds the column,
 * in its transaction, while the table is empty. Everything else is this
 * sweep's: columns that predate #649 on populated tables, an index a failed
 * concurrent build left INVALID, and indexes on columns the reconciler has
 * since retired. It converges each table on "one valid `_trgm` index per live
 * text column", building CONCURRENTLY so a sync writing the table is never
 * blocked.
 *
 * `CREATE INDEX CONCURRENTLY` can't run in a transaction, so nothing here
 * wraps the processor in one.
 */

import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";

import { wideTableSearchIndexSweepProcessor } from "../../../queues/processors/wide-table-search-index-sweep.processor.js";
import {
  WideTableReconcilerService,
  trgmIndexName,
} from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { withEntityLock } from "../../../db/advisory-lock.util.js";
import { WideTableRepository } from "../../../db/repositories/wide-table.repository.js";
import { environment } from "../../../environment.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import * as schema from "../../../db/schema/index.js";
import {
  generateId,
  teardownOrg,
  createUser,
  createOrganization,
} from "../utils/application.util.js";
import { asIfReleasedAt } from "../utils/release-mark.util.js";
import { requestContext } from "../../../utils/request-context.util.js";

describe("wide-table search-index sweep (#649)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  let reconciler: WideTableReconcilerService;
  let orgId: string;
  let instanceId: string;
  const entities: string[] = [];

  const dbT = () => db as ReturnType<typeof drizzle>;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 2 });
    db = drizzle(connection, { schema });
    reconciler = new WideTableReconcilerService();
    entities.length = 0;
    await teardownOrg(dbT());

    const now = Date.now();
    const user = createUser(`auth0|${generateId()}`);
    await dbT()
      .insert(schema.users)
      .values(user as never);
    const org = createOrganization(user.id);
    await dbT()
      .insert(schema.organizations)
      .values(org as never);
    orgId = org.id;

    const connDefId = generateId();
    await dbT()
      .insert(schema.connectorDefinitions)
      .values({
        id: connDefId,
        slug: `sweep-${generateId().slice(0, 8)}`,
        display: "Sweep",
        category: "crm",
        authType: "none",
        configSchema: {},
        capabilityFlags: { sync: true },
        isActive: true,
        version: "1.0.0",
        created: now,
        createdBy: "test",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
    instanceId = generateId();
    await dbT()
      .insert(schema.connectorInstances)
      .values({
        id: instanceId,
        connectorDefinitionId: connDefId,
        organizationId: orgId,
        name: "Sweep",
        status: "active",
        config: {},
        credentials: null,
        lastSyncAt: null,
        lastErrorMessage: null,
        enabledCapabilityFlags: null,
        created: now,
        createdBy: "test",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
  });

  afterEach(async () => {
    for (const id of entities) {
      await reconciler.dropTable(id, db).catch(() => undefined);
    }
    wideTableStatementCache.clear();
    await connection.end();
  });

  /** An entity with one text column, `city`, holding `rows` rows. The
   *  reconciler builds its trigram index at add, as in production. */
  async function textEntity(rows = 5): Promise<string> {
    const now = Date.now();
    const entityId = generateId();
    entities.push(entityId);
    await dbT()
      .insert(schema.connectorEntities)
      .values({
        id: entityId,
        organizationId: orgId,
        connectorInstanceId: instanceId,
        key: `sweep_${generateId().slice(0, 6)}`,
        label: "Sweep",
        created: now,
        createdBy: "test",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
    const cdId = generateId();
    await dbT()
      .insert(schema.columnDefinitions)
      .values({
        id: cdId,
        organizationId: orgId,
        key: `city_${generateId().slice(0, 6)}`,
        label: "City",
        type: "string",
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        system: false,
        created: now,
        createdBy: "test",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
    await dbT()
      .insert(schema.fieldMappings)
      .values({
        id: generateId(),
        organizationId: orgId,
        connectorEntityId: entityId,
        columnDefinitionId: cdId,
        sourceField: "City",
        isPrimaryKey: false,
        normalizedKey: "city",
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        refNormalizedKey: null,
        refEntityKey: null,
        created: now,
        createdBy: "test",
        updated: null,
        updatedBy: null,
        deleted: null,
        deletedBy: null,
      } as never);
    await reconciler.reconcileEntity(entityId, db);

    for (let i = 0; i < rows; i++) {
      const id = generateId();
      await dbT()
        .insert(schema.entityRecords)
        .values({
          id,
          organizationId: orgId,
          connectorEntityId: entityId,
          data: {},
          sourceId: `src-${i}`,
          checksum: "c",
          syncedAt: now,
          origin: "sync",
          validationErrors: null,
          isValid: true,
          created: now,
          createdBy: "test",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      // Duplicate values, so a UNIQUE build over the column fails.
      await dbT().execute(
        sql`INSERT INTO ${sql.identifier(`er__${entityId}`)}
            ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id", "c_city")
            VALUES (${id}, ${orgId}, ${now}, true, ${`src-${i}`}, 'Boston')`
      );
    }
    return entityId;
  }

  const indexName = (entityId: string) => trgmIndexName(entityId, "c_city");

  async function indexState(
    entityId: string
  ): Promise<"valid" | "invalid" | "missing"> {
    const rows = (await dbT().execute(
      sql`SELECT x.indisvalid AS valid
          FROM pg_class c JOIN pg_index x ON x.indexrelid = c.oid
          WHERE c.relname = ${indexName(entityId)}`
    )) as unknown as Array<{ valid: boolean }>;
    if (rows.length === 0) return "missing";
    return rows[0]!.valid ? "valid" : "invalid";
  }

  async function dropIndex(entityId: string) {
    await dbT().execute(
      sql.raw(`DROP INDEX IF EXISTS "${indexName(entityId)}"`)
    );
  }

  it("builds a missing index on a populated table", async () => {
    const id = await textEntity();
    await dropIndex(id);

    const summary = await wideTableSearchIndexSweepProcessor({
      entityIds: [id],
    });

    expect(await indexState(id)).toBe("valid");
    expect(summary).toMatchObject({ built: 1, rebuilt: 0, dropped: 0 });
  });

  it("rebuilds an index a failed concurrent build left INVALID", async () => {
    const id = await textEntity();
    await dropIndex(id);
    // A concurrent UNIQUE build over duplicate values fails partway and leaves
    // an INVALID index under the name — what a crashed build looks like.
    await expect(
      dbT().execute(
        sql.raw(
          `CREATE UNIQUE INDEX CONCURRENTLY "${indexName(id)}" ON "er__${id}" (c_city)`
        )
      )
    ).rejects.toThrow();
    expect(await indexState(id)).toBe("invalid");

    const summary = await wideTableSearchIndexSweepProcessor({
      entityIds: [id],
    });

    expect(await indexState(id)).toBe("valid");
    expect(summary).toMatchObject({ built: 0, rebuilt: 1 });
  });

  it("drops the index on a retired column", async () => {
    const id = await textEntity();
    expect(await indexState(id)).toBe("valid");
    await dbT().execute(
      sql`UPDATE wide_table_columns SET retired_at = ${Date.now()} WHERE connector_entity_id = ${id}`
    );

    const summary = await wideTableSearchIndexSweepProcessor({
      entityIds: [id],
    });

    expect(await indexState(id)).toBe("missing");
    expect(summary).toMatchObject({ dropped: 1, built: 0 });
  });

  it("skips a table that no longer exists", async () => {
    const id = await textEntity();
    await dbT().execute(sql.raw(`DROP TABLE "er__${id}"`));

    const summary = await wideTableSearchIndexSweepProcessor({
      entityIds: [id],
    });

    expect(summary).toMatchObject({ built: 0, skipped: 1, failed: 0 });
  });

  it("leaves a soft-deleted entity alone", async () => {
    const id = await textEntity();
    await dropIndex(id);
    await dbT().execute(
      sql`UPDATE connector_entities SET deleted = ${Date.now()}, deleted_by = 'test' WHERE id = ${id}`
    );

    const summary = await wideTableSearchIndexSweepProcessor({
      entityIds: [id],
    });

    expect(await indexState(id)).toBe("missing");
    expect(summary.built).toBe(0);
  });

  it("skips an entity whose lock a reconcile or write holds, and releases its own", async () => {
    const id = await textEntity();
    await dropIndex(id);

    // A reconcile (or a commit's write) holds the entity lock. A build here
    // would make the reconcile's ALTER queue behind it, and every read of the
    // table behind that, so the sweep leaves the entity for the next run.
    let release!: () => void;
    const held = new Promise<void>((r) => (release = r));
    let locked!: () => void;
    const acquired = new Promise<void>((r) => (locked = r));
    const holder = withEntityLock(db, id, async () => {
      locked();
      await held;
    });
    await acquired;
    const busy = await wideTableSearchIndexSweepProcessor({ entityIds: [id] });
    release();
    await holder;

    expect(busy).toMatchObject({ built: 0, busy: 1, failed: 0 });
    expect(await indexState(id)).toBe("missing");

    const next = await wideTableSearchIndexSweepProcessor({ entityIds: [id] });
    expect(next).toMatchObject({ built: 1, busy: 0 });
    // The sweep released its session lock: the entity locks straight away.
    await withEntityLock(db, id, async (tx) => {
      const rows = (await (tx as ReturnType<typeof drizzle>).execute(
        sql`SELECT 1 AS ok`
      )) as unknown as Array<{ ok: number }>;
      expect(rows[0]!.ok).toBe(1);
    });
  });

  it("stops at maxBuilds and reports the rest as deferred", async () => {
    const a = await textEntity(2);
    const b = await textEntity(2);
    await dropIndex(a);
    await dropIndex(b);

    const first = await wideTableSearchIndexSweepProcessor({
      entityIds: [a, b],
      maxBuilds: 1,
    });
    expect(first).toMatchObject({ built: 1, deferred: 1 });

    const second = await wideTableSearchIndexSweepProcessor({
      entityIds: [a, b],
      maxBuilds: 1,
    });
    expect(second).toMatchObject({ built: 1, deferred: 0 });
    expect(await indexState(a)).toBe("valid");
    expect(await indexState(b)).toBe("valid");
  });

  it("does nothing when every table has converged", async () => {
    const id = await textEntity();

    const summary = await wideTableSearchIndexSweepProcessor({
      entityIds: [id],
    });

    expect(summary).toMatchObject({
      built: 0,
      rebuilt: 0,
      dropped: 0,
      skipped: 0,
      busy: 0,
      deferred: 0,
      failed: 0,
    });
    expect(summary.tablesScanned).toBe(1);
  });

  describe("rows a previous release left (#1470)", () => {
    const HOUR = 60 * 60 * 1000;
    const DAY = 24 * HOUR;

    afterEach(() => {
      jest.restoreAllMocks();
    });

    /** The id of one of the entity's records that has a row. */
    async function recordWithRow(entityId: string): Promise<string> {
      const [row] = (await dbT().execute(
        sql.raw(`SELECT entity_record_id AS id FROM "er__${entityId}" LIMIT 1`)
      )) as unknown as Array<{ id: string }>;
      return row!.id;
    }

    async function deleteRecord(recordId: string, at: number): Promise<void> {
      await dbT().execute(
        sql`UPDATE entity_records SET deleted = ${at} WHERE id = ${recordId}`
      );
    }

    async function hasRow(entityId: string, recordId: string) {
      const rows = (await dbT().execute(
        sql`SELECT 1 FROM ${sql.identifier(`er__${entityId}`)}
            WHERE entity_record_id = ${recordId}`
      )) as unknown as unknown[];
      return rows.length > 0;
    }

    /** An entity with no text column, holding one record and its row. */
    async function plainEntity(): Promise<{ id: string; record: string }> {
      const now = Date.now();
      const id = generateId();
      entities.push(id);
      await dbT()
        .insert(schema.connectorEntities)
        .values({
          id,
          organizationId: orgId,
          connectorInstanceId: instanceId,
          key: `plain_${generateId().slice(0, 6)}`,
          label: "Plain",
          created: now,
          createdBy: "test",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      await reconciler.reconcileEntity(id, db);
      const record = generateId();
      await dbT()
        .insert(schema.entityRecords)
        .values({
          id: record,
          organizationId: orgId,
          connectorEntityId: id,
          data: {},
          sourceId: "src-plain",
          checksum: "c",
          syncedAt: now,
          origin: "sync",
          validationErrors: null,
          isValid: true,
          created: now,
          createdBy: "test",
          updated: null,
          updatedBy: null,
          deleted: null,
          deletedBy: null,
        } as never);
      await dbT().execute(
        sql`INSERT INTO ${sql.identifier(`er__${id}`)}
            ("entity_record_id", "organization_id", "synced_at", "is_valid", "source_id")
            VALUES (${record}, ${orgId}, ${now}, true, 'src-plain')`
      );
      return { id, record };
    }

    it("within the retention period after the release, removes the row of a record deleted since the release", async () => {
      const id = await textEntity(2);
      const left = await recordWithRow(id);
      const appliedAt = Date.now() - 2 * DAY;
      let summary!: Awaited<
        ReturnType<typeof wideTableSearchIndexSweepProcessor>
      >;
      await asIfReleasedAt(dbT(), appliedAt, async () => {
        await deleteRecord(left, appliedAt + HOUR);

        summary = await wideTableSearchIndexSweepProcessor({
          entityIds: [id],
        });
      });

      expect(await hasRow(id, left)).toBe(false);
      expect(summary).toMatchObject({ cleared: 1, failed: 0 });
    });

    it("removes such a row from an entity with no text column too", async () => {
      const { id, record } = await plainEntity();
      const appliedAt = Date.now() - HOUR;
      await asIfReleasedAt(dbT(), appliedAt, async () => {
        await deleteRecord(record, Date.now());

        await wideTableSearchIndexSweepProcessor({ entityIds: [id] });
      });

      expect(await hasRow(id, record)).toBe(false);
    });

    it("past the retention period and a day after the release, leaves the row and clears no entity", async () => {
      const id = await textEntity(2);
      const left = await recordWithRow(id);
      const clearUp = jest.spyOn(
        WideTableRepository.prototype,
        "clearRowsOfDeletedRecords"
      );
      const saved = environment.ENTITY_RECORD_RETENTION_DAYS;
      environment.ENTITY_RECORD_RETENTION_DAYS = 2;
      let summary!: Awaited<
        ReturnType<typeof wideTableSearchIndexSweepProcessor>
      >;
      try {
        const appliedAt = Date.now() - 3 * DAY - HOUR;
        await asIfReleasedAt(dbT(), appliedAt, async () => {
          await deleteRecord(left, appliedAt + HOUR);

          summary = await wideTableSearchIndexSweepProcessor({
            entityIds: [id],
          });
        });
      } finally {
        environment.ENTITY_RECORD_RETENTION_DAYS = saved;
      }

      expect(clearUp).not.toHaveBeenCalled();
      expect(await hasRow(id, left)).toBe(true);
      expect(summary).toMatchObject({ cleared: 0, failed: 0 });
    });

    it("a clear-up that fails is counted and logged, and the sweep still builds the entity's index", async () => {
      const id = await textEntity();
      await dropIndex(id);
      jest
        .spyOn(WideTableRepository.prototype, "clearRowsOfDeletedRecords")
        .mockRejectedValue(new Error("clear-up failed"));

      let summary!: Awaited<
        ReturnType<typeof wideTableSearchIndexSweepProcessor>
      >;
      await asIfReleasedAt(dbT(), Date.now() - HOUR, async () => {
        summary = await wideTableSearchIndexSweepProcessor({
          entityIds: [id],
        });
      });

      expect(summary).toMatchObject({ built: 1, cleared: 0, failed: 1 });
      expect(await indexState(id)).toBe("valid");
    });

    it("a clear-up that fails on a missing column is counted as failed and logged, not skipped, and the sweep still builds the entity's index", async () => {
      const id = await textEntity();
      await dropIndex(id);
      jest
        .spyOn(WideTableRepository.prototype, "clearRowsOfDeletedRecords")
        .mockRejectedValue(
          Object.assign(new Error("column does not exist"), { code: "42703" })
        );
      const warn = jest.fn();
      const log = { child: () => ({ warn, info: jest.fn() }) };

      let summary!: Awaited<
        ReturnType<typeof wideTableSearchIndexSweepProcessor>
      >;
      await asIfReleasedAt(dbT(), Date.now() - HOUR, async () => {
        summary = await requestContext.run({ log } as never, () =>
          wideTableSearchIndexSweepProcessor({ entityIds: [id] })
        );
      });

      expect(summary).toMatchObject({
        built: 1,
        cleared: 0,
        skipped: 0,
        failed: 1,
      });
      expect(warn).toHaveBeenCalledWith(
        expect.objectContaining({
          event: "wide-table.clear-up-failed",
          connectorEntityId: id,
          code: "42703",
        }),
        expect.any(String)
      );
      expect(await indexState(id)).toBe("valid");
    });

    it("leaves an entity whose lock is held for the next run, which removes the row", async () => {
      const id = await textEntity(2);
      const left = await recordWithRow(id);
      let release!: () => void;
      const held = new Promise<void>((r) => (release = r));
      let locked!: () => void;
      const acquired = new Promise<void>((r) => (locked = r));
      let first!: Awaited<
        ReturnType<typeof wideTableSearchIndexSweepProcessor>
      >;
      await asIfReleasedAt(dbT(), Date.now() - HOUR, async () => {
        await deleteRecord(left, Date.now());
        const holder = withEntityLock(db, id, async () => {
          locked();
          await held;
        });
        await acquired;
        try {
          first = await wideTableSearchIndexSweepProcessor({
            entityIds: [id],
          });
          expect(await hasRow(id, left)).toBe(true);
        } finally {
          release();
          await holder;
        }

        const next = await wideTableSearchIndexSweepProcessor({
          entityIds: [id],
        });
        expect(next).toMatchObject({ cleared: 1, failed: 0 });
      });

      expect(first).toMatchObject({ cleared: 0, failed: 0 });
      expect(await hasRow(id, left)).toBe(false);
    });

    async function dropTable(entityId: string): Promise<void> {
      await dbT().execute(
        sql`DROP TABLE IF EXISTS ${sql.identifier(`er__${entityId}`)}`
      );
    }

    it("run with no entity list, as in production, removes a live entity's row and visits neither a deleted entity nor one with no table", async () => {
      const live = await plainEntity();
      const deleted = await plainEntity();
      const tableless = await plainEntity();
      await dbT().execute(
        sql`UPDATE connector_entities SET deleted = ${Date.now()}
            WHERE id = ${deleted.id}`
      );
      await dropTable(tableless.id);
      const clearUp = jest.spyOn(
        WideTableRepository.prototype,
        "clearRowsOfDeletedRecords"
      );

      await asIfReleasedAt(dbT(), Date.now() - HOUR, async () => {
        for (const e of [live, deleted, tableless]) {
          await deleteRecord(e.record, Date.now());
        }

        await wideTableSearchIndexSweepProcessor();
      });

      const visited = clearUp.mock.calls.map(([entityId]) => entityId);
      expect(visited).toContain(live.id);
      expect(visited).not.toContain(deleted.id);
      expect(visited).not.toContain(tableless.id);
      expect(await hasRow(live.id, live.record)).toBe(false);
      expect(await hasRow(deleted.id, deleted.record)).toBe(true);
    });

    it("counts an entity whose table is dropped after the sweep lists it as skipped, not cleared or failed", async () => {
      const { id } = await plainEntity();
      const original = WideTableRepository.prototype.clearRowsOfDeletedRecords;
      jest
        .spyOn(WideTableRepository.prototype, "clearRowsOfDeletedRecords")
        .mockImplementation(async function (
          this: WideTableRepository,
          ...args: Parameters<typeof original>
        ) {
          await dropTable(id);
          return original.apply(this, args);
        });

      let summary!: Awaited<
        ReturnType<typeof wideTableSearchIndexSweepProcessor>
      >;
      await asIfReleasedAt(dbT(), Date.now() - HOUR, async () => {
        summary = await wideTableSearchIndexSweepProcessor({
          entityIds: [id],
        });
      });

      expect(summary).toMatchObject({ skipped: 1, cleared: 0, failed: 0 });
    });

    it("counts an entity whose table is dropped while its clear-up runs as skipped, not failed", async () => {
      const { id } = await plainEntity();
      const original = WideTableRepository.prototype.deleteByConnectorEntity;
      jest
        .spyOn(WideTableRepository.prototype, "deleteByConnectorEntity")
        .mockImplementation(async function (
          this: WideTableRepository,
          ...args: Parameters<typeof original>
        ) {
          await dropTable(id);
          return original.apply(this, args);
        });

      let summary!: Awaited<
        ReturnType<typeof wideTableSearchIndexSweepProcessor>
      >;
      await asIfReleasedAt(dbT(), Date.now() - HOUR, async () => {
        summary = await wideTableSearchIndexSweepProcessor({
          entityIds: [id],
        });
      });

      expect(summary).toMatchObject({ skipped: 1, cleared: 0, failed: 0 });
    });
  });
});
