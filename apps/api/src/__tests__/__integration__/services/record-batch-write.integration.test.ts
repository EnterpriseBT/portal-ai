import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
  jest,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { inArray, sql } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import { Repository } from "../../../db/repositories/base.repository.js";
import { wideTableRepo } from "../../../db/repositories/wide-table.repository.js";
import { RecordBatchWriteService } from "../../../services/record-batch-write.service.js";
import { EntityRecordCountCache } from "../../../services/entity-record-count.cache.js";
import { generateId, teardownOrg } from "../utils/application.util.js";
import {
  seedRecordEntity,
  type RecordEntityFixture,
} from "../utils/record-entity-fixture.util.js";

// #1304: the batched record writer the single-row PATCH and DELETE share
// with bulk actions.

const { entityRecords } = schema;

describe("RecordBatchWriteService (#1304)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let f: RecordEntityFixture;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  const records = (ids: string[]) =>
    db.select().from(entityRecords).where(inArray(entityRecords.id, ids));
  const wide = (ids: string[]) =>
    wideTableRepo.selectByEntityRecordIds(
      f.connectorEntityId,
      ids,
      db as unknown as DbClient
    );

  describe("patchMany", () => {
    it("merges each patch, stores its validity and writes the wide rows", async () => {
      f = await seedRecordEntity(db, "auth0|batch-patch");
      const ids = await f.insertRecords([
        { data: { label: "A", region: "NA" } },
        { data: { label: "B", region: "NA" } },
      ]);
      const invalidate = jest.spyOn(EntityRecordCountCache, "invalidate");

      const out = await Repository.transaction((tx) =>
        RecordBatchWriteService.patchMany(tx, {
          connectorEntityId: f.connectorEntityId,
          patches: [
            { recordId: ids[0], patch: { data: { region: "EMEA" } } },
            // Clearing the required label: saved, marked invalid.
            {
              recordId: ids[1],
              patch: { data: { label: "", region: "EMEA" } },
            },
          ],
          userId: f.userId,
        })
      );

      expect(out.updated.sort()).toEqual([...ids].sort());
      expect(out.invalid).toEqual([ids[1]]);
      expect(out.missing).toEqual([]);
      const byId = new Map((await records(ids)).map((r) => [r.id, r]));
      expect(byId.get(ids[0])).toMatchObject({
        data: { label: "A", region: "EMEA" },
        isValid: true,
        updatedBy: f.userId,
      });
      expect(byId.get(ids[1])).toMatchObject({
        data: { label: "", region: "EMEA" },
        isValid: false,
        validationErrors: [expect.objectContaining({ field: "label" })],
      });
      const rows = await wide(ids);
      expect(rows).toHaveLength(2);
      for (const row of rows) {
        expect(Object.values(row)).toContain("EMEA");
      }
      expect(
        rows.find((r) => r["entity_record_id"] === ids[1])?.["is_valid"]
      ).toBe(false);
      // The caller invalidates after its commit (#1232), as for deletes.
      expect(invalidate).not.toHaveBeenCalled();
    });

    it("lists a record that's gone, deleted or on another entity as missing", async () => {
      f = await seedRecordEntity(db, "auth0|batch-missing");
      const other = await seedRecordEntity(db, "auth0|batch-missing-2");
      const [live, gone] = await f.insertRecords([
        { data: { label: "A" } },
        { data: { label: "B" } },
      ]);
      const [foreign] = await other.insertRecords([{ data: { label: "C" } }]);
      await Repository.transaction((tx) =>
        RecordBatchWriteService.deleteMany(tx, {
          connectorEntityId: f.connectorEntityId,
          recordIds: [gone],
          userId: f.userId,
        })
      );
      const nope = generateId();

      const out = await Repository.transaction((tx) =>
        RecordBatchWriteService.patchMany(tx, {
          connectorEntityId: f.connectorEntityId,
          patches: [live, gone, foreign, nope].map((recordId) => ({
            recordId,
            patch: { data: { region: "APAC" } },
          })),
          userId: f.userId,
        })
      );
      expect(out.updated).toEqual([live]);
      expect(out.missing.sort()).toEqual([gone, foreign, nope].sort());
      const [foreignRow] = await records([foreign]);
      expect(foreignRow.data).toEqual({ label: "C" });
    });

    it("writes nothing and invalidates nothing for an empty batch", async () => {
      f = await seedRecordEntity(db, "auth0|batch-empty");
      const invalidate = jest.spyOn(EntityRecordCountCache, "invalidate");
      const out = await Repository.transaction((tx) =>
        RecordBatchWriteService.patchMany(tx, {
          connectorEntityId: f.connectorEntityId,
          patches: [],
          userId: f.userId,
        })
      );
      expect(out).toEqual({ updated: [], invalid: [], missing: [] });
      expect(invalidate).not.toHaveBeenCalled();
    });
  });

  describe("deleteMany", () => {
    it("soft-deletes the records and marks their wide rows with one stamp", async () => {
      f = await seedRecordEntity(db, "auth0|batch-delete");
      const ids = await f.insertRecords([
        { data: { label: "A" } },
        { data: { label: "B" } },
        { data: { label: "keep" } },
      ]);
      const nope = generateId();
      const out = await Repository.transaction((tx) =>
        RecordBatchWriteService.deleteMany(tx, {
          connectorEntityId: f.connectorEntityId,
          recordIds: [ids[0], ids[1], nope],
          userId: f.userId,
        })
      );
      expect(out.deleted.sort()).toEqual([ids[0], ids[1]].sort());
      expect(out.missing).toEqual([nope]);

      const byId = new Map((await records(ids)).map((r) => [r.id, r]));
      const stamp = byId.get(ids[0])!.deleted;
      expect(stamp).not.toBeNull();
      expect(byId.get(ids[1])!.deleted).toBe(stamp);
      expect(byId.get(ids[0])!.deletedBy).toBe(f.userId);
      expect(byId.get(ids[2])!.deleted).toBeNull();
      // The wide rows carry the record's stamp; the kept one has none.
      const stamps = (await db.execute(
        sql`SELECT "entity_record_id" AS id, "deleted" FROM ${sql.raw(`"${wideTableRepo.tableName(f.connectorEntityId)}"`)} WHERE "entity_record_id" IN (${sql.join(
          ids.map((id) => sql`${id}`),
          sql`, `
        )})`
      )) as unknown as Array<{ id: string; deleted: string | number | null }>;
      const wideStamp = new Map(stamps.map((r) => [r.id, r.deleted]));
      expect(Number(wideStamp.get(ids[0]))).toBe(stamp);
      expect(Number(wideStamp.get(ids[1]))).toBe(stamp);
      expect(wideStamp.get(ids[2])).toBeNull();
    });

    it("leaves a record on another entity alone", async () => {
      f = await seedRecordEntity(db, "auth0|batch-delete-foreign");
      const other = await seedRecordEntity(db, "auth0|batch-delete-foreign-2");
      const [foreign] = await other.insertRecords([{ data: { label: "C" } }]);
      const out = await Repository.transaction((tx) =>
        RecordBatchWriteService.deleteMany(tx, {
          connectorEntityId: f.connectorEntityId,
          recordIds: [foreign],
          userId: f.userId,
        })
      );
      expect(out).toEqual({ deleted: [], missing: [foreign] });
      const [row] = await records([foreign]);
      expect(row.deleted).toBeNull();
    });
  });
});
