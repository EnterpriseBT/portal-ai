/**
 * The wide-table migration of #1470: every existing wide table loses its
 * deleted rows and its `deleted` column, keeps a key index over every row,
 * holds its entity's organization only, and holds finite shapes only.
 */
import { createHash } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, sql } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { BulkTransformService } from "../../../services/bulk-transform.service.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

const DRIZZLE_DIR = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../../drizzle"
);
const MIGRATION_FILE = readdirSync(DRIZZLE_DIR).find((f) =>
  /^\d{4}_wide-table-live-rows-only\.sql$/.test(f)
);
const STATEMENTS = MIGRATION_FILE
  ? readFileSync(join(DRIZZLE_DIR, MIGRATION_FILE), "utf8")
      .split("--> statement-breakpoint")
      .map((s) => s.trim())
      .filter(Boolean)
  : [];

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  columnDefinitions,
  fieldMappings,
  entityRecords,
} = schema;

const now = Date.now();
const audit = {
  created: now,
  createdBy: "SYSTEM_TEST",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

describe("wide-table-live-rows-only migration (#1470)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let notices: string[] = [];

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, {
      max: 1,
      onnotice: (n) => notices.push(String(n.message)),
    });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    notices = [];
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  async function runMigration() {
    expect(MIGRATION_FILE).toBeDefined();
    await connection.begin(async (tx) => {
      for (const stmt of STATEMENTS) await tx.unsafe(stmt);
    });
  }

  /** An entity with `loan` (string), `noi` and `payment` (number) columns,
   *  and a `shape` (geometry) column when asked. */
  async function seedEntity(
    organizationId: string,
    opts: { shape?: boolean } = {}
  ) {
    const defId = generateId();
    await db.insert(connectorDefinitions).values({
      id: defId,
      slug: `slug-${defId}`,
      display: "Test Connector",
      category: "crm",
      authType: "oauth2",
      configSchema: null,
      capabilityFlags: { sync: true, read: true, write: true },
      isActive: true,
      version: "1.0.0",
      ...audit,
    } as never);
    const instId = generateId();
    await db.insert(connectorInstances).values({
      id: instId,
      connectorDefinitionId: defId,
      organizationId,
      name: "Test Instance",
      status: "active",
      config: null,
      credentials: null,
      lastSyncAt: null,
      lastErrorMessage: null,
      enabledCapabilityFlags: { read: true, write: true },
      ...audit,
    } as never);
    const entityId = generateId();
    await db.insert(connectorEntities).values({
      id: entityId,
      organizationId,
      connectorInstanceId: instId,
      key: `loans_${generateId().replace(/-/g, "").slice(0, 8)}`,
      label: "Loans",
      ...audit,
    } as never);
    for (const [key, type] of [
      ["loan", "string"],
      ["noi", "number"],
      ["payment", "number"],
      ...(opts.shape ? ([["shape", "geometry"]] as const) : []),
    ] as const) {
      const colId = generateId();
      await db.insert(columnDefinitions).values({
        id: colId,
        organizationId,
        key: `${key}_${generateId().replace(/-/g, "").slice(0, 8)}`,
        label: key,
        type,
        description: null,
        validationPattern: null,
        validationMessage: null,
        canonicalFormat: null,
        ...audit,
      } as never);
      await db.insert(fieldMappings).values({
        id: generateId(),
        organizationId,
        connectorEntityId: entityId,
        columnDefinitionId: colId,
        sourceField: key,
        isPrimaryKey: false,
        normalizedKey: key,
        required: false,
        defaultValue: null,
        format: null,
        enumValues: null,
        ...audit,
      } as never);
    }
    wideTableStatementCache.clear();
    await wideTableReconcilerService.reconcileEntity(
      entityId,
      db as unknown as DbClient
    );
    const stmt = await wideTableStatementCache.get(
      entityId,
      db as unknown as DbClient
    );
    const col = (k: string) =>
      stmt.columns.find((c) => c.normalizedKey === k)!.columnName;
    return {
      entityId,
      table: `er__${entityId}`,
      loan: col("loan"),
      noi: col("noi"),
      payment: col("payment"),
      shape: opts.shape ? col("shape") : undefined,
    };
  }

  /**
   * A table in its shape before #1470: the `deleted` column, a key index over
   * live rows only and no organization check. `k-1` is live, `k-2`'s record
   * is deleted with its row left unmarked, `k-3`'s row is marked deleted and
   * `k-3` has a live record beside it.
   */
  async function seedOldTable(organizationId: string, userId: string) {
    const e = await seedEntity(organizationId);
    const index = `${e.table}__source_id_unique`;
    const check = `${e.table}__org_check`;
    const upsert = (keys: string[]) =>
      BulkTransformService.upsertSuccesses({
        targetConnectorEntityId: e.entityId,
        organizationId,
        jobId: generateId(),
        successes: keys.map((k) => ({
          sourceKey: k,
          value: { [e.noi]: 1 },
        })),
        userId,
        sourcePortalId: null,
      });
    await upsert(["k-1", "k-2", "k-3"]);
    await db.execute(
      sql.raw(`ALTER TABLE "${e.table}" DROP CONSTRAINT "${check}"`)
    );
    await db.execute(sql.raw(`DROP INDEX "${index}"`));
    await db.execute(
      sql.raw(`ALTER TABLE "${e.table}" ADD COLUMN "deleted" bigint`)
    );
    await db.execute(
      sql.raw(
        `CREATE UNIQUE INDEX "${index}" ON "${e.table}" ("source_id") WHERE "deleted" IS NULL`
      )
    );
    const idOf = async (key: string) =>
      (
        await db
          .select({ id: entityRecords.id })
          .from(entityRecords)
          .where(
            and(
              eq(entityRecords.connectorEntityId, e.entityId),
              eq(entityRecords.sourceId, key)
            )
          )
      )[0]!.id;
    const deletedAt = Date.now();
    await db
      .update(entityRecords)
      .set({ deleted: deletedAt, deletedBy: userId } as never)
      .where(eq(entityRecords.id, await idOf("k-2")));
    const k3 = await idOf("k-3");
    await db
      .update(entityRecords)
      .set({ deleted: deletedAt, deletedBy: userId } as never)
      .where(eq(entityRecords.id, k3));
    await db.execute(
      sql.raw(
        `UPDATE "${e.table}" SET "deleted" = ${deletedAt} WHERE "entity_record_id" = '${k3}'`
      )
    );
    // A live record under k-3, written beside the marked row.
    await upsert(["k-3"]);
    const live = await db
      .select({ id: entityRecords.id, sourceId: entityRecords.sourceId })
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, e.entityId),
          sql`${entityRecords.deleted} IS NULL`
        )
      );
    return { ...e, index, check, live, upsert };
  }

  async function seedOrg(tag: string) {
    return seedUserAndOrg(db, `auth0|wide-table-live-rows-only-${tag}`);
  }

  async function columns(table: string) {
    const rows = (await db.execute(
      sql`SELECT column_name FROM information_schema.columns
          WHERE table_schema = current_schema() AND table_name = ${table}`
    )) as unknown as Array<{ column_name: string }>;
    return rows.map((r) => r.column_name).sort();
  }

  async function indexDef(index: string) {
    const rows = (await db.execute(
      sql`SELECT indexdef FROM pg_indexes WHERE indexname = ${index}`
    )) as unknown as Array<{ indexdef: string }>;
    return rows[0]?.indexdef;
  }

  async function checkDef(table: string, name: string) {
    const rows = (await db.execute(
      sql`SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
          WHERE conrelid = to_regclass(${`"${table}"`}) AND conname = ${name}`
    )) as unknown as Array<{ def: string }>;
    return rows[0]?.def;
  }

  async function rowsOf(table: string) {
    const rows = (await db.execute(
      sql.raw(
        `SELECT "entity_record_id", "source_id" FROM "${table}" ORDER BY "source_id"`
      )
    )) as unknown as Array<{ entity_record_id: string; source_id: string }>;
    return rows;
  }

  it("removes deleted records' rows and the deleted column, and holds the table to its organization", async () => {
    const { userId, organizationId } = await seedOrg("a");
    const t = await seedOldTable(organizationId, userId);

    await runMigration();

    expect(await columns(t.table)).not.toContain("deleted");
    expect(await rowsOf(t.table)).toEqual(
      t.live
        .map((r) => ({ entity_record_id: r.id, source_id: r.sourceId }))
        .sort((a, b) => a.source_id.localeCompare(b.source_id))
    );
    expect((await rowsOf(t.table)).map((r) => r.source_id)).toEqual([
      "k-1",
      "k-3",
    ]);
    expect(await indexDef(t.index)).toMatch(/UNIQUE INDEX .*\(source_id\)$/);
    expect(await checkDef(t.table, t.check)).toContain(organizationId);
  });

  it("lets the table take a new record under a deleted record's key", async () => {
    const { userId, organizationId } = await seedOrg("b");
    const t = await seedOldTable(organizationId, userId);

    await runMigration();
    await t.upsert(["k-2"]);

    expect((await rowsOf(t.table)).map((r) => r.source_id)).toEqual([
      "k-1",
      "k-2",
      "k-3",
    ]);
  });

  it("leaves entity_records with an index of each entity's deleted records", async () => {
    const [index] = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'entity_records'
        AND indexname = 'entity_records_entity_deleted_idx'
    `)) as unknown as Array<{ indexdef: string }>;

    expect(index?.indexdef).toMatch(/USING btree/);
    expect(index?.indexdef).toMatch(
      /\(\s*connector_entity_id\s*,\s*deleted\s*\)/
    );
    expect(index?.indexdef).toMatch(/WHERE\s+\(?deleted IS NOT NULL\)?/);
  });

  it("changes nothing on a second run", async () => {
    const { userId, organizationId } = await seedOrg("c");
    const t = await seedOldTable(organizationId, userId);
    await runMigration();
    const before = {
      columns: await columns(t.table),
      rows: await rowsOf(t.table),
      index: await indexDef(t.index),
      check: await checkDef(t.table, t.check),
    };

    await runMigration();

    expect({
      columns: await columns(t.table),
      rows: await rowsOf(t.table),
      index: await indexDef(t.index),
      check: await checkDef(t.table, t.check),
    }).toEqual(before);
  });

  it("leaves a table ensureTable already brought to shape as it is, adding a missing check", async () => {
    const { organizationId } = await seedOrg("d");
    const e = await seedEntity(organizationId);
    const check = `${e.table}__org_check`;
    await db.execute(
      sql.raw(`ALTER TABLE "${e.table}" DROP CONSTRAINT "${check}"`)
    );
    const index = await indexDef(`${e.table}__source_id_unique`);

    await runMigration();

    expect(await indexDef(`${e.table}__source_id_unique`)).toBe(index);
    expect(await checkDef(e.table, check)).toContain(organizationId);
  });

  it("rolls back every table when one holds two live rows for a key", async () => {
    const { userId, organizationId } = await seedOrg("e");
    const good = await seedOldTable(organizationId, userId);
    const bad = await seedOldTable(organizationId, userId);
    await db.execute(sql.raw(`DROP INDEX "${bad.index}"`));
    await db.execute(
      sql.raw(
        `UPDATE "${bad.table}" SET "source_id" = 'k-1' WHERE "source_id" = 'k-3' AND "deleted" IS NULL`
      )
    );

    await expect(runMigration()).rejects.toThrow(
      /duplicate key|could not create unique index/
    );

    expect(await columns(good.table)).toContain("deleted");
    expect(await columns(bad.table)).toContain("deleted");
    expect(await checkDef(good.table, good.check)).toBeUndefined();
  });

  it("fails, changing nothing, when a table holds another organization's row", async () => {
    const { userId, organizationId } = await seedOrg("f");
    const t = await seedOldTable(organizationId, userId);
    await db.execute(
      sql.raw(
        `UPDATE "${t.table}" SET "organization_id" = 'another-org' WHERE "source_id" = 'k-1'`
      )
    );

    await expect(runMigration()).rejects.toThrow(/check constraint/);

    expect(await columns(t.table)).toContain("deleted");
    expect(await checkDef(t.table, t.check)).toBeUndefined();
  });

  it("skips the organization check on a table with no entity, with a notice", async () => {
    const table = `er__${generateId()}`;
    await db.execute(
      sql.raw(
        `CREATE TABLE "${table}" ("entity_record_id" text PRIMARY KEY, ` +
          `"organization_id" text NOT NULL, "synced_at" bigint NOT NULL, ` +
          `"is_valid" boolean NOT NULL, "source_id" text NOT NULL, "deleted" bigint)`
      )
    );
    try {
      await runMigration();

      expect(await columns(table)).not.toContain("deleted");
      expect(await checkDef(table, `${table}__org_check`)).toBeUndefined();
      expect(notices.some((n) => n.includes(table))).toBe(true);
    } finally {
      await db.execute(sql.raw(`DROP TABLE IF EXISTS "${table}"`));
    }
  });

  describe("shapes with a coordinate that isn't a finite number", () => {
    const finiteCheck = (table: string, column: string) =>
      `${table}__${createHash("md5").update(column).digest("hex").slice(0, 14)}_finite`;

    /** A table whose `shape` column predates the finite check: a finite
     *  shape under `k-1` and a NaN one under `k-2`. */
    async function seedShapes(organizationId: string, userId: string) {
      const e = await seedEntity(organizationId, { shape: true });
      const check = finiteCheck(e.table, e.shape!);
      const def = await checkDef(e.table, check);
      await db.execute(
        sql.raw(`ALTER TABLE "${e.table}" DROP CONSTRAINT "${check}"`)
      );
      await BulkTransformService.upsertSuccesses({
        targetConnectorEntityId: e.entityId,
        organizationId,
        jobId: generateId(),
        successes: [
          { sourceKey: "k-1", value: { [e.shape!]: "SRID=4326;POINT(1 2)" } },
          { sourceKey: "k-2", value: { [e.shape!]: "SRID=4326;POINT(3 4)" } },
        ],
        userId,
        sourcePortalId: null,
      });
      await db.execute(
        sql.raw(
          `UPDATE "${e.table}" SET "${e.shape!}" = 'SRID=4326;LINESTRING(0 0, NaN 0)'::geometry WHERE "source_id" = 'k-2'`
        )
      );
      return { ...e, check, def };
    }

    async function shapes(table: string, column: string) {
      return (await db.execute(
        sql.raw(
          `SELECT "source_id", ST_AsText("${column}") AS shape FROM "${table}" ORDER BY "source_id"`
        )
      )) as unknown as Array<{ source_id: string; shape: string | null }>;
    }

    it("blanks a non-finite shape and holds the column to finite shapes, as ensureTable does", async () => {
      const { userId, organizationId } = await seedOrg("g");
      const t = await seedShapes(organizationId, userId);
      expect(t.def).toBeDefined();

      await runMigration();

      expect(await shapes(t.table, t.shape!)).toEqual([
        { source_id: "k-1", shape: "POINT(1 2)" },
        { source_id: "k-2", shape: null },
      ]);
      expect(await checkDef(t.table, t.check)).toBe(t.def);
    });

    it("changes nothing on a second run", async () => {
      const { userId, organizationId } = await seedOrg("h");
      const t = await seedShapes(organizationId, userId);
      await runMigration();
      const before = await shapes(t.table, t.shape!);

      await runMigration();

      expect(await shapes(t.table, t.shape!)).toEqual(before);
      expect(await checkDef(t.table, t.check)).toBe(t.def);
    });

    it("blanks a shape of a kind a wide table doesn't hold and holds the column to the supported kinds, as ensureTable does", async () => {
      const { userId, organizationId } = await seedOrg("j");
      const e = await seedEntity(organizationId, { shape: true });
      const kind = `${e.table}__${createHash("md5").update(e.shape!).digest("hex").slice(0, 14)}_kind`;
      const def = await checkDef(e.table, kind);
      expect(def).toBeDefined();
      await db.execute(
        sql.raw(`ALTER TABLE "${e.table}" DROP CONSTRAINT "${kind}"`)
      );
      await BulkTransformService.upsertSuccesses({
        targetConnectorEntityId: e.entityId,
        organizationId,
        jobId: generateId(),
        successes: [
          { sourceKey: "k-1", value: { [e.shape!]: "SRID=4326;POINT(1 2)" } },
          { sourceKey: "k-2", value: { [e.shape!]: "SRID=4326;POINT(3 4)" } },
        ],
        userId,
        sourcePortalId: null,
      });
      await db.execute(
        sql.raw(
          `UPDATE "${e.table}" SET "${e.shape!}" = 'SRID=4326;CIRCULARSTRING(0 0, 1 1, 2 0)'::geometry WHERE "source_id" = 'k-2'`
        )
      );

      await runMigration();
      await runMigration();

      expect(await shapes(e.table, e.shape!)).toEqual([
        { source_id: "k-1", shape: "POINT(1 2)" },
        { source_id: "k-2", shape: null },
      ]);
      expect(await checkDef(e.table, kind)).toBe(def);
    });

    it("holds a table that still has its deleted column to finite shapes too", async () => {
      const { userId, organizationId } = await seedOrg("i");
      const t = await seedShapes(organizationId, userId);
      await db.execute(
        sql.raw(`ALTER TABLE "${t.table}" ADD COLUMN "deleted" bigint`)
      );

      await runMigration();

      expect(await columns(t.table)).not.toContain("deleted");
      expect(await checkDef(t.table, t.check)).toBe(t.def);
    });
  });
});
