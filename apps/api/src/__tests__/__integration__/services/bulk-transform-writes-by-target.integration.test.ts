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
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

// #1422: a write to another entity matches its records by source_id and
// adds a record for each key none holds. When the job ends, its filled and
// added counts are read from the records: added were created since the job
// row was, filled existed before it and were updated since.

const {
  connectorDefinitions,
  connectorInstances,
  connectorEntities,
  columnDefinitions,
  fieldMappings,
  entityRecords,
  jobs,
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

describe("bulk transform writes report filled and added (#1422)", () => {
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

  /** A target imported by row position (`row-1`..`row-3`) before a job. */
  async function seed() {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|bulk-writes-by-target"
    );
    const e = await seedEntity(organizationId);
    const upsert = (
      successes: Array<{ sourceKey: string; value: Record<string, unknown> }>
    ) =>
      BulkTransformService.upsertSuccesses({
        targetConnectorEntityId: e.entityId,
        organizationId,
        jobId,
        successes,
        userId,
        sourcePortalId: null,
      });
    const jobId = generateId();
    await upsert([
      { sourceKey: "row-1", value: { [e.loan]: "L1" } },
      { sourceKey: "row-2", value: { [e.loan]: "L2" } },
      { sourceKey: "row-3", value: { [e.loan]: "L3" } },
    ]);
    // The import ran well before the job.
    await db
      .update(entityRecords)
      .set({ created: Date.now() - 60_000 } as never)
      .where(eq(entityRecords.connectorEntityId, e.entityId));
    await db.insert(jobs).values({
      id: jobId,
      organizationId,
      type: "bulk_transform",
      status: "active",
      progress: 0,
      metadata: {},
      result: null,
      error: null,
      startedAt: null,
      completedAt: null,
      bullJobId: null,
      attempts: 1,
      maxAttempts: 3,
      ...audit,
      created: Date.now() - 1,
    } as never);
    const counts = () =>
      BulkTransformService.targetWriteCounts(organizationId, jobId, [
        e.entityId,
      ]);
    return { userId, organizationId, jobId, ...e, upsert, counts };
  }

  it("counts the records a key filled and the one a key none held added", async () => {
    const t = await seed();
    await t.upsert([
      { sourceKey: "row-1", value: { [t.noi]: 10 } },
      { sourceKey: "row-2", value: { [t.noi]: 20 } },
      { sourceKey: "L-9", value: { [t.noi]: 90 } },
    ]);

    expect(await t.counts()).toEqual(
      new Map([[t.entityId, { filled: 2, added: 1 }]])
    );
    const wide = (await db.execute(
      sql.raw(
        `SELECT "source_id", "${t.noi}"::float AS noi FROM "${t.table}" WHERE "${t.noi}" IS NOT NULL ORDER BY "source_id"`
      )
    )) as unknown as Array<{ source_id: string; noi: number }>;
    expect(wide.map((r) => [r.source_id, Number(r.noi)])).toEqual([
      ["L-9", 90],
      ["row-1", 10],
      ["row-2", 20],
    ]);
  });

  it("counts every record filled and none added when every key matches", async () => {
    const t = await seed();
    await t.upsert([
      { sourceKey: "row-1", value: { [t.noi]: 1 } },
      { sourceKey: "row-2", value: { [t.noi]: 2 } },
      { sourceKey: "row-3", value: { [t.noi]: 3 } },
    ]);
    expect(await t.counts()).toEqual(
      new Map([[t.entityId, { filled: 3, added: 0 }]])
    );
  });

  it("counts a key repeated across batches once, as added when it was new", async () => {
    const t = await seed();
    await t.upsert([
      { sourceKey: "row-1", value: { [t.noi]: 1 } },
      { sourceKey: "new", value: { [t.noi]: 1 } },
    ]);
    await t.upsert([
      { sourceKey: "row-1", value: { [t.noi]: 2 } },
      { sourceKey: "new", value: { [t.noi]: 2 } },
    ]);
    expect(await t.counts()).toEqual(
      new Map([[t.entityId, { filled: 1, added: 1 }]])
    );
  });

  it("counts what a failed attempt added as added after its retry", async () => {
    const t = await seed();
    const attempt = [
      { sourceKey: "A-1", value: { [t.noi]: 1 } },
      { sourceKey: "A-2", value: { [t.noi]: 2 } },
    ];
    await t.upsert(attempt);
    await t.upsert(attempt);
    expect(await t.counts()).toEqual(
      new Map([[t.entityId, { filled: 0, added: 2 }]])
    );
  });

  it("counts a key whose only record is deleted as added", async () => {
    const t = await seed();
    // #1442: delete as the product does. The wide row stays, marked deleted
    // (#450); a hard delete here hid the 23505 the real path raised.
    const [row3] = await db
      .select({ id: entityRecords.id })
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, t.entityId),
          eq(entityRecords.sourceId, "row-3")
        )
      );
    await RecordBatchWriteService.deleteMany(db as unknown as DbClient, {
      connectorEntityId: t.entityId,
      recordIds: [row3!.id],
      userId: t.userId,
    });
    await t.upsert([{ sourceKey: "row-3", value: { [t.noi]: 3 } }]);
    expect(await t.counts()).toEqual(
      new Map([[t.entityId, { filled: 0, added: 1 }]])
    );
  });

  it("counts only the job's organization, and leaves out a target it didn't touch", async () => {
    const t = await seed();
    const other = await seedUserAndOrg(db, "auth0|bulk-writes-by-target-2");
    const foreign = await seedEntity(other.organizationId);
    await t.upsert([{ sourceKey: "row-1", value: { [t.noi]: 1 } }]);

    const counts = await BulkTransformService.targetWriteCounts(
      other.organizationId,
      t.jobId,
      [t.entityId, foreign.entityId]
    );
    expect(counts.size).toBe(0);
  });

  it("targetLabels reads labels in the job's organization only", async () => {
    const t = await seed();
    const other = await seedUserAndOrg(db, "auth0|bulk-writes-by-target-2");
    const foreign = await seedEntity(other.organizationId);
    const missing = generateId();

    const labels = await BulkTransformService.targetLabels(t.organizationId, [
      t.entityId,
      foreign.entityId,
      missing,
    ]);

    expect([...labels.entries()]).toEqual([[t.entityId, "Loans"]]);
  });
});
