/**
 * Retry-aware terminal state and the attempt record (#441 slice 2).
 *
 * The worker used to write the app job `failed` inside its catch and then
 * rethrow so BullMQ could retry. Both halves ran, so the row went terminal
 * while two attempts remained — observed as `failed` at 18:35:16, BullMQ
 * re-delivering at 18:50:55, and the worker then writing ~400K more rows. For
 * fifteen minutes the UI showed a failed job that was about to mutate the
 * dataset, and the row later flipped back to `active` still carrying the
 * previous attempt's error text.
 *
 * Three separate things have to hold, and they are easy to break
 * independently:
 *
 *  1. A job with budget left goes to a NON-TERMINAL status, so the entity
 *     lock (which keys on `NON_TERMINAL_JOB_STATUSES`) keeps holding. Writing
 *     `failed` here does not merely mislead — it unlocks an entity whose
 *     worker is about to write to it.
 *  2. `UnrecoverableError` is exempt. BullMQ's stall-limit exhaustion VOIDS
 *     the remaining budget rather than consuming an attempt, so it is final
 *     on arrival however low `attemptsMade` is.
 *  3. A death that never reaches the catch — process kill, stall recovery —
 *     still records a reason. That path is `worker.on("failed")`, which also
 *     fires for failures the catch already handled, so it has to be
 *     idempotent or it overwrites good state with a second, vaguer message.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";
import type { Job as BullJob } from "bullmq";

type Handler = (job: BullJob) => Promise<unknown>;
type Listener = (...a: unknown[]) => void;

let captured: Handler | undefined;
const listeners = new Map<string, Listener>();

jest.unstable_mockModule("bullmq", () => ({
  Worker: class {
    constructor(_name: string, handler: Handler) {
      captured = handler;
    }
    on(event: string, cb: Listener) {
      listeners.set(event, cb);
      return this;
    }
    close() {
      return Promise.resolve();
    }
  },
  Job: class {},
  // The real UnrecoverableError is what BullMQ throws on stall exhaustion;
  // the worker must recognise it by class, not by message text.
  UnrecoverableError: class UnrecoverableError extends Error {},
  DelayedError: class DelayedError extends Error {},
}));

const mockTransition = jest.fn<
  (
    jobId: string,
    status: string,
    patch?: Record<string, unknown>
  ) => Promise<void>
>(async () => {});

// #1459: the opening `active` transition goes through the per-org cap; here
// it always admits and records the patch as an `active` transition.
jest.unstable_mockModule("../../services/job-events.service.js", () => ({
  JobEventsService: {
    transition: mockTransition,
    activateWithinOrgCap: async (
      jobId: string,
      patch: Record<string, unknown>
    ) => {
      await mockTransition(jobId, "active", patch);
      return "started";
    },
    publishCustomEvent: jest.fn(async () => {}),
  },
}));

const mockFindById = jest.fn<(...a: unknown[]) => Promise<unknown>>();
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: { repository: { jobs: { findById: mockFindById } } },
}));

jest.unstable_mockModule("../../queues/jobs.queue.js", () => ({
  JOBS_QUEUE_NAME: "jobs",
}));

const { createJobsWorker } = await import("../../queues/jobs.worker.js");
const { UnrecoverableError } = await import("bullmq");

/** A BullMQ job on its `attemptsMade`-th prior attempt, of `max` total. */
const job = (attemptsMade: number, max = 3): BullJob =>
  ({
    data: { jobId: "job-1", type: "connector_sync" },
    attemptsMade,
    opts: { attempts: max },
  }) as unknown as BullJob;

/** Transitions other than the opening `active`. */
const nonActive = () =>
  mockTransition.mock.calls.filter((c) => c[1] !== "active");
const lastNonActive = () => nonActive().at(-1);
/** The opening transition of the attempt. */
const openingCall = () =>
  mockTransition.mock.calls.find((c) => c[1] === "active");

const boom = new Error("Fetch failed: fetch failed");

