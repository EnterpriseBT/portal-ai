import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import request from "supertest";
import { Request, Response, NextFunction } from "express";
import { drizzle } from "drizzle-orm/postgres-js";
import postgres from "postgres";
import * as schema from "../../../db/schema/index.js";
import type { DbClient } from "../../../db/repositories/base.repository.js";
import {
  generateId,
  seedUserAndOrg,
  teardownOrg,
} from "../utils/application.util.js";

const AUTH0_ID = "auth0|jobs-test-user";

jest.unstable_mockModule("../../../middleware/auth.middleware.js", () => ({
  jwtCheck: (req: Request, _res: Response, next: NextFunction) => {
    req.auth = { payload: { sub: AUTH0_ID } } as never;
    next();
  },
}));

jest.unstable_mockModule("../../../services/auth0.service.js", () => ({
  Auth0Service: {
    hasAccessToken: jest.fn(),
    getAccessToken: jest.fn(),
    getAuth0UserProfile: jest.fn(),
  },
}));

const { app } = await import("../../../app.js");

const { jobs } = schema;

// ── Helpers ────────────────────────────────────────────────────────

const now = Date.now();

function createJob(
  organizationId: string,
  overrides?: Partial<Record<string, unknown>>
) {
  return {
    id: generateId(),
    organizationId,
    type: "system_check",
    status: "pending",
    progress: 0,
    metadata: {},
    result: null,
    error: null,
    startedAt: null,
    completedAt: null,
    bullJobId: null,
    attempts: 0,
    maxAttempts: 3,
    created: now,
    createdBy: "SYSTEM_TEST",
    updated: null,
    updatedBy: null,
    deleted: null,
    deletedBy: null,
    ...overrides,
  };
}

describe("Jobs Router — GET /api/jobs", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });

    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    await connection.end();
  });

  it("should return an empty list when no jobs exist", async () => {
    await seedUserAndOrg(db as ReturnType<typeof drizzle>, AUTH0_ID);

    const res = await request(app)
      .get("/api/jobs")
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.payload.jobs).toEqual([]);
    expect(res.body.payload.total).toBe(0);
  });

  it("should filter by a single status", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );

    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([
        createJob(organizationId, { status: "pending" }),
        createJob(organizationId, { status: "completed" }),
      ] as never);

    const res = await request(app)
      .get("/api/jobs?status=completed")
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.jobs).toHaveLength(1);
    expect(res.body.payload.jobs[0].status).toBe("completed");
  });

  it("should filter by multiple statuses (comma-separated)", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );

    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([
        createJob(organizationId, { status: "pending" }),
        createJob(organizationId, { status: "completed" }),
        createJob(organizationId, { status: "failed" }),
      ] as never);

    const res = await request(app)
      .get("/api/jobs?status=completed,failed")
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.jobs).toHaveLength(2);
    const statuses = res.body.payload.jobs.map(
      (j: { status: string }) => j.status
    );
    expect(statuses).toContain("completed");
    expect(statuses).toContain("failed");
    expect(statuses).not.toContain("pending");
  });

  it("should filter by a single type", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );

    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([
        createJob(organizationId, { type: "system_check" }),
        createJob(organizationId, { type: "revalidation" }),
      ] as never);

    const res = await request(app)
      .get("/api/jobs?type=revalidation")
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.jobs).toHaveLength(1);
    expect(res.body.payload.jobs[0].type).toBe("revalidation");
  });

  it("should filter by multiple types (comma-separated)", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );

    await (db as ReturnType<typeof drizzle>).insert(jobs).values([
      createJob(organizationId, {
        type: "system_check",
        status: "completed",
      }),
      createJob(organizationId, { type: "revalidation", status: "pending" }),
    ] as never);

    const res = await request(app)
      .get("/api/jobs?type=system_check,revalidation")
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.jobs).toHaveLength(2);
    const types = res.body.payload.jobs.map((j: { type: string }) => j.type);
    expect(types).toContain("system_check");
    expect(types).toContain("revalidation");
  });

  it("should compose status and type filters", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );

    await (db as ReturnType<typeof drizzle>).insert(jobs).values([
      createJob(organizationId, {
        type: "system_check",
        status: "completed",
      }),
      createJob(organizationId, { type: "revalidation", status: "completed" }),
      createJob(organizationId, { type: "system_check", status: "failed" }),
    ] as never);

    const res = await request(app)
      .get("/api/jobs?type=system_check&status=completed,failed")
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.jobs).toHaveLength(2);
    const jobs_ = res.body.payload.jobs as { type: string; status: string }[];
    expect(jobs_.every((j) => j.type === "system_check")).toBe(true);
    const statuses = jobs_.map((j) => j.status);
    expect(statuses).toContain("completed");
    expect(statuses).toContain("failed");
  });

  it("should scope results to the authenticated organization", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const otherOrgId = generateId();

    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([
        createJob(organizationId, { type: "system_check" }),
        createJob(otherOrgId, { type: "system_check" }),
      ] as never);

    const res = await request(app)
      .get("/api/jobs")
      .set("Authorization", "Bearer test-token");

    expect(res.status).toBe(200);
    expect(res.body.payload.jobs).toHaveLength(1);
    expect(res.body.payload.jobs[0].organizationId).toBe(organizationId);
  });
});

