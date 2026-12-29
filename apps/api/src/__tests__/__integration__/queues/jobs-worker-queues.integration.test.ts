/**
 * The jobs worker on a named queue, against the real DB and Redis (#1459).
 *
 * Bulk work moved to its own `bulk-jobs` queue and worker. Two things must
 * hold for that to be safe across a deploy:
 *
 * - `createJobsWorker` consumes the queue it is given, so the bulk worker
 *   takes jobs from `bulk-jobs`, not from `async-jobs`.
 * - A worker runs any job type it finds on its queue. A bulk job queued on
 *   `async-jobs` before the deploy (or by an older task mid-rollout) is
 *   drained by the pipeline worker rather than stranded.
 *
 * Each case runs its worker on a queue of its own, so it never consumes the
 * dev stack's queues on a shared Redis.
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  afterAll,
  jest,
} from "@jest/globals";
import { Queue } from "bullmq";
import type { Worker } from "bullmq";
import { drizzle } from "drizzle-orm/postgres-js";
import { eq } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { connectionOpts, uniqueQueueName } from "./queue.util.js";

const { generateId, seedUserAndOrg, teardownOrg } =
  await import("../utils/application.util.js");
const { JobsService } = await import("../../../services/jobs.service.js");
const { createJobsWorker } = await import("../../../queues/jobs.worker.js");
const { closeJobsQueue } = await import("../../../queues/jobs.queue.js");
const { closeRedis } = await import("../../../utils/redis.util.js");

const AUTH0_ID = "auth0|ci-test-user";

describe("jobs worker on a named queue (#1459)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let organizationId!: string;
  let queue: Queue | null = null;
  let worker: Worker | null = null;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db);
    ({ organizationId } = await seedUserAndOrg(db, AUTH0_ID));
  });

  afterEach(async () => {
    if (worker) await worker.close();
    worker = null;
    if (queue) {
      await queue.obliterate({ force: true });
      await queue.close();
    }
    queue = null;
    await connection.end();
  });

  afterAll(async () => {
    await closeJobsQueue();
    await closeRedis();
  });

  async function seedPendingJob(type: "bulk_geocode" | "system_check") {
    const id = generateId();
    const now = Date.now();
    await db.insert(schema.jobs).values({
      id,
      organizationId,
      type,
      status: "pending",
      progress: 0,
      metadata: {},
      lockScopes: [],
      result: null,
      error: null,
      startedAt: null,
      completedAt: null,
      bullJobId: id,
      attempts: 0,
      maxAttempts: 1,
      lostExecutions: 0,
      waitingReason: null,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    const [row] = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.id, id));
    return row!;
  }

  async function waitForStatus(id: string, status: string, timeoutMs = 15_000) {
    const until = Date.now() + timeoutMs;
    while (Date.now() < until) {
      const [r] = await db
        .select({ status: schema.jobs.status })
        .from(schema.jobs)
        .where(eq(schema.jobs.id, id));
      if (r?.status === status) return;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    throw new Error(`job ${id} never reached ${status}`);
  }

  it("consumes the queue it is given", async () => {
    const queueName = uniqueQueueName("bulk-jobs-test");
    queue = new Queue(queueName, { connection: connectionOpts });
    const processor = jest.fn(async () => ({ ok: true }));
    worker = createJobsWorker(
      { system_check: processor },
      { queueName, concurrency: 1 }
    );

    const row = await seedPendingJob("system_check");
    await queue.add(row.type, JobsService.queuePayload(row), {
      jobId: row.id,
      attempts: 1,
    });

    await waitForStatus(row.id, "completed");
    expect(processor).toHaveBeenCalledTimes(1);
  });

  it("drains a bulk job left on the pipeline queue by an earlier deploy", async () => {
    const queueName = uniqueQueueName("async-jobs-test");
    queue = new Queue(queueName, { connection: connectionOpts });
    // An empty geocode batch, which the worker records as `completed`.
    const processor = jest.fn(async () => ({
      recordsProcessed: 0,
      recordsFailed: 0,
      recordsSucceeded: 0,
    }));
    worker = createJobsWorker(
      { bulk_geocode: processor },
      { queueName, concurrency: 2 }
    );

    // Queued the pre-split way: a bulk-class type on the pipeline queue.
    const row = await seedPendingJob("bulk_geocode");
    await queue.add(row.type, JobsService.queuePayload(row), {
      jobId: row.id,
      attempts: 1,
    });

    await waitForStatus(row.id, "completed");
    expect(processor).toHaveBeenCalledTimes(1);
  });
});
