import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { and, eq, isNull, sql } from "drizzle-orm";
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

// #1422: a write to another entity matches its records by source_id and
// adds a record for each key none holds. The statement that writes reports
// how many it filled and how many it added, counted by `xmax = 0`.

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

  /** A target imported by row position: `row-1`..`row-3`. */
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
        jobId: generateId(),
        successes,
        userId,
        sourcePortalId: null,
      });
    const first = await upsert([
      { sourceKey: "row-1", value: { [e.loan]: "L1" } },
      { sourceKey: "row-2", value: { [e.loan]: "L2" } },
      { sourceKey: "row-3", value: { [e.loan]: "L3" } },
    ]);
    return { userId, organizationId, ...e, upsert, first };
  }

  const liveRecords = async (entityId: string) =>
    db
      .select({ id: entityRecords.id, sourceId: entityRecords.sourceId })
      .from(entityRecords)
      .where(
        and(
          eq(entityRecords.connectorEntityId, entityId),
          isNull(entityRecords.deleted)
        )
      );

  it("fills the records whose source_id is a key and adds one for a key none holds", async () => {
    const t = await seed();
    expect(t.first).toEqual({
      recordsAdded: 3,
      recordsFilled: 0,
      droppedKeys: [],
    });

    const result = await t.upsert([
      { sourceKey: "row-1", value: { [t.noi]: 10 } },
      { sourceKey: "row-2", value: { [t.noi]: 20 } },
      { sourceKey: "L-9", value: { [t.noi]: 90 } },
    ]);

    expect(result).toEqual({
      recordsAdded: 1,
      recordsFilled: 2,
      droppedKeys: [],
    });
    expect(
      (await liveRecords(t.entityId)).map((r) => r.sourceId).sort()
    ).toEqual(["L-9", "row-1", "row-2", "row-3"]);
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

  it("reports every record filled and none added when every key matches", async () => {
    const t = await seed();
    const result = await t.upsert([
      { sourceKey: "row-1", value: { [t.noi]: 1 } },
      { sourceKey: "row-2", value: { [t.noi]: 2 } },
      { sourceKey: "row-3", value: { [t.noi]: 3 } },
    ]);
    expect(result).toEqual({
      recordsAdded: 0,
      recordsFilled: 3,
      droppedKeys: [],
    });
  });

  it("counts a key repeated in one batch once", async () => {
    const t = await seed();
    const result = await t.upsert([
      { sourceKey: "row-1", value: { [t.noi]: 1 } },
      { sourceKey: "row-1", value: { [t.noi]: 2 } },
      { sourceKey: "new", value: { [t.noi]: 3 } },
      { sourceKey: "new", value: { [t.noi]: 4 } },
    ]);
    expect(result).toEqual({
      recordsAdded: 1,
      recordsFilled: 1,
      droppedKeys: [],
    });
  });

  it("counts a key whose only record is deleted as added", async () => {
    const t = await seed();
    await db
      .update(entityRecords)
      .set({ deleted: Date.now(), deletedBy: "SYSTEM_TEST" } as never)
      .where(
        and(
          eq(entityRecords.connectorEntityId, t.entityId),
          eq(entityRecords.sourceId, "row-3")
        )
      );
    // A record delete also removes its wide row, as the delete path does.
    await db.execute(
      sql.raw(`DELETE FROM "${t.table}" WHERE "source_id" = 'row-3'`)
    );
    const result = await t.upsert([
      { sourceKey: "row-3", value: { [t.noi]: 3 } },
    ]);
    expect(result).toEqual({
      recordsAdded: 1,
      recordsFilled: 0,
      droppedKeys: [],
    });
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