/**
 * #458 — the SSE snapshot carries the persisted `progressDetail`, so a
 * reconnecting client (or a freshly opened JobDetail) sees the same counts
 * as the live stream. A terminal job makes the stream close immediately
 * after the snapshot, which lets supertest read the full body.
 */
describe("Jobs SSE — GET /api/sse/jobs/:id/events snapshot (#458)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    await connection.end();
  });

  function snapshotFrom(body: string): Record<string, unknown> {
    const match = body
      .split("\n\n")
      .find((chunk) => chunk.includes("event: snapshot"));
    if (!match) throw new Error(`no snapshot event in body: ${body}`);
    const data = match
      .split("\n")
      .find((line) => line.startsWith("data: "))!
      .slice("data: ".length);
    return JSON.parse(data);
  }

  it("includes a populated progressDetail", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const row = createJob(organizationId, {
      status: "completed",
      progress: 100,
      progressDetail: { processed: 397960, total: 397960 },
      completedAt: now,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);

    const res = await request(app).get(
      `/api/sse/jobs/${row.id}/events?token=test-token`
    );

    expect(res.status).toBe(200);
    const snapshot = snapshotFrom(res.text);
    expect(snapshot.progressDetail).toEqual({
      processed: 397960,
      total: 397960,
    });
  });

  // #1458: a failed job's error details reach a stream that opens after it
  // failed.
  it("includes a failed job's error details", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const row = createJob(organizationId, {
      status: "failed",
      error: "refused",
      errorDetails: { fileNames: ["a.csv"] },
      completedAt: now,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);

    const res = await request(app).get(
      `/api/sse/jobs/${row.id}/events?token=test-token`
    );

    expect(res.status).toBe(200);
    expect(snapshotFrom(res.text).errorDetails).toEqual({
      fileNames: ["a.csv"],
    });
  });

  it("includes a null progressDetail for a job that never reported one", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const row = createJob(organizationId, {
      status: "completed",
      progress: 100,
      completedAt: now,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);

    const res = await request(app).get(
      `/api/sse/jobs/${row.id}/events?token=test-token`
    );

    expect(res.status).toBe(200);
    const snapshot = snapshotFrom(res.text);
    expect(snapshot).toHaveProperty("progressDetail", null);
  });

  // #1459: a client opening the stream of a job held back by its
  // organization's limit learns why from the snapshot, not only from a live
  // event it may have missed.
  it("carries the job's waiting reason", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    // Cancelled while it waited, so the stream closes after the snapshot.
    const row = createJob(organizationId, {
      status: "cancelled",
      completedAt: now,
      waitingReason: "org_limit",
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);

    const res = await request(app).get(
      `/api/sse/jobs/${row.id}/events?token=test-token`
    );

    expect(res.status).toBe(200);
    expect(snapshotFrom(res.text)).toHaveProperty("waitingReason", "org_limit");
  });

  // #1459: a job page opened before the job started reads its attempt count
  // from the stream, so the snapshot carries it like the status.
  it("carries the job's attempt count", async () => {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const row = createJob(organizationId, {
      status: "completed",
      progress: 100,
      completedAt: now,
      attempts: 2,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);

    const res = await request(app).get(
      `/api/sse/jobs/${row.id}/events?token=test-token`
    );

    expect(res.status).toBe(200);
    expect(snapshotFrom(res.text)).toHaveProperty("attempts", 2);
  });
});

/**
 * #886: the stream read the job, checked access, then subscribed. A job that
 * finished in between published its terminal event to nobody, so the client
 * got a non-terminal snapshot and waited forever (an upload stuck at
 * "Parsing… 90%"). The job finishes inside that window here, from the access
 * check itself.
 */