describe("jobs worker — retry-aware terminal state (#441)", () => {
  beforeEach(() => {
    mockTransition.mockReset().mockResolvedValue(undefined);
    mockFindById.mockReset().mockResolvedValue(undefined);
    listeners.clear();
    captured = undefined;
  });

  const build = (processor: () => Promise<unknown>) =>
    createJobsWorker({ connector_sync: processor });

  // ── 1. budget remaining ────────────────────────────────────────────

  it("does not write a terminal status while retry budget remains", async () => {
    build(async () => {
      throw boom;
    });

    await expect(captured!(job(0))).rejects.toThrow(boom);

    const [, status, patch] = lastNonActive()!;
    expect(status).toBe("pending");
    expect(patch?.error).toBe("Fetch failed: fetch failed");
    // A job about to run again must not carry a completion time. The
    // transition service stamps completedAt on `failed`, so the status choice
    // is what keeps that from happening.
    expect(status).not.toBe("failed");
  });

  it("rethrows regardless, so BullMQ still owns the retry", async () => {
    build(async () => {
      throw boom;
    });
    await expect(captured!(job(0))).rejects.toThrow(boom);
  });

  it("keeps the retrying status non-terminal, so the entity lock holds", async () => {
    const { TERMINAL_JOB_STATUSES } = await import("@portalai/core/models");
    build(async () => {
      throw boom;
    });

    await expect(captured!(job(1))).rejects.toThrow(boom);

    const status = lastNonActive()![1] as never;
    expect(TERMINAL_JOB_STATUSES).not.toContain(status);
  });

  // ── 2. budget spent ───────────────────────────────────────────────

  it("writes failed on the last attempt", async () => {
    build(async () => {
      throw boom;
    });

    // attemptsMade 2 means this is the 3rd of 3 — nothing follows it.
    await expect(captured!(job(2))).rejects.toThrow(boom);

    expect(lastNonActive()![1]).toBe("failed");
  });

  it("treats a single-attempt job as terminal on its only failure", async () => {
    build(async () => {
      throw boom;
    });

    await expect(captured!(job(0, 1))).rejects.toThrow(boom);

    expect(lastNonActive()![1]).toBe("failed");
  });

  it("writes failed for UnrecoverableError even with budget left", async () => {
    // Stall-limit exhaustion voids the remaining attempts rather than
    // consuming one, so `attemptsMade: 0` here is still final.
    const unrecoverable = new UnrecoverableError(
      "job stalled more than allowable limit"
    );
    build(async () => {
      throw unrecoverable;
    });

    await expect(captured!(job(0))).rejects.toThrow(unrecoverable);

    expect(lastNonActive()![1]).toBe("failed");
  });

  // #802: a commit refused because a curated view uses a mapping it would
  // drop fails the same way on every retry — final on its first attempt, so
  // it doesn't hold the connector's lock through the whole budget.
  it("#802: fails at once on FIELD_MAPPING_DELETE_IN_VIEW, keeping its message", async () => {
    const { ApiError } = await import("../../services/http.service.js");
    const { ApiCode } = await import("../../constants/api-codes.constants.js");
    const refusal = new ApiError(
      409,
      ApiCode.FIELD_MAPPING_DELETE_IN_VIEW,
      'Cannot delete field mapping "name": 1 curated view uses it.'
    );
    build(async () => {
      throw refusal;
    });

    const thrown = await captured!(job(0)).catch((e: unknown) => e);

    expect(thrown).toBeInstanceOf(UnrecoverableError);
    expect(lastNonActive()![1]).toBe("failed");
    expect(lastNonActive()![2]?.error).toContain("1 curated view uses it");
  });

  // #1458: an upload with no data is refused the same way on every attempt.
  it("#1458: fails at once on FILE_UPLOAD_PARSE_EMPTY, keeping its message", async () => {
    const { ApiError } = await import("../../services/http.service.js");
    const { ApiCode } = await import("../../constants/api-codes.constants.js");
    build(async () => {
      throw new ApiError(
        400,
        ApiCode.FILE_UPLOAD_PARSE_EMPTY,
        '"template.csv" has no data. Add rows to it, or upload a different file.'
      );
    });

    const thrown = await captured!(job(0)).catch((e: unknown) => e);

    expect(thrown).toBeInstanceOf(UnrecoverableError);
    expect(lastNonActive()![1]).toBe("failed");
    expect(lastNonActive()![2]?.error).toContain('"template.csv" has no data');
  });

  // #1458: the refused files travel as their own field, so the browser
  // needn't read them back out of the message.
  it("#1458: keeps a refusal's details as the job's error details", async () => {
    const { ApiError } = await import("../../services/http.service.js");
    const { ApiCode } = await import("../../constants/api-codes.constants.js");
    build(async () => {
      throw new ApiError(
        400,
        ApiCode.FILE_UPLOAD_PARSE_EMPTY,
        '"a.csv", "b.csv" have no data. Add rows to them, or upload different files.',
        { fileNames: ["a.csv", "b.csv"] }
      );
    });

    await captured!(job(0)).catch(() => undefined);

    expect(lastNonActive()![2]?.errorDetails).toEqual({
      fileNames: ["a.csv", "b.csv"],
    });
  });

  it("#1458: an attempt's opening transition clears earlier error details", async () => {
    build(async () => {
      throw boom;
    });

    await captured!(job(0)).catch(() => undefined);

    const patch = openingCall()![2] as Record<string, unknown>;
    expect("errorDetails" in patch).toBe(true);
    expect(patch.errorDetails).toBeNull();
  });

  it("#802: other API errors still retry", async () => {
    const { ApiError } = await import("../../services/http.service.js");
    const { ApiCode } = await import("../../constants/api-codes.constants.js");
    build(async () => {
      throw new ApiError(409, ApiCode.ENTITY_LOCKED_BY_JOB, "locked");
    });

    await expect(captured!(job(0))).rejects.not.toBeInstanceOf(
      UnrecoverableError
    );
    expect(lastNonActive()![1]).toBe("pending");
  });

  // #777: a type with no processor was thrown before the worker's try, so
  // no catch wrote the row: it stayed `pending`, holding its locks, until
  // BullMQ dropped the failed entry (30 days) and the sweep reaped it. It
  // now goes through the catch like any failure, and stays retryable: during
  // a rollout a retry can land on a worker that has the processor.
  const orphan = (attemptsMade: number) =>
    ({
      data: { jobId: "job-1", type: "no_such_type" },
      attemptsMade,
      opts: { attempts: 3 },
    }) as unknown as BullJob;
  const NO_PROCESSOR = "No processor registered for job type: no_such_type";

  it("writes pending for a job type with no processor while budget remains", async () => {
    build(async () => "ok");

    const run = captured!(orphan(0));
    await expect(run).rejects.toThrow(NO_PROCESSOR);
    await expect(run).rejects.not.toBeInstanceOf(UnrecoverableError);

    expect(openingCall()![2]).toMatchObject({ attempts: 1 });
    expect(lastNonActive()).toEqual([
      "job-1",
      "pending",
      { error: NO_PROCESSOR },
    ]);
  });

  it("writes failed for a job type with no processor once the budget is spent", async () => {
    build(async () => "ok");

    await expect(captured!(orphan(2))).rejects.toThrow(NO_PROCESSOR);

    expect(lastNonActive()).toEqual([
      "job-1",
      "failed",
      { error: NO_PROCESSOR },
    ]);
  });

  // ── 3. attempt record + stale error ───────────────────────────────

  it("clears the previous attempt's error and records the attempt number", async () => {
    build(async () => "ok");

    await captured!(job(1));

    const [, , patch] = openingCall()!;
    // Explicit null, not omitted — omitted keeps the stale text.
    expect(patch?.error).toBeNull();
    // 1-based: attemptsMade 1 means this is attempt 2.
    expect(patch?.attempts).toBe(2);
  });

  it("records attempt 1 on a first run", async () => {
    build(async () => "ok");

    await captured!(job(0));

    expect(openingCall()![2]?.attempts).toBe(1);
  });

  it("still completes a successful job at progress 100", async () => {
    build(async () => ({ ok: true }));

    await captured!(job(0));

    const [, status, patch] = lastNonActive()!;
    expect(status).toBe("completed");
    expect(patch?.progress).toBe(100);
  });

  // ── 4. out-of-band death ──────────────────────────────────────────

  it("records a reason when the row is still non-terminal (the catch never ran)", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue({ id: "job-1", status: "active" });

    await listeners.get("failed")!(job(0), new Error("stalled"));

    const call = lastNonActive();
    expect(call).toBeDefined();
    expect(String(call![2]?.error)).toMatch(/stalled/i);
  });

  it("records a stall-limit failure with its plain reason, not the out-of-band wrapper (#468)", async () => {
    // UnrecoverableError = BullMQ stall-limit exhaustion: the reason IS known
    // and specific. The handler used to wrap it into the self-contradictory
    // "Attempt ended without recording a reason (job stalled more than
    // allowable limit)". It must record the reason verbatim instead.
    build(async () => "ok");
    mockFindById.mockResolvedValue({ id: "job-1", status: "active" });
    const stalled = new UnrecoverableError(
      "job stalled more than allowable limit"
    );

    await listeners.get("failed")!(job(0), stalled);

    const patch = lastNonActive()![2];
    expect(patch?.error).toBe("job stalled more than allowable limit");
    expect(String(patch?.error)).not.toMatch(/without recording a reason/i);
  });

  it("writes nothing when the row is already terminal", async () => {
    // The handler fires for every failure, including ones the catch just
    // recorded. Without the guard it overwrites a specific error with a
    // vaguer one.
    build(async () => "ok");
    mockFindById.mockResolvedValue({ id: "job-1", status: "failed" });

    await listeners.get("failed")!(job(2), boom);

    expect(mockTransition).not.toHaveBeenCalled();
  });

  it("writes nothing when the row is already pending for a retry", async () => {
    // `pending` is the retry state this slice introduces — the catch DID run
    // and chose it deliberately, so the event handler must not stomp it.
    build(async () => "ok");
    mockFindById.mockResolvedValue({ id: "job-1", status: "pending" });

    await listeners.get("failed")!(job(0), boom);

    expect(mockTransition).not.toHaveBeenCalled();
  });

  // #1459 code review: an attempt lost before the in-band catch (the org-cap
  // check or its hold-back failing) leaves the row `pending`. On the last
  // attempt nothing will run again, so the row fails and releases its locks
  // rather than reading Pending, held back, forever.
  it("fails a still-pending row when its last attempt is lost", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue({
      id: "job-1",
      status: "pending",
      waitingReason: "org_limit",
    });

    // BullMQ has counted the attempt by the time it emits `failed`: 3 of 3.
    await listeners.get("failed")!(job(3), boom);

    const call = lastNonActive();
    expect(call?.[1]).toBe("failed");
    expect(String(call?.[2]?.error)).toMatch(/Fetch failed/);
  });

  it("leaves a pending row with retry budget left alone", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue({ id: "job-1", status: "pending" });

    // Attempt 2 of 3, already counted: one retry remains.
    await listeners.get("failed")!(job(2), boom);

    expect(mockTransition).not.toHaveBeenCalled();
  });

  it("fails a still-pending row on BullMQ's stall-limit failure", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue({ id: "job-1", status: "pending" });

    await listeners.get("failed")!(
      job(0),
      new UnrecoverableError("job stalled more than allowable limit")
    );

    expect(lastNonActive()?.[1]).toBe("failed");
  });

  it("survives a missing job row without throwing", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue(undefined);

    await expect(listeners.get("failed")!(job(0), boom)).resolves.not.toThrow();
  });

  // ── 5. lost-execution recording (#464) ────────────────────────────
  //
  // A row still `active` at the top of a NEW execution means a prior execution
  // set it active and died without a terminal/pending transition — a BullMQ
  // stall re-delivery, which does not increment `attemptsMade` and fires no
  // `failed` event. The resuming execution is the only place this is knowable.

  it("increments lostExecutions when it resumes a still-active row", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue({
      id: "job-1",
      status: "active",
      lostExecutions: 0,
    });

    await captured!(job(0));

    expect(openingCall()![2]?.lostExecutions).toBe(1);
  });

  it("carries a prior lostExecutions count forward", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue({
      id: "job-1",
      status: "active",
      lostExecutions: 2,
    });

    await captured!(job(0));

    expect(openingCall()![2]?.lostExecutions).toBe(3);
  });

  it("does not increment for a fresh pending row", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue({
      id: "job-1",
      status: "pending",
      lostExecutions: 0,
    });

    await captured!(job(0));

    expect(openingCall()![2]).not.toHaveProperty("lostExecutions");
  });

  it("does not increment when the row is not found", async () => {
    build(async () => "ok");
    mockFindById.mockResolvedValue(undefined);

    await captured!(job(0));

    expect(openingCall()![2]).not.toHaveProperty("lostExecutions");
  });

  it("fails open: a pre-read failure does not sink the execution", async () => {
    build(async () => "ok");
    mockFindById.mockRejectedValue(new Error("db unreachable"));

    // The execution still runs and the opening active transition still fires;
    // only the diagnostic increment is skipped.
    await expect(captured!(job(0))).resolves.toBe("ok");

    expect(openingCall()).toBeDefined();
    expect(openingCall()![2]).not.toHaveProperty("lostExecutions");
  });
});

