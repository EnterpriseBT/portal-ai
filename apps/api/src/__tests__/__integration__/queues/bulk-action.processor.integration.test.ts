/**
 * #1304: the `bulk_action` processor applies an action to a selection batch
 * by batch, saving a checkpoint after each so a retry resumes exactly, and
 * `BulkActionService.start` authorizes, counts and enqueues it.
 */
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
import { and, eq, isNull } from "drizzle-orm";
import postgres from "postgres";

import { classifyBatchOutcome } from "@portalai/core/models";
import type {
  BulkActionMetadata,
  BulkActionResult,
} from "@portalai/core/models";

import * as schema from "../../../db/schema/index.js";
import { ApiCode } from "../../../constants/api-codes.constants.js";
import { bulkActionProcessor } from "../../../queues/processors/bulk-action.processor.js";
import { BulkActionService } from "../../../services/bulk-action/bulk-action.service.js";
import { JobsService } from "../../../services/jobs.service.js";
import { JobEventsService } from "../../../services/job-events.service.js";
import type { PermissionContext } from "../../../services/permission.service.js";
import { teardownOrg } from "../utils/application.util.js";
import {
  addOrgMember,
  seedRecordEntity,
  type RecordEntityFixture,
} from "../utils/record-entity-fixture.util.js";

