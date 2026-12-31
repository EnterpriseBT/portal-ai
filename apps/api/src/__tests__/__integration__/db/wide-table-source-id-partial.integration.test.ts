/**
 * Migration 0173 (#1442): every existing wide table's key index counts live
 * rows only, after the wide rows of deleted records are marked deleted.
 */
import { readFileSync } from "node:fs";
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

const MIGRATION = readFileSync(
  join(
    dirname(fileURLToPath(import.meta.url)),
    "../../../../drizzle/0173_wide-table-source-id-partial.sql"
  ),
  "utf8"
);
const STATEMENTS = MIGRATION.split("--> statement-breakpoint")
  .map((s) => s.trim())
  .filter(Boolean);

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

describe("0173 wide-table-source-id-partial (#1442)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  async function runMigration() {
    await connection.begin(async (tx) => {
      for (const stmt of STATEMENTS) await tx.unsafe(stmt);
    });
  }

  /** An entity with `loan` (string), `noi` and `payment` (number) columns. */
  async function seedEntity(organizationId: string) {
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
    };
  }

  /**
   * A table as it was before #1442: `k-1`..`k-3` written under the old full
   * key index. `k-2`'s record is deleted with its wide row left live (the
   * drift a failed mark left); `k-3` is deleted as the product then did,
   * which kept its wide row with `deleted` set.
   */
  async function seedOldTable() {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|wide-table-source-id-partial"
    );
    const e = await seedEntity(organizationId);
    const index = `${e.table}__source_id_unique`;
    // The table's shape before #1470, which dropped the `deleted` column.
    await db.execute(
      sql.raw(`ALTER TABLE "${e.table}" ADD COLUMN "deleted" bigint`)
    );
    await db.execute(sql.raw(`DROP INDEX "${index}"`));
    await db.execute(
      sql.raw(`CREATE UNIQUE INDEX "${index}" ON "${e.table}" ("source_id")`)
    );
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
    const driftedAt = Date.now() - 5_000;
    await db
      .update(entityRecords)
      .set({ deleted: driftedAt, deletedBy: userId } as never)
      .where(eq(entityRecords.id, await idOf("k-2")));
    const k3 = await idOf("k-3");
    const k3DeletedAt = Date.now() - 1_000;
    await db
      .update(entityRecords)
      .set({ deleted: k3DeletedAt, deletedBy: userId } as never)
      .where(eq(entityRecords.id, k3));
    await db.execute(
      sql.raw(
        `UPDATE "${e.table}" SET "deleted" = ${k3DeletedAt} WHERE "entity_record_id" = '${k3}'`
      )
    );
    return { ...e, index, driftedAt, upsert };
  }

  async function indexDef(index: string) {
    const rows = (await db.execute(
      sql`SELECT indexdef FROM pg_indexes WHERE indexname = ${index}`
    )) as unknown as Array<{ indexdef: string }>;
    return rows[0]?.indexdef;
  }

  async function wideDeleted(table: string) {
    const rows = (await db.execute(
      sql.raw(
        `SELECT "source_id", "deleted" FROM "${table}" ORDER BY "source_id"`
      )
    )) as unknown as Array<{ source_id: string; deleted: string | null }>;
    return Object.fromEntries(
      rows.map((r) => [
        r.source_id,
        r.deleted == null ? null : Number(r.deleted),
      ])
    );
  }

  it("marks a deleted record's live wide row and makes the key index partial", async () => {
    const t = await seedOldTable();
    const k3Deleted = (await wideDeleted(t.table))["k-3"];
    expect(k3Deleted).not.toBeNull();
    expect((await wideDeleted(t.table))["k-2"]).toBeNull();

    await runMigration();

    expect(await indexDef(t.index)).toMatch(
      /UNIQUE INDEX .*\(source_id\) WHERE \(deleted IS NULL\)$/
    );
    expect(await wideDeleted(t.table)).toEqual({
      "k-1": null,
      "k-2": t.driftedAt,
      "k-3": k3Deleted,
    });
  });

  it("lets a write add a new record under a deleted record's key", async () => {
    const t = await seedOldTable();

    await runMigration();
    await t.upsert(["k-2", "k-3"]);

    const live = await db
      .select({ sourceId: entityRecords.sourceId })
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, t.entityId),
          sql`${entityRecords.deleted} IS NULL`
        )
      );
    expect(live.map((r) => r.sourceId).sort()).toEqual(["k-1", "k-2", "k-3"]);
  });

  it("changes nothing on a second run", async () => {
    const t = await seedOldTable();
    await runMigration();
    const def = await indexDef(t.index);
    const rows = await wideDeleted(t.table);

    await runMigration();

    expect(await indexDef(t.index)).toBe(def);
    expect(await wideDeleted(t.table)).toEqual(rows);
  });

  it("rolls back every table when one holds two live rows for a key", async () => {
    const t = await seedOldTable();
    // A table whose index went missing and that took a duplicate live key.
    await t.upsert(["k-4"]);
    await db.execute(sql.raw(`DROP INDEX "${t.index}"`));
    await db.execute(
      sql.raw(
        `UPDATE "${t.table}" SET "source_id" = 'k-1' WHERE "source_id" = 'k-4'`
      )
    );

    await expect(runMigration()).rejects.toThrow(
      /duplicate key|could not create unique index/
    );

    // The drifted row's mark rolled back with the failed build: k-1 twice
    // and k-2 are still live.
    const rows = (await db.execute(
      sql.raw(
        `SELECT count(*)::int AS n FROM "${t.table}" WHERE "deleted" IS NULL`
      )
    )) as unknown as Array<{ n: number }>;
    expect(rows[0]!.n).toBe(3);
    expect(await indexDef(t.index)).toBeUndefined();
  });
});
