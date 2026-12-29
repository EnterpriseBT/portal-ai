/**
 * The per-organization job cap, against the real DB and Redis (#1459).
 *
 * `JobEventsService.activateWithinOrgCap` is the one place a job becomes
 * `active`. Under a transaction-scoped advisory lock per organization and
 * cap key, it counts the organization's running jobs under the job's cap
 * key and either starts the job or marks it waiting. The worker sends a job
 * that isn't admitted back to BullMQ's delayed set, which must not spend a
 * retry attempt.
 *
 * `jobs.organization_id` has no foreign key, so each case uses organization
 * ids of its own and deletes its rows afterwards. Workers run on queues
 * named for the case, so they never consume a dev stack's queues.
 */

// The worker re-checks a deferred job after JOB_ORG_DEFER_MS; short here so
// the worker case doesn't sleep. Set before `environment` is first imported.
process.env.JOB_ORG_DEFER_MS = "200";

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
import { eq, inArray } from "drizzle-orm";
import postgres from "postgres";

import * as schema from "../../../db/schema/index.js";
import { connectionOpts, uniqueQueueName } from "./queue.util.js";

const { generateId } = await import("../utils/application.util.js");
const { JobEventsService } =
  await import("../../../services/job-events.service.js");
const { JobsService } = await import("../../../services/jobs.service.js");
const { createJobsWorker } = await import("../../../queues/jobs.worker.js");
const { closeJobsQueue } = await import("../../../queues/jobs.queue.js");
const { closeRedis } = await import("../../../utils/redis.util.js");

type JobType = (typeof schema.jobs.$inferSelect)["type"];
type JobStatus = (typeof schema.jobs.$inferSelect)["status"];

const OPENING_PATCH = { progress: 0, error: null, attempts: 1 };

/** An empty geocode batch, which the worker records as `completed`. */
const EMPTY_BATCH = {
  recordsProcessed: 0,
  recordsFailed: 0,
  recordsSucceeded: 0,
};