/**
 * A queue entry for a row that is already terminal (#852 review). The row is
 * the record of truth: a stale entry (the old Redis after a cutover
 * rollback, a re-delivery after a user cancel) must not move a finished job
 * back to `active` and run its processor a second time.
 */
describe("jobs worker — never re-runs a terminal row (#852)", () => {
  beforeEach(() => {
    mockTransition.mockReset().mockResolvedValue(undefined);
    mockFindById.mockReset();
    captured = undefined;
  });

  it.each(["completed", "failed", "cancelled"])(
    "skips a %s row without transitioning it or running the processor",
    async (status) => {
      mockFindById.mockResolvedValue({ status, lostExecutions: 0 });
      const processor = jest.fn(async () => ({ ok: true }));
      createJobsWorker({ connector_sync: processor });

      const out = await captured!(job(0));
      expect(out).toEqual({ skipped: true, status });
      expect(processor).not.toHaveBeenCalled();
      expect(mockTransition).not.toHaveBeenCalled();
    }
  );

  it("still runs when the pre-read fails (fail-open)", async () => {
    mockFindById.mockRejectedValue(new Error("db down"));
    const processor = jest.fn(async () => ({ ok: true }));
    createJobsWorker({ connector_sync: processor });

    await captured!(job(0));
    expect(processor).toHaveBeenCalled();
  });
});
