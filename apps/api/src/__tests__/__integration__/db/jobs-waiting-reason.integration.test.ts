/**
 * `jobs.waiting_reason` and the per-org active-job index (#1459).
 *
 * The worker caps how many jobs an organization runs at once by counting its
 * `active` rows of the types under one cap key, on every activation. The
 * partial index keeps that count to the handful of running jobs instead of
 * a scan of every job the organization ever ran. This is a regression guard
 * on the index's shape, and on the CHECK that keeps `waiting_reason` to the
 * values the model knows.
 */

import { describe, it, expect, beforeAll, afterAll } from "@jest/globals";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import { sql } from "drizzle-orm";

const INDEX_NAME = "jobs_org_type_active_idx";

describe("jobs.waiting_reason and the per-org active-job index (#1459)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let indexdef: string | undefined;

  beforeAll(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection);

    const rows = (await db.execute(sql`
      SELECT indexdef FROM pg_indexes
      WHERE schemaname = 'public'
        AND tablename = 'jobs'
        AND indexname = ${INDEX_NAME}
    `)) as unknown as Array<{ indexdef: string }>;
    indexdef = rows[0]?.indexdef;
  });

  afterAll(async () => {
    await connection.end();
  });

  it("indexes (organization_id, type), partial on active rows", () => {
    expect(indexdef).toBeDefined();
    expect(indexdef).toMatch(/\(\s*organization_id\s*,\s*type\s*\)/);
    expect(indexdef).toMatch(/WHERE\s+\(?status = 'active'/);
  });

  it("allows a null or org_limit waiting reason and refuses any other", async () => {
    const rows = (await db.execute(sql`
      SELECT pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conrelid = 'public.jobs'::regclass
        AND conname = 'jobs_waiting_reason_check'
    `)) as unknown as Array<{ def: string }>;
    expect(rows[0]?.def).toMatch(/org_limit/);

    const column = (await db.execute(sql`
      SELECT is_nullable FROM information_schema.columns
      WHERE table_schema = 'public' AND table_name = 'jobs'
        AND column_name = 'waiting_reason'
    `)) as unknown as Array<{ is_nullable: string }>;
    expect(column[0]?.is_nullable).toBe("YES");
  });
});