describe("per-organization job cap (#1459)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: ReturnType<typeof drizzle>;
  let orgA!: string;
  let orgB!: string;
  const queues: Queue[] = [];
  const workers: Worker[] = [];

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) throw new Error("DATABASE_URL not set");
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    orgA = `org-cap-a-${generateId()}`;
    orgB = `org-cap-b-${generateId()}`;
  });

  afterEach(async () => {
    for (const worker of workers.splice(0)) await worker.close();
    for (const queue of queues.splice(0)) {
      await queue.obliterate({ force: true });
      await queue.close();
    }
    await db
      .delete(schema.jobs)
      .where(inArray(schema.jobs.organizationId, [orgA, orgB]));
    await connection.end();
  });

  afterAll(async () => {
    await closeJobsQueue();
    await closeRedis();
  });

  async function seedJob(
    organizationId: string,
    type: JobType,
    status: JobStatus = "pending"
  ) {
    const id = generateId();
    const now = Date.now();
    await db.insert(schema.jobs).values({
      id,
      organizationId,
      type,
      status,
      progress: 0,
      metadata: {},
      lockScopes: [],
      result: null,
      error: null,
      startedAt: status === "active" ? now : null,
      completedAt: null,
      bullJobId: id,
      attempts: status === "active" ? 1 : 0,
      maxAttempts: 3,
      lostExecutions: 0,
      waitingReason: null,
      created: now,
      createdBy: "SYSTEM_TEST",
      updated: null,
      updatedBy: null,
      deleted: null,
      deletedBy: null,
    } as never);
    return id;
  }

  const jobRow = async (id: string) => {
    const [row] = await db
      .select()
      .from(schema.jobs)
      .where(eq(schema.jobs.id, id));
    return row!;
  };

  const activate = (id: string) =>
    JobEventsService.activateWithinOrgCap(id, OPENING_PATCH);

  describe("JobEventsService.activateWithinOrgCap", () => {
    it("starts a job under the cap: active, startedAt stamped, no waiting reason", async () => {
      const id = await seedJob(orgA, "bulk_geocode");

      await expect(activate(id)).resolves.toBe("started");

      const row = await jobRow(id);
      expect(row.status).toBe("active");
      expect(row.startedAt).not.toBeNull();
      expect(row.waitingReason).toBeNull();
      expect(row.attempts).toBe(1);
    });

    it("announces the started attempt's count on the job's event stream", async () => {
      const id = await seedJob(orgA, "bulk_geocode");
      const events: Record<string, unknown>[] = [];
      const stop = await JobEventsService.subscribeReady(id, (e) =>
        events.push(e as never)
      );
      try {
        await expect(activate(id)).resolves.toBe("started");
        await new Promise((r) => setTimeout(r, 200));
      } finally {
        stop();
      }

      expect(events).toEqual([
        expect.objectContaining({ status: "active", attempts: 1 }),
      ]);
    });

    it("leaves a job at the cap pending, marked org_limit once", async () => {
      await seedJob(orgA, "bulk_transform", "active");
      const id = await seedJob(orgA, "bulk_geocode");

      await expect(activate(id)).resolves.toBe("waiting");
      const first = await jobRow(id);
      expect(first.status).toBe("pending");
      expect(first.startedAt).toBeNull();
      expect(first.waitingReason).toBe("org_limit");
      expect(first.updated).not.toBeNull();

      // A later deferral writes nothing, so a waiting job costs no churn.
      await new Promise((resolve) => setTimeout(resolve, 5));
      await expect(activate(id)).resolves.toBe("waiting");
      expect((await jobRow(id)).updated).toBe(first.updated);
    });

    it("doesn't count the job's own active row, so a re-delivery resumes", async () => {
      const id = await seedJob(orgA, "bulk_geocode", "active");

      await expect(activate(id)).resolves.toBe("started");
    });

    // #1459 code review: an organization can have more active rows than its
    // cap (a lowered cap, or rows started before the cap shipped). Each
    // re-delivery counted the others and was held back while its own row
    // stayed active, so none ever finished.
    it("resumes every re-delivered active row, even over the cap", async () => {
      const first = await seedJob(orgA, "bulk_geocode", "active");
      const second = await seedJob(orgA, "bulk_transform", "active");

      await expect(activate(first)).resolves.toBe("started");
      await expect(activate(second)).resolves.toBe("started");
      expect((await jobRow(first)).status).toBe("active");
      expect((await jobRow(second)).status).toBe("active");
    });

    // #1459 code review: a freed slot goes to the job that has waited
    // longest, not to whichever job a worker happened to pick up first.
    it("admits waiting jobs in creation order", async () => {
      const running = await seedJob(orgA, "bulk_transform", "active");
      const older = await seedJob(orgA, "bulk_geocode");
      await db
        .update(schema.jobs)
        .set({ created: Date.now() - 60_000 } as never)
        .where(eq(schema.jobs.id, older));
      await expect(activate(older)).resolves.toBe("waiting");

      // The running job finishes; a newer job is picked up before the
      // older one's re-check.
      await db
        .update(schema.jobs)
        .set({ status: "completed" } as never)
        .where(eq(schema.jobs.id, running));
      const newer = await seedJob(orgA, "bulk_action");
      await expect(
        JobEventsService.atOrgCap(orgA, "bulk_action", newer)
      ).resolves.toBe(true);
      await expect(activate(newer)).resolves.toBe("waiting");
      expect((await jobRow(newer)).waitingReason).toBe("org_limit");

      await expect(activate(older)).resolves.toBe("started");
      expect((await jobRow(older)).status).toBe("active");
    });

    it("doesn't wait behind an older job of another cap key or organization", async () => {
      for (const [org, type] of [
        [orgA, "connector_sync"],
        [orgB, "bulk_geocode"],
      ] as const) {
        const waiting = await seedJob(org, type);
        await db
          .update(schema.jobs)
          .set({
            created: Date.now() - 60_000,
            waitingReason: "org_limit",
          } as never)
          .where(eq(schema.jobs.id, waiting));
      }
      const id = await seedJob(orgA, "bulk_geocode");

      await expect(activate(id)).resolves.toBe("started");
    });

    // #1459 code review: the status read is outside the transaction, so a
    // job cancelled while it waited must not be written back to active.
    it.each(["cancelled", "failed", "completed"] as const)(
      "ends a %s job without starting it or marking it waiting",
      async (status) => {
        const id = await seedJob(orgA, "bulk_geocode", status);

        await expect(activate(id)).resolves.toBe("ended");
        const row = await jobRow(id);
        expect(row.status).toBe(status);
        expect(row.waitingReason).toBeNull();
      }
    );

    it("ends a waiting job cancelled before its re-check", async () => {
      await seedJob(orgA, "bulk_transform", "active");
      const id = await seedJob(orgA, "bulk_geocode");
      await expect(activate(id)).resolves.toBe("waiting");
      await db
        .update(schema.jobs)
        .set({ status: "cancelled" } as never)
        .where(eq(schema.jobs.id, id));

      await expect(activate(id)).resolves.toBe("ended");
      expect((await jobRow(id)).status).toBe("cancelled");
    });

    it("counts only the job's cap key", async () => {
      await seedJob(orgA, "bulk_transform", "active");
      const sync = await seedJob(orgA, "connector_sync");
      const query = await seedJob(orgA, "sql_query");

      // A running bulk transform holds back neither a sync nor a query.
      await expect(activate(sync)).resolves.toBe("started");
      await expect(activate(query)).resolves.toBe("started");
    });

    it("doesn't count another organization's running jobs", async () => {
      await seedJob(orgB, "bulk_transform", "active");
      const id = await seedJob(orgA, "bulk_geocode");

      await expect(activate(id)).resolves.toBe("started");
    });

    it("admits exactly one of two concurrent activations at a cap of 1", async () => {
      const first = await seedJob(orgA, "bulk_geocode");
      const second = await seedJob(orgA, "bulk_transform");

      const outcomes = await Promise.all([activate(first), activate(second)]);

      expect(outcomes.filter((o) => o === "started")).toHaveLength(1);
      const statuses = [
        (await jobRow(first)).status,
        (await jobRow(second)).status,
      ].sort();
      expect(statuses).toEqual(["active", "pending"]);
    });
  });

  // The agent's `queued` result: an unlocked read of the same count, so a
  // tool can say a job it just queued will wait.
  describe("JobEventsService.atOrgCap", () => {
    it("is true while the organization runs its cap of jobs under the job's cap key", async () => {
      const queued = await seedJob(orgA, "bulk_action");
      await expect(
        JobEventsService.atOrgCap(orgA, "bulk_action", queued)
      ).resolves.toBe(false);

      await seedJob(orgA, "bulk_geocode", "active");
      await expect(
        JobEventsService.atOrgCap(orgA, "bulk_action", queued)
      ).resolves.toBe(true);
      // Another cap key, and another organization, are unaffected.
      await expect(
        JobEventsService.atOrgCap(orgA, "sql_query", queued)
      ).resolves.toBe(false);
      await expect(
        JobEventsService.atOrgCap(orgB, "bulk_action", queued)
      ).resolves.toBe(false);
    });

    it("leaves the job itself out once a worker has started it", async () => {
      const id = await seedJob(orgA, "bulk_transform", "active");
      await expect(
        JobEventsService.atOrgCap(orgA, "bulk_transform", id)
      ).resolves.toBe(false);
    });
  });

  describe("workers", () => {
    async function enqueue(queue: Queue, id: string) {
      const row = await jobRow(id);
      await queue.add(row.type, JobsService.queuePayload(row), {
        jobId: id,
        attempts: 3,
      });
    }

    async function waitFor(
      id: string,
      done: (row: Awaited<ReturnType<typeof jobRow>>) => boolean,
      timeoutMs = 15_000
    ) {
      const until = Date.now() + timeoutMs;
      while (Date.now() < until) {
        const row = await jobRow(id);
        if (done(row)) return row;
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      throw new Error(`job ${id} never reached the expected state`);
    }

    it("runs one bulk job per organization while other organizations' and pipeline jobs run", async () => {
      const bulkQueue = new Queue(uniqueQueueName("bulk-cap"), {
        connection: connectionOpts,
      });
      const pipelineQueue = new Queue(uniqueQueueName("pipeline-cap"), {
        connection: connectionOpts,
      });
      queues.push(bulkQueue, pipelineQueue);

      // Org A's first bulk job holds its slot until released.
      let releaseFirst!: () => void;
      const firstHeld = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const a1 = await seedJob(orgA, "bulk_geocode");
      const a2 = await seedJob(orgA, "bulk_geocode");
      const b1 = await seedJob(orgB, "bulk_geocode");
      const aSync = await seedJob(orgA, "system_check");

      const geocode = jest.fn(async (job: { data: { jobId: string } }) => {
        if (job.data.jobId === a1) await firstHeld;
        return EMPTY_BATCH;
      });
      workers.push(
        createJobsWorker({ bulk_geocode: geocode } as never, {
          queueName: bulkQueue.name,
          concurrency: 2,
        }),
        createJobsWorker(
          { system_check: async () => ({ ok: true }) },
          { queueName: pipelineQueue.name, concurrency: 2 }
        )
      );

      await enqueue(bulkQueue, a1);
      await waitFor(a1, (row) => row.status === "active");
      await enqueue(bulkQueue, a2);
      await enqueue(bulkQueue, b1);
      await enqueue(pipelineQueue, aSync);

      // Org B's bulk job and org A's pipeline job run; org A's second bulk
      // job waits behind its first.
      await waitFor(b1, (row) => row.status === "completed");
      await waitFor(aSync, (row) => row.status === "completed");
      const waiting = await waitFor(a2, (row) => row.waitingReason !== null);
      expect(waiting.status).toBe("pending");
      expect(waiting.waitingReason).toBe("org_limit");

      releaseFirst();
      const done = await waitFor(a2, (row) => row.status === "completed");

      // Every deferral went back to the delayed set without spending an
      // attempt: the job ran on its first.
      expect(done.attempts).toBe(1);
      expect(done.waitingReason).toBeNull();
      expect(
        geocode.mock.calls.filter(([job]) => job.data.jobId === a2)
      ).toHaveLength(1);
    }, 30_000);

    it("drops a job cancelled while it waits, without running it", async () => {
      const bulkQueue = new Queue(uniqueQueueName("bulk-cap-cancel"), {
        connection: connectionOpts,
      });
      queues.push(bulkQueue);

      let releaseFirst!: () => void;
      const firstHeld = new Promise<void>((resolve) => {
        releaseFirst = resolve;
      });
      const a1 = await seedJob(orgA, "bulk_geocode");
      const a2 = await seedJob(orgA, "bulk_geocode");
      const geocode = jest.fn(async (job: { data: { jobId: string } }) => {
        if (job.data.jobId === a1) await firstHeld;
        return EMPTY_BATCH;
      });
      workers.push(
        createJobsWorker({ bulk_geocode: geocode } as never, {
          queueName: bulkQueue.name,
          concurrency: 2,
        })
      );

      await enqueue(bulkQueue, a1);
      await waitFor(a1, (row) => row.status === "active");
      await enqueue(bulkQueue, a2);
      await waitFor(a2, (row) => row.waitingReason !== null);

      // The user cancels the waiting job; its BullMQ entry stays delayed.
      await db
        .update(schema.jobs)
        .set({ status: "cancelled" } as never)
        .where(eq(schema.jobs.id, a2));
      releaseFirst();
      await waitFor(a1, (row) => row.status === "completed");

      // Its next re-check drops it, and nothing re-queues it.
      const until = Date.now() + 10_000;
      let state = await bulkQueue.getJobState(a2);
      while (state !== "completed" && Date.now() < until) {
        await new Promise((resolve) => setTimeout(resolve, 100));
        state = await bulkQueue.getJobState(a2);
      }
      expect(state).toBe("completed");
      expect((await jobRow(a2)).status).toBe("cancelled");
      expect(
        geocode.mock.calls.filter(([job]) => job.data.jobId === a2)
      ).toHaveLength(0);
    }, 30_000);
  });
});
