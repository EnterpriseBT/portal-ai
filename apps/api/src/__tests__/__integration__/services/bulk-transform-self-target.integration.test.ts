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
import { bulkTransformProcessor } from "../../../queues/processors/bulk-transform.processor.js";
import { revalidationProcessor } from "../../../queues/processors/revalidation.processor.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

// #1418: a transform whose write targets its own source entity fills the
// records the values came from, by entity_record_id. The fixture's records
// have source ids like a file import's (`row-2`, `row-3`), which no column
// holds, and two of them share a `loan` value.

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

describe("bulk transform onto its own entity (#1418)", () => {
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

  /** Three imported records, `row-2`..`row-4`, made to look like a sync's. */
  async function seed() {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|bulk-self-target"
    );
    const e = await seedEntity(organizationId);
    await BulkTransformService.upsertSuccesses({
      targetConnectorEntityId: e.entityId,
      organizationId,
      jobId: generateId(),
      successes: [
        { sourceKey: "row-2", value: { [e.loan]: "L1", [e.noi]: 120000 } },
        { sourceKey: "row-3", value: { [e.loan]: "L2", [e.noi]: 80000 } },
        { sourceKey: "row-4", value: { [e.loan]: "L2", [e.noi]: 50000 } },
      ],
      userId,
      sourcePortalId: null,
    });
    await db
      .update(entityRecords)
      .set({
        origin: "sync",
        createdBy: "importer",
        data: { loan: "imported" },
      } as never)
      .where(eq(entityRecords.connectorEntityId, e.entityId));
    const rows = await db
      .select({ id: entityRecords.id, sourceId: entityRecords.sourceId })
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, e.entityId));
    const idOf = Object.fromEntries(rows.map((r) => [r.sourceId, r.id]));
    return { userId, organizationId, ...e, idOf };
  }

  type Seeded = Awaited<ReturnType<typeof seed>>;

  const fill = (
    t: Seeded,
    successes: Array<{ recordId: string; value: Record<string, unknown> }>,
    over: Partial<{ connectorEntityId: string; organizationId: string }> = {}
  ) =>
    BulkTransformService.updateInPlace({
      connectorEntityId: over.connectorEntityId ?? t.entityId,
      organizationId: over.organizationId ?? t.organizationId,
      jobId: generateId(),
      successes,
      userId: t.userId,
    });

  const records = (entityId: string) =>
    db
      .select()
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, entityId));

  const wide = async (t: Seeded) =>
    (await db.execute(
      sql.raw(
        `SELECT "entity_record_id", "source_id", "is_valid", ` +
          `"${t.loan}" AS loan, "${t.noi}"::float8 AS noi, ` +
          `"${t.payment}"::float8 AS payment FROM "${t.table}" ORDER BY "source_id"`
      )
    )) as unknown as Array<{
      entity_record_id: string;
      source_id: string;
      is_valid: boolean;
      loan: string | null;
      noi: number | null;
      payment: number | null;
    }>;

  it("fills each record in place and keeps its identity and provenance", async () => {
    const t = await seed();
    const before = await records(t.entityId);
    const result = await fill(t, [
      { recordId: t.idOf["row-2"]!, value: { [t.payment]: -719.46 } },
      { recordId: t.idOf["row-3"]!, value: { [t.payment]: -479.64 } },
    ]);
    expect(result).toEqual({
      rowsUpdated: 2,
      rowsSkipped: 0,
      skippedRecordIds: [],
      droppedKeys: [],
    });

    const after = await records(t.entityId);
    expect(after).toHaveLength(3);
    for (const b of before) {
      const a = after.find((r) => r.id === b.id)!;
      expect({
        sourceId: a.sourceId,
        origin: a.origin,
        createdBy: a.createdBy,
        sourcePortalId: a.sourcePortalId,
        data: a.data,
        isValid: a.isValid,
      }).toEqual({
        sourceId: b.sourceId,
        origin: "sync",
        createdBy: "importer",
        sourcePortalId: b.sourcePortalId,
        // A written value joins the record's data, under its field key, so
        // a revalidation rebuilds it rather than clearing it.
        data:
          b.id === t.idOf["row-4"]
            ? { loan: "imported" }
            : {
                loan: "imported",
                payment: b.id === t.idOf["row-2"] ? "-719.46" : "-479.64",
              },
        isValid: b.isValid,
      });
    }
    const written = after.filter((r) => r.id !== t.idOf["row-4"]);
    expect(written.every((r) => r.updatedBy === t.userId)).toBe(true);
    expect(after.find((r) => r.id === t.idOf["row-4"])!.updatedBy).toBeNull();
  });

  it("writes only the given columns and keeps the rest of the row", async () => {
    const t = await seed();
    await fill(t, [
      { recordId: t.idOf["row-2"]!, value: { [t.payment]: -719.46 } },
    ]);
    const rows = await wide(t);
    expect(rows.map((r) => [r.source_id, r.loan, r.noi, r.payment])).toEqual([
      ["row-2", "L1", 120000, -719.46],
      ["row-3", "L2", 80000, null],
      ["row-4", "L2", 50000, null],
    ]);
  });

  it("gives records sharing a column value their own values", async () => {
    const t = await seed();
    await fill(t, [
      { recordId: t.idOf["row-3"]!, value: { [t.payment]: -1 } },
      { recordId: t.idOf["row-4"]!, value: { [t.payment]: -2 } },
    ]);
    expect((await wide(t)).map((r) => r.payment)).toEqual([null, -1, -2]);
  });

  it("skips a record deleted since the read and never re-creates it", async () => {
    const t = await seed();
    await db
      .update(entityRecords)
      .set({ deleted: Date.now(), deletedBy: "someone" } as never)
      .where(eq(entityRecords.id, t.idOf["row-3"]!));
    const result = await fill(t, [
      { recordId: t.idOf["row-2"]!, value: { [t.payment]: -1 } },
      { recordId: t.idOf["row-3"]!, value: { [t.payment]: -2 } },
    ]);
    // #1425: the processor counts unwritten records by id.
    expect(result).toMatchObject({
      rowsUpdated: 1,
      rowsSkipped: 1,
      skippedRecordIds: [t.idOf["row-3"]],
    });
    const live = await db
      .select({ id: entityRecords.id })
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, t.entityId),
          sql`${entityRecords.deleted} IS NULL`
        )
      );
    expect(live).toHaveLength(2);
    const rows = await wide(t);
    expect(
      rows.find((r) => r.source_id === "row-3")?.payment ?? null
    ).toBeNull();
  });

  it("never writes a record of another entity or organization", async () => {
    const t = await seed();
    const other = await seedEntity(t.organizationId);
    await BulkTransformService.upsertSuccesses({
      targetConnectorEntityId: other.entityId,
      organizationId: t.organizationId,
      jobId: generateId(),
      successes: [{ sourceKey: "x", value: { [other.loan]: "X" } }],
      userId: t.userId,
      sourcePortalId: null,
    });
    const [foreign] = await records(other.entityId);

    // Another entity's record, addressed through this entity.
    expect(
      await fill(t, [{ recordId: foreign!.id, value: { [t.payment]: -9 } }])
    ).toMatchObject({ rowsUpdated: 0, rowsSkipped: 1 });
    // This entity's record, addressed from another organization.
    expect(
      await fill(
        t,
        [{ recordId: t.idOf["row-2"]!, value: { [t.payment]: -9 } }],
        { organizationId: generateId() }
      )
    ).toMatchObject({ rowsUpdated: 0, rowsSkipped: 1 });
    expect((await wide(t)).every((r) => r.payment === null)).toBe(true);
    expect(await records(t.entityId)).toHaveLength(3);
  });

  it("gives a record with no wide row one, holding the written column", async () => {
    const t = await seed();
    await db.execute(
      sql.raw(
        `DELETE FROM "${t.table}" WHERE "entity_record_id" = '${t.idOf["row-2"]}'`
      )
    );
    await fill(t, [
      { recordId: t.idOf["row-2"]!, value: { [t.payment]: -719.46 } },
    ]);
    const row = (await wide(t)).find((r) => r.source_id === "row-2");
    expect(row).toMatchObject({
      entity_record_id: t.idOf["row-2"],
      payment: -719.46,
      loan: null,
    });
  });

  it("refuses the same record twice in one call", async () => {
    const t = await seed();
    await expect(
      fill(t, [
        { recordId: t.idOf["row-2"]!, value: { [t.payment]: -1 } },
        { recordId: t.idOf["row-2"]!, value: { [t.payment]: -2 } },
      ])
    ).rejects.toThrow(/more than once/);
  });

  // ── Through the job processor (slice 2) ──────────────────────────────

  /** A bulk_transform job as the queue hands it to the processor. */
  const runJob = (
    t: Seeded,
    opts: {
      value: string;
      writes: Array<{ target: string; column: string; alias: string }>;
      keyField?: string;
      sourceFilter?: { whereSqlFragment: string };
    }
  ) =>
    bulkTransformProcessor({
      data: {
        jobId: generateId(),
        type: "bulk_transform",
        sourceConnectorEntityId: t.entityId,
        targetConnectorEntityIds: [
          ...new Set(opts.writes.map((w) => w.target)),
        ].sort(),
        expression: {
          kind: "sql",
          value: opts.value,
          writes: opts.writes.map((w) => ({
            targetConnectorEntityId: w.target,
            column: w.column,
            valueFrom: { kind: "sql_alias", alias: w.alias },
          })),
        },
        keyField: opts.keyField,
        sourceFilter: opts.sourceFilter,
        // Two pages over three records.
        batchSize: 2,
        organizationId: t.organizationId,
        userId: t.userId,
      },
      getState: async () => "active",
    } as never);

  const pmt = (t: Seeded) =>
    `PMT(0.06 / 12, 360, "${t.noi}") AS "${t.payment}"`;

  // ── The written value survives a revalidation (code review) ──────────

  /** Revalidate the entity as the queue would after a mapping edit. */
  const revalidate = (entityId: string) =>
    revalidationProcessor({
      data: { jobId: generateId(), connectorEntityId: entityId },
      updateProgress: async () => undefined,
    } as never);

  /** Give each seeded record the data its wide row was built from. */
  const realisticData = async (t: Seeded) => {
    for (const [sourceId, data] of [
      ["row-2", { loan: "L1", noi: "120000" }],
      ["row-3", { loan: "L2", noi: "80000" }],
      ["row-4", { loan: "L2", noi: "50000" }],
    ] as const) {
      await db
        .update(entityRecords)
        .set({ data } as never)
        .where(eq(entityRecords.id, t.idOf[sourceId]!));
    }
  };

  it("a column filled in place survives a revalidation", async () => {
    const t = await seed();
    await realisticData(t);
    await runJob(t, {
      value: pmt(t),
      writes: [{ target: t.entityId, column: t.payment, alias: t.payment }],
    });
    await revalidate(t.entityId);

    const rows = await wide(t);
    expect(rows.map((r) => [r.source_id, r.loan, r.noi])).toEqual([
      ["row-2", "L1", 120000],
      ["row-3", "L2", 80000],
      ["row-4", "L2", 50000],
    ]);
    expect(rows[0]!.payment).toBeCloseTo(-719.46, 2);
    expect(rows[1]!.payment).toBeCloseTo(-479.64, 2);
    expect(rows[2]!.payment).toBeCloseTo(-299.78, 2);
  });

  it("a column written to another entity survives a revalidation", async () => {
    const t = await seed();
    const other = await seedEntity(t.organizationId);
    await BulkTransformService.upsertSuccesses({
      targetConnectorEntityId: other.entityId,
      organizationId: t.organizationId,
      jobId: generateId(),
      successes: [
        { sourceKey: "L1", value: { [other.payment]: "-719.46" } },
        { sourceKey: "L2", value: { [other.payment]: "-479.64" } },
      ],
      userId: t.userId,
      sourcePortalId: null,
    });
    await revalidate(other.entityId);

    const payments = (await db.execute(
      sql.raw(
        `SELECT "source_id", "${other.payment}"::text AS payment ` +
          `FROM "${other.table}" ORDER BY "source_id"`
      )
    )) as unknown as Array<{ source_id: string; payment: string | null }>;
    expect(payments.map((r) => [r.source_id, r.payment])).toEqual([
      ["L1", "-719.46"],
      ["L2", "-479.64"],
    ]);
  });

  it("an update to another entity's record by key merges into its data", async () => {
    const t = await seed();
    const other = await seedEntity(t.organizationId);
    const upsert = (value: Record<string, unknown>) =>
      BulkTransformService.upsertSuccesses({
        targetConnectorEntityId: other.entityId,
        organizationId: t.organizationId,
        jobId: generateId(),
        successes: [{ sourceKey: "L1", value }],
        userId: t.userId,
        sourcePortalId: null,
      });
    await upsert({ [other.loan]: "L1" });
    await upsert({ [other.payment]: "-1.5" });

    const [record] = await records(other.entityId);
    expect(record!.data).toEqual({ loan: "L1", payment: "-1.5" });
  });

  it("the issue's repro: a keyed job onto its own entity fills L1 and L2", async () => {
    const t = await seed();
    const result = await runJob(t, {
      value: pmt(t),
      writes: [{ target: t.entityId, column: t.payment, alias: t.payment }],
      keyField: t.loan,
    });
    expect(result).toMatchObject({
      recordsProcessed: 3,
      recordsSucceeded: 3,
      recordsFailed: 0,
    });
    const all = await records(t.entityId);
    expect(all.map((r) => r.sourceId).sort()).toEqual([
      "row-2",
      "row-3",
      "row-4",
    ]);
    const rows = await wide(t);
    // row-3 and row-4 share the loan value L2 and keep their own payments.
    expect(rows.map((r) => [r.source_id, r.loan])).toEqual([
      ["row-2", "L1"],
      ["row-3", "L2"],
      ["row-4", "L2"],
    ]);
    expect(rows[0]!.payment).toBeCloseTo(-719.46, 2);
    expect(rows[1]!.payment).toBeCloseTo(-479.64, 2);
    expect(rows[2]!.payment).toBeCloseTo(-299.78, 2);
  });

  it("a job with no keyField fills its own entity the same way", async () => {
    const t = await seed();
    await runJob(t, {
      value: pmt(t),
      writes: [{ target: t.entityId, column: t.payment, alias: t.payment }],
    });
    expect(await records(t.entityId)).toHaveLength(3);
    expect((await wide(t)).every((r) => r.payment !== null)).toBe(true);
  });

  it("a retry with no keyField filters by entity_record_id (code review)", async () => {
    const t = await seed();
    const result = await runJob(t, {
      value: pmt(t),
      writes: [{ target: t.entityId, column: t.payment, alias: t.payment }],
      sourceFilter: {
        whereSqlFragment: `"entity_record_id" IN ('${t.idOf["row-3"]}')`,
      },
    });
    expect(result).toMatchObject({ recordsProcessed: 1, recordsSucceeded: 1 });
    expect((await wide(t)).map((r) => r.payment !== null)).toEqual([
      false,
      true,
      false,
    ]);
  });

  it("a mixed job fills the source in place and upserts another entity by key", async () => {
    const t = await seed();
    const other = await seedEntity(t.organizationId);
    await runJob(t, {
      value: pmt(t),
      writes: [
        { target: t.entityId, column: t.payment, alias: t.payment },
        { target: other.entityId, column: other.payment, alias: t.payment },
      ],
      keyField: t.loan,
    });
    expect(await records(t.entityId)).toHaveLength(3);
    expect((await wide(t)).every((r) => r.payment !== null)).toBe(true);
    // The other entity had no records: one per key value is inserted, as before.
    const inserted = await records(other.entityId);
    expect(inserted.map((r) => r.sourceId).sort()).toEqual(["L1", "L2"]);
  });
});
