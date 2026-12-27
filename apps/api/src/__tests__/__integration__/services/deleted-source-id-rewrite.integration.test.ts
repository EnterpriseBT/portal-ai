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
import { RecordBatchWriteService } from "../../../services/record-batch-write.service.js";
import { DbService } from "../../../services/db.service.js";
import { projectToWideRow } from "../../../services/wide-table-projection.util.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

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

/**
 * #1442: a write that creates a record for a deleted record's key. Each
 * entity's wide table kept its key unique across deleted rows, so the new
 * record's wide row collided with the tombstone's (23505) and failed the
 * write. The key index now counts live rows only, as entity_records' does.
 */
describe("a write to a deleted record's key (#1442)", () => {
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
   * `k-1` and `k-2` written, then `k-2` deleted as the product deletes.
   * `unmarked` leaves the deleted record's wide row live, as a reap whose
   * best-effort mark failed does until the next reap.
   */
  async function seed(opts: { unmarked?: boolean } = {}) {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|deleted-source-id-rewrite"
    );
    const e = await seedEntity(organizationId);
    const upsert = (
      successes: Array<{ sourceKey: string; value: Record<string, unknown> }>
    ) =>
      BulkTransformService.upsertSuccesses({
        targetConnectorEntityId: e.entityId,
        organizationId,
        jobId: generateId(),
        successes,
        userId,
        sourcePortalId: null,
      });
    await upsert([
      { sourceKey: "k-1", value: { [e.noi]: 1 } },
      { sourceKey: "k-2", value: { [e.noi]: 2 } },
    ]);
    const deletedId = (await recordsFor(e.entityId, "k-2"))[0]!.id;
    await RecordBatchWriteService.deleteMany(db as unknown as DbClient, {
      connectorEntityId: e.entityId,
      recordIds: [deletedId],
      userId,
    });
    if (opts.unmarked) {
      await db.execute(
        sql.raw(
          `UPDATE "${e.table}" SET "deleted" = NULL WHERE "entity_record_id" = '${deletedId}'`
        )
      );
    }
    return { userId, organizationId, deletedId, ...e, upsert };
  }

  async function recordsFor(entityId: string, sourceId: string) {
    return db
      .select({ id: entityRecords.id, deleted: entityRecords.deleted })
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          eq(entityRecords.sourceId, sourceId)
        )
      );
  }

  async function wideRowsFor(table: string, sourceId: string) {
    return (await db.execute(
      sql.raw(
        `SELECT "entity_record_id", "deleted" FROM "${table}" WHERE "source_id" = '${sourceId}' ORDER BY "deleted" NULLS FIRST`
      )
    )) as unknown as Array<{ entity_record_id: string; deleted: unknown }>;
  }

  /** One live record and its live wide row, and the tombstone untouched. */
  async function expectNewRecordBesideTombstone(
    t: { entityId: string; table: string; deletedId: string },
    sourceId: string
  ) {
    const records = await recordsFor(t.entityId, sourceId);
    const live = records.filter((r) => r.deleted == null);
    expect(live).toHaveLength(1);
    expect(live[0]!.id).not.toBe(t.deletedId);
    expect(records.find((r) => r.id === t.deletedId)?.deleted).not.toBeNull();

    const wide = await wideRowsFor(t.table, sourceId);
    expect(wide).toHaveLength(2);
    expect(wide[0]).toMatchObject({
      entity_record_id: live[0]!.id,
      deleted: null,
    });
    expect(wide[1]!.entity_record_id).toBe(t.deletedId);
    expect(wide[1]!.deleted).not.toBeNull();
  }

  const variants: Array<[string, { unmarked?: boolean }]> = [
    ["", {}],
    [
      " when the deleted record's wide row was left unmarked",
      { unmarked: true },
    ],
  ];

  it.each(variants)(
    "a keyed transform adds a new record for the key%s",
    async (_, opts) => {
      const t = await seed(opts);
      await t.upsert([
        { sourceKey: "k-1", value: { [t.noi]: 10 } },
        { sourceKey: "k-2", value: { [t.noi]: 20 } },
      ]);
      await expectNewRecordBesideTombstone(t, "k-2");
    }
  );

  it.each(variants)(
    "REST sync's record and wide-row writes add a new record for the key%s",
    async (_, opts) => {
      const t = await seed(opts);
      const [record] =
        await DbService.repository.entityRecords.upsertManyBySourceId(
          [
            {
              id: generateId(),
              organizationId: t.organizationId,
              connectorEntityId: t.entityId,
              data: { noi: 20 },
              sourceId: "k-2",
              checksum: "c-k-2",
              syncedAt: Date.now(),
              origin: "sync",
              validationErrors: null,
              isValid: true,
              ...audit,
            } as never,
          ],
          db as unknown as DbClient
        );
      await DbService.repository.wideTable.upsertMany(
        t.entityId,
        [
          projectToWideRow(
            {
              id: record!.id,
              organizationId: t.organizationId,
              sourceId: "k-2",
              syncedAt: Date.now(),
              isValid: true,
              normalizedData: { noi: 20 },
            },
            new Map([["noi", t.noi]])
          ),
        ],
        db as unknown as DbClient
      );
      await expectNewRecordBesideTombstone(t, "k-2");
    }
  );

  it("rewriting a live key still fills its one record", async () => {
    const t = await seed();
    await t.upsert([{ sourceKey: "k-2", value: { [t.noi]: 20 } }]);
    await t.upsert([{ sourceKey: "k-2", value: { [t.noi]: 30 } }]);
    const records = await recordsFor(t.entityId, "k-2");
    expect(records.filter((r) => r.deleted == null)).toHaveLength(1);
    expect(await wideRowsFor(t.table, "k-2")).toHaveLength(2);
  });
});
