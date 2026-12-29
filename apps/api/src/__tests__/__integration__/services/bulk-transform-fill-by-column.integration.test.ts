import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq, sql } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  BULK_TRANSFORM_STAGING_SCHEMA,
  BulkTransformService,
  matchTableName,
  unmatchedTableName,
} from "../../../services/bulk-transform.service.js";
import { isNumericKey } from "../../../utils/numeric-key.util.js";
import { wideTableReconcilerService } from "../../../services/wide-table-reconciler.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

// #1441: filling a target's records by one of its own columns. The fixture's
// records have source ids like a file import's (`row-2`, `row-3`), which no
// source key holds; two share a `loan`, one is deleted, one has a blank loan.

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

describe("bulk transform fill by column (#1441)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  const jobIds: string[] = [];
  /** A pass token, as the processor draws per pass. */
  const PASS = "0a1b2c3d";

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    for (const id of jobIds.splice(0)) {
      await BulkTransformService.dropMatchTables(id, PASS);
    }
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  /** An entity with `loan` and `label` (string) and `num`, `amt` (number). */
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
      key: `summary_${generateId().replace(/-/g, "").slice(0, 8)}`,
      label: "Loan summary",
      ...audit,
    } as never);
    for (const [key, type] of [
      ["loan", "string"],
      ["label", "string"],
      ["num", "number"],
      ["amt", "number"],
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
      label: col("label"),
      num: col("num"),
      amt: col("amt"),
    };
  }

  /**
   * Imported records: row-2 (L1, 1.0), row-3 (L2, 2), row-4 (L1, 3), row-5
   * (L2, deleted), row-6 (blank loan), row-7 (L3; the table refuses moving
   * its wide row to another organization).
   */
  async function seed() {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|bulk-fill-by-column"
    );
    const e = await seedEntity(organizationId);
    await BulkTransformService.upsertSuccesses({
      targetConnectorEntityId: e.entityId,
      organizationId,
      jobId: generateId(),
      successes: [
        { sourceKey: "row-2", value: { [e.loan]: "L1", [e.num]: "1.0" } },
        { sourceKey: "row-3", value: { [e.loan]: "L2", [e.num]: "2" } },
        { sourceKey: "row-4", value: { [e.loan]: "L1", [e.num]: "3" } },
        { sourceKey: "row-5", value: { [e.loan]: "L2", [e.num]: "4" } },
        { sourceKey: "row-6", value: { [e.loan]: "  ", [e.num]: "5" } },
        { sourceKey: "row-7", value: { [e.loan]: "L3", [e.num]: "6" } },
      ],
      userId,
      sourcePortalId: null,
    });
    await db
      .update(entityRecords)
      .set({ origin: "sync", createdBy: "importer" } as never)
      .where(eq(entityRecords.connectorEntityId, e.entityId));
    const deletedAt = Date.now();
    await db
      .update(entityRecords)
      .set({ deleted: deletedAt, deletedBy: "importer" } as never)
      .where(eq(entityRecords.sourceId, "row-5"));
    await db.execute(
      sql.raw(`DELETE FROM "${e.table}" WHERE "source_id" = 'row-5'`)
    );
    // Another organization's row can't enter the table (#1470).
    await expect(
      db.execute(
        sql.raw(
          `UPDATE "${e.table}" SET "organization_id" = 'another-org' WHERE "source_id" = 'row-7'`
        )
      )
    ).rejects.toMatchObject({ cause: { code: "23514" } });
    return { userId, organizationId, ...e };
  }

  type Seeded = Awaited<ReturnType<typeof seed>>;

  /** Builds the job's tables: index 0 on `loan`, index 1 on `num`. */
  async function build(t: Seeded) {
    const jobId = generateId();
    jobIds.push(jobId);
    await BulkTransformService.buildMatchTables({
      jobId,
      pass: PASS,
      organizationId: t.organizationId,
      matchBy: [
        { targetConnectorEntityId: t.entityId, column: t.loan, pgType: "text" },
        {
          targetConnectorEntityId: t.entityId,
          column: t.num,
          pgType: "numeric",
        },
      ],
    });
    return jobId;
  }

  const fill = (
    t: Seeded,
    jobId: string,
    successes: Array<{ sourceKey: string; value: Record<string, unknown> }>,
    index = 0
  ) =>
    BulkTransformService.fillByColumn({
      targetConnectorEntityId: t.entityId,
      organizationId: t.organizationId,
      jobId,
      matchIndex: index,
      pass: PASS,
      pgType: index === 0 ? "text" : "numeric",
      successes,
      userId: t.userId,
    });

  const records = (t: Seeded) =>
    db
      .select()
      .from(entityRecords)
      .where(eq(entityRecords.connectorEntityId, t.entityId));

  const wide = async (t: Seeded) =>
    Object.fromEntries(
      (
        (await db.execute(
          sql.raw(
            `SELECT "source_id", "${t.label}" AS label, "${t.amt}"::float8 AS amt ` +
              `FROM "${t.table}"`
          )
        )) as unknown as Array<{
          source_id: string;
          label: string | null;
          amt: number | null;
        }>
      ).map((r) => [r.source_id, { label: r.label, amt: r.amt }])
    );

  const tableExists = async (table: string) =>
    (
      (await db.execute(
        sql.raw(
          `SELECT to_regclass('"${BULK_TRANSFORM_STAGING_SCHEMA}"."${table}"') IS NOT NULL AS present`
        )
      )) as unknown as Array<{ present: boolean }>
    )[0].present;

  it("fills every record a key matches and adds none", async () => {
    const t = await seed();
    const jobId = await build(t);
    const before = await records(t);

    const result = await fill(t, jobId, [
      { sourceKey: "L1", value: { [t.label]: "first" } },
      { sourceKey: "L2", value: { [t.label]: "second" } },
    ]);

    expect(result).toEqual({
      recordsUpdated: 3,
      keysMatched: 2,
      keysUnmatched: 0,
      droppedKeys: [],
    });
    const after = await records(t);
    expect(after).toHaveLength(before.length);
    const w = await wide(t);
    expect(w["row-2"]!.label).toBe("first");
    expect(w["row-4"]!.label).toBe("first");
    expect(w["row-3"]!.label).toBe("second");
    // Blank and unrequested keys aren't matched; a deleted record has no
    // wide row (#1470), and none is added for it.
    expect(w["row-5"]).toBeUndefined();
    expect(w["row-6"]!.label).toBeNull();
    expect(w["row-7"]!.label).toBeNull();
  });

  it("keeps each record's identity and provenance, and writes its data", async () => {
    const t = await seed();
    const jobId = await build(t);
    const before = await records(t);

    await fill(t, jobId, [{ sourceKey: "L2", value: { [t.amt]: 12.5 } }]);

    const after = await records(t);
    const b = before.find((r) => r.sourceId === "row-3")!;
    const a = after.find((r) => r.sourceId === "row-3")!;
    expect({
      id: a.id,
      sourceId: a.sourceId,
      origin: a.origin,
      createdBy: a.createdBy,
      sourcePortalId: a.sourcePortalId,
    }).toEqual({
      id: b.id,
      sourceId: "row-3",
      origin: "sync",
      createdBy: "importer",
      sourcePortalId: b.sourcePortalId,
    });
    expect(a.updatedBy).toBe(t.userId);
    expect((a.data as Record<string, unknown>).amt).toBe("12.5");
    expect((await wide(t))["row-3"]!.amt).toBe(12.5);
  });

  it("keeps a key that matches nothing once across batches and writes nothing for it", async () => {
    const t = await seed();
    const jobId = await build(t);
    const before = await wide(t);

    const first = await fill(t, jobId, [
      { sourceKey: "L9", value: { [t.label]: "x" } },
      { sourceKey: "L1", value: { [t.label]: "y" } },
    ]);
    const second = await fill(t, jobId, [
      { sourceKey: "L9", value: { [t.label]: "x" } },
      { sourceKey: "L8", value: { [t.label]: "x" } },
    ]);

    expect(first).toMatchObject({ keysMatched: 1, keysUnmatched: 1 });
    expect(second).toMatchObject({
      recordsUpdated: 0,
      keysMatched: 0,
      keysUnmatched: 2,
    });
    expect(await records(t)).toHaveLength(6);
    const after = await wide(t);
    expect(after["row-3"]).toEqual(before["row-3"]);
    expect(await BulkTransformService.unmatchedSummary(jobId, 0, PASS)).toEqual(
      {
        count: 2,
        sample: ["L8", "L9"],
      }
    );
  });

  it("keeps the last value of a key repeated in one batch", async () => {
    const t = await seed();
    const jobId = await build(t);

    const result = await fill(t, jobId, [
      { sourceKey: "L2", value: { [t.label]: "old" } },
      { sourceKey: "L2", value: { [t.label]: "new" } },
    ]);

    expect(result).toMatchObject({ recordsUpdated: 1, keysMatched: 1 });
    expect((await wide(t))["row-3"]!.label).toBe("new");
  });

  it("matches a number column as numbers", async () => {
    const t = await seed();
    const jobId = await build(t);

    const result = await fill(
      t,
      jobId,
      [
        { sourceKey: "1", value: { [t.label]: "one" } },
        { sourceKey: "2.00", value: { [t.label]: "two" } },
        { sourceKey: "99", value: { [t.label]: "none" } },
      ],
      1
    );

    expect(result).toMatchObject({
      recordsUpdated: 2,
      keysMatched: 2,
      keysUnmatched: 1,
    });
    const w = await wide(t);
    expect(w["row-2"]!.label).toBe("one");
    expect(w["row-3"]!.label).toBe("two");
  });

  it("fills a record once when two keys in a batch are the same number", async () => {
    const t = await seed();
    const jobId = await build(t);

    const result = await fill(
      t,
      jobId,
      [
        { sourceKey: "2", value: { [t.label]: "first" } },
        { sourceKey: "2.0", value: { [t.label]: "last" } },
        { sourceKey: "9", value: { [t.label]: "x" } },
        { sourceKey: "9.00", value: { [t.label]: "x" } },
      ],
      1
    );

    expect(result).toMatchObject({ recordsUpdated: 1, keysMatched: 2 });
    expect((await wide(t))["row-3"]!.label).toBe("last");
    // 9 and 9.00 are one unmatched key.
    expect(await BulkTransformService.unmatchedSummary(jobId, 1, PASS)).toEqual(
      {
        count: 1,
        sample: ["9"],
      }
    );
  });

  it("keeps another pass's tables when one pass drops its own", async () => {
    const t = await seed();
    const jobId = await build(t);
    const other = "ffff0000";
    await BulkTransformService.buildMatchTables({
      jobId,
      pass: other,
      organizationId: t.organizationId,
      matchBy: [
        { targetConnectorEntityId: t.entityId, column: t.loan, pgType: "text" },
      ],
    });
    await fill(t, jobId, [{ sourceKey: "L9", value: { [t.label]: "x" } }]);

    await BulkTransformService.dropMatchTables(jobId, other);

    expect(await tableExists(matchTableName(jobId, 0, other))).toBe(false);
    expect(await tableExists(matchTableName(jobId, 0, PASS))).toBe(true);
    expect(
      (await BulkTransformService.unmatchedSummary(jobId, 0, PASS)).sample
    ).toEqual(["L9"]);
  });

  it("refuses a key a number column can't compare", async () => {
    const t = await seed();
    const jobId = await build(t);

    await expect(
      fill(t, jobId, [{ sourceKey: "L1", value: { [t.label]: "x" } }], 1)
    ).rejects.toThrow(/isn't a number/);
    expect(isNumericKey(" -1.5e3 ")).toBe(true);
    expect(isNumericKey("NaN")).toBe(false);
    expect(isNumericKey("1,000")).toBe(false);
  });

  it("drops a key whose column isn't on the target, and still counts matches", async () => {
    const t = await seed();
    const jobId = await build(t);

    const result = await fill(t, jobId, [
      { sourceKey: "L1", value: { c_missing: "x" } },
      { sourceKey: "L7", value: { c_missing: "x" } },
    ]);

    expect(result).toEqual({
      recordsUpdated: 0,
      keysMatched: 1,
      keysUnmatched: 1,
      droppedKeys: ["c_missing"],
    });
    expect(
      (await BulkTransformService.unmatchedSummary(jobId, 0, PASS)).sample
    ).toEqual(["L7"]);
  });

  it("caps the unmatched sample at ten, in order", async () => {
    const t = await seed();
    const jobId = await build(t);
    const keys = Array.from(
      { length: 12 },
      (_, i) => `K${String(i).padStart(2, "0")}`
    );

    await fill(
      t,
      jobId,
      keys.reverse().map((k) => ({ sourceKey: k, value: { [t.label]: "x" } }))
    );

    const summary = await BulkTransformService.unmatchedSummary(jobId, 0, PASS);
    expect(summary.count).toBe(12);
    expect(summary.sample).toEqual(keys.slice().sort().slice(0, 10));
  });

  it("drops the job's match and unmatched tables", async () => {
    const t = await seed();
    const jobId = await build(t);
    for (const name of [
      matchTableName(jobId, 0, PASS),
      unmatchedTableName(jobId, 0, PASS),
      matchTableName(jobId, 1, PASS),
      unmatchedTableName(jobId, 1, PASS),
    ]) {
      expect(await tableExists(name)).toBe(true);
    }

    await BulkTransformService.dropMatchTables(jobId, PASS);

    expect(await tableExists(matchTableName(jobId, 0, PASS))).toBe(false);
    expect(await tableExists(unmatchedTableName(jobId, 1, PASS))).toBe(false);
  });

  it("rebuilds the tables on a retry, emptying the unmatched keys", async () => {
    const t = await seed();
    const jobId = await build(t);
    await fill(t, jobId, [{ sourceKey: "L9", value: { [t.label]: "x" } }]);

    await BulkTransformService.buildMatchTables({
      jobId,
      pass: PASS,
      organizationId: t.organizationId,
      matchBy: [
        { targetConnectorEntityId: t.entityId, column: t.loan, pgType: "text" },
      ],
    });

    expect(await BulkTransformService.unmatchedSummary(jobId, 0, PASS)).toEqual(
      {
        count: 0,
        sample: [],
      }
    );
  });
});