describe("bulk_action processor (#1304)", () => {
  let connection: ReturnType<typeof postgres>;
  let db: ReturnType<typeof drizzle>;
  let f: RecordEntityFixture;
  let owner: PermissionContext;

  beforeAll(() => {
    connection = postgres(process.env.DATABASE_URL as string, { max: 2 });
    db = drizzle(connection, { schema });
  });
  afterEach(async () => {
    jest.restoreAllMocks();
    await new Promise((r) => setTimeout(r, 150));
    await teardownOrg(db);
  });
  afterAll(async () => {
    await connection.end();
  });

  async function seed(sub: string) {
    f = await seedRecordEntity(db, sub);
    owner = {
      userId: f.userId,
      organizationId: f.organizationId,
      roles: ["owner"],
    };
  }

  const recordMeta = (
    over: Partial<BulkActionMetadata> = {}
  ): BulkActionMetadata => ({
    actionId: "entity_record.delete",
    target: { kind: "entity_record", connectorEntityId: f.connectorEntityId },
    selection: { kind: "filter" },
    input: {},
    organizationId: f.organizationId,
    userId: f.userId,
    portalId: null,
    expectedRows: 0,
    fenceCreatedAt: Date.now(),
    ...over,
  });

  /** A job row (not queued) and a runner that drives the processor on it. */
  async function job(meta: BulkActionMetadata) {
    const row = await JobsService.insertRow(f.userId, {
      type: "bulk_action",
      organizationId: f.organizationId,
      metadata: meta as unknown as Record<string, unknown>,
    });
    const progress: number[] = [];
    const run = () =>
      bulkActionProcessor({
        id: row.id,
        data: { jobId: row.id, type: "bulk_action", ...meta },
        updateProgress: async (p: number) => {
          progress.push(p);
        },
      } as never) as Promise<BulkActionResult>;
    return { id: row.id, run, progress };
  }

  const liveCount = async () =>
    (
      await db
        .select({ id: schema.entityRecords.id })
        .from(schema.entityRecords)
        .where(
          and(
            eq(schema.entityRecords.connectorEntityId, f.connectorEntityId),
            isNull(schema.entityRecords.deleted)
          )
        )
    ).length;
  const storedResult = async (id: string) =>
    (await JobsService.findById(id)).result as BulkActionResult | null;
  const seedRows = (n: number, created?: number) =>
    f.insertRecords(
      Array.from({ length: n }, (_, i) => ({
        data: { label: `R${i}` },
        ...(created !== undefined ? { created } : {}),
      }))
    );

  it("deletes every matching record in batches, reporting progress and exact totals", async () => {
    await seed("auth0|bulk-proc-delete");
    await seedRows(2_500, Date.now() - 1_000);
    const j = await job(recordMeta({ expectedRows: 2_500 }));
    const result = await j.run();
    expect(result).toMatchObject({
      recordsProcessed: 2_500,
      recordsSucceeded: 2_500,
      recordsSkipped: 0,
      recordsInvalid: 0,
      cursor: null,
      complete: true,
    });
    expect(j.progress).toEqual([40, 80, 99]);
    expect(await liveCount()).toBe(0);
    expect(await storedResult(j.id)).toMatchObject({ complete: true });
  });

  it("leaves records created after the start alone", async () => {
    await seed("auth0|bulk-proc-fence");
    const fence = Date.now() - 5_000;
    await seedRows(3, fence - 10);
    await seedRows(2, fence + 10);
    const j = await job(recordMeta({ expectedRows: 3, fenceCreatedAt: fence }));
    expect((await j.run()).recordsSucceeded).toBe(3);
    expect(await liveCount()).toBe(2);
  });

  it("edit counts the records saved invalid", async () => {
    await seed("auth0|bulk-proc-edit");
    await seedRows(4);
    const j = await job(
      recordMeta({
        actionId: "entity_record.edit",
        input: { data: { label: "" } },
        expectedRows: 4,
      })
    );
    expect(await j.run()).toMatchObject({
      recordsSucceeded: 4,
      recordsInvalid: 4,
    });
  });

  it("an actor who loses access mid-job has the rest skipped, nothing more written", async () => {
    await seed("auth0|bulk-proc-revoked");
    await seedRows(1_500);
    const real = JobsService.updateResult.bind(JobsService);
    let calls = 0;
    jest
      .spyOn(JobsService, "updateResult")
      .mockImplementation(async (...args) => {
        await real(...args);
        if (++calls === 1) {
          await db
            .delete(schema.userRole)
            .where(eq(schema.userRole.userId, f.userId));
          await db
            .delete(schema.organizationUsers)
            .where(eq(schema.organizationUsers.userId, f.userId));
        }
      });
    const j = await job(recordMeta({ expectedRows: 1_500 }));
    const result = await j.run();
    expect(result.recordsSucceeded).toBe(1_000);
    expect(result.recordsSkipped).toBe(500);
    expect(result.skippedByReason).toHaveLength(1);
    expect(result.skippedByReason[0].sampleIds).toHaveLength(50);
    expect(await liveCount()).toBe(500);
  });

  it("a batch that throws rolls back; the retry resumes from the checkpoint with exact totals", async () => {
    await seed("auth0|bulk-proc-resume");
    await seedRows(1_500);
    const real = JobsService.updateResult.bind(JobsService);
    let calls = 0;
    const spy = jest
      .spyOn(JobsService, "updateResult")
      .mockImplementation(async (...args) => {
        if (++calls === 2) throw new Error("connection lost");
        await real(...args);
      });
    const j = await job(recordMeta({ expectedRows: 1_500 }));
    await expect(j.run()).rejects.toThrow("connection lost");
    expect(await storedResult(j.id)).toMatchObject({
      recordsProcessed: 1_000,
      recordsSucceeded: 1_000,
      complete: false,
    });
    // The failed batch's deletes rolled back with its checkpoint.
    expect(await liveCount()).toBe(500);
    // Code review: the attempt's committed deletions are audited.
    await new Promise((r) => setTimeout(r, 150));
    const interrupted = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "data.bulk_delete"));
    expect(interrupted.map((e) => e.metadata)).toEqual([
      expect.objectContaining({
        jobId: j.id,
        outcome: "interrupted",
        succeeded: 1_000,
      }),
    ]);

    spy.mockRestore();
    expect(await j.run()).toMatchObject({
      recordsProcessed: 1_500,
      recordsSucceeded: 1_500,
      complete: true,
    });
    expect(await liveCount()).toBe(0);
  });

  it("a second pass of the same job waits for the first, then does nothing more", async () => {
    await seed("auth0|bulk-proc-second-pass");
    await seedRows(1_200);
    const j = await job(recordMeta({ expectedRows: 1_200 }));
    const [a, b] = await Promise.all([j.run(), j.run()]);
    expect(a).toEqual(b);
    expect(a).toMatchObject({ recordsProcessed: 1_200, complete: true });
  }, 30_000);

  it("a cancel stops it between batches and keeps its checkpoint", async () => {
    await seed("auth0|bulk-proc-cancel");
    await seedRows(1_500);
    const j = await job(recordMeta({ expectedRows: 1_500 }));
    // Cancel once the first batch has committed (its progress event).
    jest
      .spyOn(JobEventsService, "publishCustomEvent")
      .mockImplementation(async () => {
        await db
          .update(schema.jobs)
          .set({ status: "cancelled" })
          .where(eq(schema.jobs.id, j.id));
      });
    const result = await j.run();
    expect(result).toMatchObject({ recordsProcessed: 1_000, complete: false });
    expect(await liveCount()).toBe(500);
    expect((await JobsService.findById(j.id)).status).toBe("cancelled");
    // Code review: the 1,000 deletions it committed are audited.
    await new Promise((r) => setTimeout(r, 150));
    const entries = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "data.bulk_delete"));
    expect(entries).toHaveLength(1);
    expect(entries[0].metadata).toMatchObject({
      jobId: j.id,
      outcome: "cancelled",
      succeeded: 1_000,
    });
  });

  it("writes one audit entry for a record action", async () => {
    await seed("auth0|bulk-proc-audit");
    await seedRows(1_100);
    const j = await job(recordMeta({ expectedRows: 1_100 }));
    await j.run();
    await new Promise((r) => setTimeout(r, 150));
    const entries = await db
      .select()
      .from(schema.auditLog)
      .where(eq(schema.auditLog.action, "data.bulk_delete"));
    expect(entries).toHaveLength(1);
    expect(entries[0]).toMatchObject({
      targetId: f.connectorEntityId,
      metadata: expect.objectContaining({
        jobId: j.id,
        outcome: "completed",
        succeeded: 1_100,
      }),
    });
  });

  it("a seat job goes row by row through each row's own method", async () => {
    await seed("auth0|bulk-proc-seat");
    const a = await addOrgMember(db, f.organizationId);
    const b = await addOrgMember(db, f.organizationId);
    const j = await job(
      recordMeta({
        actionId: "member.remove",
        target: { kind: "member" },
        selection: { kind: "ids", ids: [a, b, f.userId] },
        expectedRows: 3,
      })
    );
    const result = await j.run();
    // The caller can't remove themselves as the org's only owner: skipped.
    expect(result).toMatchObject({
      recordsProcessed: 3,
      recordsSucceeded: 2,
      recordsSkipped: 1,
      complete: true,
    });
    expect(j.progress).toEqual([33, 67, 99]);
  });

  it("a job whose every row was skipped still completes", async () => {
    const allSkipped = {
      recordsProcessed: 3,
      recordsSucceeded: 0,
      recordsFailed: 0,
      recordsSkipped: 3,
    };
    expect(classifyBatchOutcome(allSkipped)).toBe("completed");
  });

  describe("BulkActionService.start", () => {
    it("counts and enqueues a record action, refusing a second while the first holds the entity", async () => {
      await seed("auth0|bulk-start-records");
      await seedRows(3);
      const body = {
        actionId: "entity_record.delete" as const,
        target: {
          kind: "entity_record" as const,
          connectorEntityId: f.connectorEntityId,
        },
        selection: { kind: "filter" as const },
        input: {},
      };
      const started = await BulkActionService.start(owner, body, {
        portalId: null,
      });
      expect(started.expectedRows).toBe(3);
      const row = await JobsService.findById(started.jobId);
      expect(row.type).toBe("bulk_action");
      expect(row.metadata).toMatchObject({ expectedRows: 3, userId: f.userId });
      await expect(
        BulkActionService.start(owner, body, { portalId: null })
      ).rejects.toMatchObject({
        status: 409,
        code: ApiCode.ENTITY_LOCKED_BY_JOB,
      });
    });

    it("starts a seat action without locking anything", async () => {
      await seed("auth0|bulk-start-seats");
      const a = await addOrgMember(db, f.organizationId);
      const started = await BulkActionService.start(
        owner,
        {
          actionId: "member.remove",
          target: { kind: "member" },
          selection: { kind: "ids", ids: [a] },
          input: {},
        },
        { portalId: null }
      );
      expect(started.expectedRows).toBe(1);
      expect((await JobsService.findById(started.jobId)).lockScopes).toEqual(
        []
      );
    });

    it("refuses invalid input before anything else", async () => {
      await seed("auth0|bulk-start-invalid");
      await expect(
        BulkActionService.start(
          owner,
          {
            actionId: "member.add_role",
            target: { kind: "member" },
            selection: { kind: "ids", ids: ["x"] },
            input: {},
          },
          { portalId: null }
        )
      ).rejects.toMatchObject({
        status: 400,
        code: ApiCode.BULK_ACTION_INVALID_PAYLOAD,
      });
    });
  });
});