describe("Jobs SSE — a job that finishes while the stream opens (#886)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    await connection.end();
  });

  const events = (body: string) =>
    body
      .split("\n\n")
      .filter((chunk) => chunk.includes("data: "))
      .map((chunk) => {
        const name = chunk
          .split("\n")
          .find((l) => l.startsWith("event: "))
          ?.slice("event: ".length);
        const data = chunk
          .split("\n")
          .find((l) => l.startsWith("data: "))!
          .slice("data: ".length);
        return { name, data: JSON.parse(data) as Record<string, unknown> };
      });

  // Custom events (bulk "batch" payloads) are never persisted, so one
  // published while the snapshot is read must still be delivered.
  it("delivers a custom event published while the snapshot is read", async () => {
    const { JobsService } = await import("../../../services/jobs.service.js");
    const { JobEventsService } =
      await import("../../../services/job-events.service.js");
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const row = createJob(organizationId, {
      status: "active",
      progress: 40,
      startedAt: now,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);

    // The route reads the job twice: to authorize, and (after subscribing)
    // for the snapshot. Publish a custom event, then finish the job, from
    // inside the second read.
    const original = JobsService.findById.bind(JobsService);
    let reads = 0;
    jest
      .spyOn(JobsService, "findById")
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        reads += 1;
        if (reads === 2) {
          await JobEventsService.publishCustomEvent(row.id, "batch", {
            rows: 7,
          });
          await JobEventsService.transition(row.id, "completed", {
            progress: 100,
          });
        }
        return original(...args);
      });

    const res = await request(app)
      .get(`/api/sse/jobs/${row.id}/events?token=test-token`)
      .timeout(8000);

    const all = events(res.text);
    expect(all.map((e) => e.name)).toContain("job:batch");
    expect(all[all.length - 1].data.status).toBe("completed");
  });

  it("still delivers the terminal state and closes", async () => {
    const { PermissionService } =
      await import("../../../services/permission.service.js");
    const { JobEventsService } =
      await import("../../../services/job-events.service.js");
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const row = createJob(organizationId, {
      status: "active",
      progress: 90,
      startedAt: now,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);

    // The first access check runs after the route has read the job: finish
    // the job there, persisting and publishing exactly as a worker does.
    const original = PermissionService.loadSet.bind(PermissionService);
    let finished = false;
    jest
      .spyOn(PermissionService, "loadSet")
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        if (!finished) {
          finished = true;
          await JobEventsService.transition(row.id, "completed", {
            progress: 100,
            result: { ok: true },
          });
        }
        return original(...args);
      });

    const res = await request(app)
      .get(`/api/sse/jobs/${row.id}/events?token=test-token`)
      .timeout(8000);

    expect(res.status).toBe(200);
    const all = events(res.text);
    expect(all.length).toBeGreaterThan(0);
    expect(all[all.length - 1].data.status).toBe("completed");
  });
});

/**
 * #1422: a cancel marks a transform `cancelled` at once, with no result, and
 * the job writes what it did when it stops. The stream holds for that result
 * (`resultPending`) instead of closing on the cancel, so the open page gets
 * the counts.
 */
