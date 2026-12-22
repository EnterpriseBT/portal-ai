/**
 * #1349, end to end: a number column stores and returns exact decimals,
 * rounded half-even to its decimal places, and a change of decimal places
 * re-rounds stored values from their source.
 */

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
import { Repository } from "../../../db/repositories/base.repository.js";
import { DbService } from "../../../services/db.service.js";
import { RecordBatchWriteService } from "../../../services/record-batch-write.service.js";
import { wideTableStatementCache } from "../../../services/wide-table-statement.cache.js";
import { revalidationProcessor } from "../../../queues/processors/revalidation.processor.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  seedRecordEntity,
  type RecordEntityFixture,
} from "../utils/record-entity-fixture.util.js";

describe("exact decimals (#1349)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let f: RecordEntityFixture;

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

  /** Writes `amount` through the record writer, which normalizes it. */
  const writeAmounts = async (amounts: unknown[]) => {
    const ids = await f.insertRecords(
      amounts.map((_, i) => ({ data: { label: `R${i}` } }))
    );
    await Repository.transaction((tx) =>
      RecordBatchWriteService.patchMany(tx, {
        connectorEntityId: f.connectorEntityId,
        patches: ids.map((recordId, i) => ({
          recordId,
          patch: { data: { label: `R${i}`, amount: amounts[i] } },
        })),
        userId: f.userId,
      })
    );
    return ids;
  };
  const readAmounts = async (ids: string[]) => {
    const records = await DbService.repository.entityRecords.findHydratedMany(
      f.connectorEntityId,
      { includeData: false }
    );
    const byId = new Map(records.map((r) => [r.id, r]));
    return ids.map(
      (id) => (byId.get(id)!.normalizedData as Record<string, unknown>).amount
    );
  };
  const amountColumn = async () => {
    const stmt = await wideTableStatementCache.get(f.connectorEntityId);
    const ref = stmt.columnRefByNormalizedKey.get("amount")!;
    return { table: `"er__${f.connectorEntityId}"`, ref: ref("w") };
  };

  it("sums 0.1 and 0.2 to exactly 0.3, and returns the decimals as written", async () => {
    f = await seedRecordEntity(db, "auth0|exact-sum", { amountScale: null });
    const ids = await writeAmounts(["0.1", 0.2]);

    expect(await readAmounts(ids)).toEqual(["0.1", "0.2"]);
    const { table, ref } = await amountColumn();
    const [row] = await db.execute<{ total: string }>(
      sql.raw(`SELECT SUM(${ref})::text AS total FROM ${table} w`)
    );
    expect(row.total).toBe("0.3");
  });

  it("keeps digits a float can't hold", async () => {
    f = await seedRecordEntity(db, "auth0|exact-digits", { amountScale: null });
    const ids = await writeAmounts(["12345678901234567890.123456789012"]);
    expect(await readAmounts(ids)).toEqual([
      "12345678901234567890.123456789012",
    ]);
  });

  it("rounds half-even to the column's decimal places", async () => {
    f = await seedRecordEntity(db, "auth0|exact-round", { amountScale: 2 });
    const ids = await writeAmounts(["12.345", "12.355", "$1,234.5", 1.005]);
    expect(await readAmounts(ids)).toEqual([
      "12.34",
      "12.36",
      "1234.50",
      "1.00",
    ]);
  });

  it("re-rounds stored values from their source when the decimal places change", async () => {
    f = await seedRecordEntity(db, "auth0|exact-rescale", { amountScale: 2 });
    const ids = await writeAmounts(["2.5", "3.5", "12.345"]);
    expect(await readAmounts(ids)).toEqual(["2.50", "3.50", "12.34"]);

    const [mapping] = await db
      .select()
      .from(schema.fieldMappings)
      .where(eq(schema.fieldMappings.normalizedKey, "amount"));
    await db
      .update(schema.columnDefinitions)
      .set({ scale: 0 })
      .where(eq(schema.columnDefinitions.id, mapping.columnDefinitionId));
    await revalidationProcessor({
      data: {
        jobId: generateId(),
        type: "revalidation",
        connectorEntityId: f.connectorEntityId,
      },
      updateProgress: async () => undefined,
    } as never);

    // Half-even from the source: 2.5 → 2, 3.5 → 4, 12.345 → 12.
    expect(await readAmounts(ids)).toEqual(["2", "4", "12"]);
  });
});
