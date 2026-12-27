import {
  describe,
  it,
  expect,
  beforeAll,
  afterEach,
  afterAll,
} from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import { sql } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import {
  BULK_TRANSFORM_STAGING_SCHEMA,
  stagingTableName,
} from "../../../services/bulk-transform.service.js";
import { bulkTransformStagingSweepProcessor } from "../../../queues/processors/bulk-transform-staging-sweep.processor.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

// #1417: the hourly sweep drops a whole-source transform's staging table once
// nothing will read it: its job is terminal, or gone. A live job's is kept.

describe("bulk-transform staging sweep (#1417)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  const tables: string[] = [];

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 1 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    for (const t of tables.splice(0)) {
      await db.execute(
        sql.raw(
          `DROP TABLE IF EXISTS "${BULK_TRANSFORM_STAGING_SCHEMA}"."${t}"`
        )
      );
    }
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  const stage = async (table: string) => {
    tables.push(table);
    await db.execute(
      sql.raw(
        `CREATE UNLOGGED TABLE "${BULK_TRANSFORM_STAGING_SCHEMA}"."${table}" (x int)`
      )
    );
  };

  const exists = async (table: string) =>
    (
      (await db.execute(
        sql.raw(
          `SELECT to_regclass('"${BULK_TRANSFORM_STAGING_SCHEMA}"."${table}"') IS NOT NULL AS present`
        )
      )) as unknown as Array<{ present: boolean }>
    )[0].present;

  const job = async (
    organizationId: string,
    userId: string,
    status: string
  ) => {
    const id = generateId();
    await db.insert(schema.jobs).values({
      id,
      organizationId,
      type: "bulk_transform",
      status,
      progress: 0,
      metadata: {},
      attempts: 0,
      maxAttempts: 3,
      lockScopes: [],
      created: Date.now(),
      createdBy: userId,
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    await stage(stagingTableName(id));
    return stagingTableName(id);
  };

  it("drops tables whose job ended and keeps a live job's", async () => {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|bt-staging-sweep"
    );
    const active = await job(organizationId, userId, "active");
    const pending = await job(organizationId, userId, "pending");
    const completed = await job(organizationId, userId, "completed");
    const failed = await job(organizationId, userId, "failed");
    const cancelled = await job(organizationId, userId, "cancelled");

    const summary = await bulkTransformStagingSweepProcessor();

    expect(summary).toMatchObject({ scanned: 5, dropped: 3, failed: 0 });
    expect(await exists(active)).toBe(true);
    expect(await exists(pending)).toBe(true);
    expect(await exists(completed)).toBe(false);
    expect(await exists(failed)).toBe(false);
    expect(await exists(cancelled)).toBe(false);
  });

  it("treats a job's match and unmatched tables as its own (#1441)", async () => {
    const { userId, organizationId } = await seedUserAndOrg(
      db,
      "auth0|bt-staging-sweep-match"
    );
    const active = await job(organizationId, userId, "active");
    const completed = await job(organizationId, userId, "completed");
    for (const t of [active, completed]) {
      await stage(`${t}_m0_0a1b2c3d`);
      await stage(`${t}_u0_0a1b2c3d`);
    }

    const summary = await bulkTransformStagingSweepProcessor();

    expect(summary).toMatchObject({ scanned: 6, dropped: 3, failed: 0 });
    expect(await exists(`${active}_m0_0a1b2c3d`)).toBe(true);
    expect(await exists(`${active}_u0_0a1b2c3d`)).toBe(true);
    expect(await exists(`${completed}_m0_0a1b2c3d`)).toBe(false);
    expect(await exists(`${completed}_u0_0a1b2c3d`)).toBe(false);
  });

  it("drops a table whose job row is gone", async () => {
    const orphan = stagingTableName(generateId());
    await stage(orphan);

    const summary = await bulkTransformStagingSweepProcessor();

    expect(summary).toMatchObject({ scanned: 1, dropped: 1 });
    expect(await exists(orphan)).toBe(false);
  });

  it("does nothing with an empty schema", async () => {
    expect(await bulkTransformStagingSweepProcessor()).toEqual({
      scanned: 0,
      dropped: 0,
      failed: 0,
    });
  });
});