describe("Jobs SSE — a transform cancelled while it ran (#1422)", () => {
  let connection!: ReturnType<typeof postgres>;
  let db!: DbClient;
  const result = {
    recordsProcessed: 8,
    recordsSucceeded: 8,
    recordsFailed: 0,
    durationMs: 10,
    writesByTarget: [],
  };

  beforeEach(async () => {
    if (!process.env.DATABASE_URL) {
      throw new Error("DATABASE_URL not set");
    }
    connection = postgres(process.env.DATABASE_URL, { max: 1 });
    db = drizzle(connection, { schema });
    await teardownOrg(db as ReturnType<typeof drizzle>);
  });

  afterEach(async () => {
    jest.restoreAllMocks();
    const { jobStreamTiming } =
      await import("../../../routes/job-events.router.js");
    jobStreamTiming.cancelledResultWaitMs = 60_000;
    await connection.end();
  });

  const events = (body: string) =>
    body
      .split("\n\n")
      .filter((chunk) => chunk.includes("data: "))
      .map((chunk) => {
        const name = chunk
          .split("\n")
          .find((l) => l.startsWith("event: "))
          ?.slice("event: ".length);
        const data = chunk
          .split("\n")
          .find((l) => l.startsWith("data: "))!
          .slice("data: ".length);
        return { name, data: JSON.parse(data) as Record<string, unknown> };
      });

  async function insert(overrides: Partial<Record<string, unknown>>) {
    const { organizationId } = await seedUserAndOrg(
      db as ReturnType<typeof drizzle>,
      AUTH0_ID
    );
    const row = createJob(organizationId, {
      type: "bulk_transform",
      ...overrides,
    });
    await (db as ReturnType<typeof drizzle>)
      .insert(jobs)
      .values([row] as never);
    return row;
  }

  const open = (id: string) =>
    request(app)
      .get(`/api/sse/jobs/${id}/events?token=test-token`)
      .timeout(8000);

  /** Store the result as the stopping job does, once the stream is open. */
  async function writeResultSoon(id: string, afterMs = 300) {
    const { JobEventsService } =
      await import("../../../services/job-events.service.js");
    await new Promise((r) => setTimeout(r, afterMs));
    await JobEventsService.transitionUnlessCancelled(id, "completed", {
      progress: 100,
      result,
    });
  }

  it("holds a cancelled snapshot open until the job's result arrives", async () => {
    const row = await insert({ status: "cancelled", startedAt: now });

    const [res] = await Promise.all([open(row.id), writeResultSoon(row.id)]);

    const all = events(res.text);
    expect(all[0].name).toBe("snapshot");
    expect(all[0].data).toMatchObject({
      status: "cancelled",
      result: null,
      resultPending: true,
    });
    const last = all[all.length - 1];
    expect(last.name).toBe("update");
    expect(last.data).toMatchObject({ status: "cancelled", result });
    expect(last.data).not.toHaveProperty("resultPending");
  });

  it("holds a live cancel open until the job's result arrives", async () => {
    const { JobsService } = await import("../../../services/jobs.service.js");
    const { JobEventsService } =
      await import("../../../services/job-events.service.js");
    const row = await insert({ status: "active", startedAt: now });

    // Cancel while the snapshot is read, as the cancel route does.
    const original = JobsService.findById.bind(JobsService);
    let reads = 0;
    jest
      .spyOn(JobsService, "findById")
      .mockImplementation(async (...args: Parameters<typeof original>) => {
        reads += 1;
        const read = await original(...args);
        if (reads === 2) await JobEventsService.transition(row.id, "cancelled");
        return read;
      });

    const [res] = await Promise.all([open(row.id), writeResultSoon(row.id)]);

    const all = events(res.text);
    expect(all[0].data).toMatchObject({ status: "active" });
    const pending = all.find((e) => e.data.resultPending === true);
    expect(pending?.data).toMatchObject({ status: "cancelled", result: null });
    const last = all[all.length - 1];
    expect(last.data).toMatchObject({ status: "cancelled", result });
    expect(last.data).not.toHaveProperty("resultPending");
  });

  it("closes at once on a cancelled transform that never started", async () => {
    const row = await insert({ status: "cancelled", startedAt: null });

    const res = await open(row.id);

    const all = events(res.text);
    expect(all).toHaveLength(1);
    expect(all[0].data).toMatchObject({ status: "cancelled", result: null });
    expect(all[0].data).not.toHaveProperty("resultPending");
  });

  it("closes at once when the cancelled transform's result is stored", async () => {
    const row = await insert({ status: "cancelled", startedAt: now, result });

    const res = await open(row.id);

    const all = events(res.text);
    expect(all).toHaveLength(1);
    expect(all[0].data).toMatchObject({ status: "cancelled", result });
    expect(all[0].data).not.toHaveProperty("resultPending");
  });

  it("doesn't hold other job types", async () => {
    const row = await insert({
      type: "system_check",
      status: "cancelled",
      startedAt: now,
    });

    const res = await open(row.id);

    const all = events(res.text);
    expect(all).toHaveLength(1);
    expect(all[0].data).not.toHaveProperty("resultPending");
  });

  it("ends the hold after its wait with a final cancelled update", async () => {
    const { jobStreamTiming } =
      await import("../../../routes/job-events.router.js");
    jobStreamTiming.cancelledResultWaitMs = 200;
    const row = await insert({ status: "cancelled", startedAt: now });

    const res = await open(row.id);

    const all = events(res.text);
    expect(all[0].data).toMatchObject({ resultPending: true });
    const last = all[all.length - 1];
    expect(last.name).toBe("update");
    expect(last.data).toMatchObject({ status: "cancelled", result: null });
    expect(last.data).not.toHaveProperty("resultPending");
  });
});
