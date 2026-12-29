import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";
import type { Job as BullJob } from "bullmq";

// ── Mocks (must precede the dynamic import) ──────────────────────────

/**
 * BullMQ's `Worker` is constructed with the handler as its second argument.
 * Capturing it lets the handler be invoked directly, so the terminal-status
 * decision is tested for real rather than grepped for in the source.
 */
type Handler = (job: BullJob, token?: string) => Promise<unknown>;
let captured: Handler | undefined;
/** Event handlers registered via `worker.on(...)`, keyed by event name —
 *  lets the `progress` / `failed` hooks be invoked directly (#458). */
let onHandlers = new Map<
  string,
  (...args: unknown[]) => Promise<void> | void
>();

jest.unstable_mockModule("bullmq", () => ({
  Worker: class {
    constructor(_name: string, handler: Handler) {
      captured = handler;
    }
    on(event: string, handler: (...args: unknown[]) => Promise<void> | void) {
      onHandlers.set(event, handler);
      return this;
    }
    close() {
      return Promise.resolve();
    }
  },
  Job: class {},
  // #441: the worker imports this to exempt stall-limit exhaustion from the
  // retry-aware terminal decision, so the mock has to provide it.
  UnrecoverableError: class UnrecoverableError extends Error {},
  DelayedError: class DelayedError extends Error {},
}));

// #1459: the worker logs its queue and concurrency when it starts. The
// rest of the logger module stays real for the worker's other imports.
const mockWorkerLogInfo = jest.fn();
const actualLogger = await import("../../utils/logger.util.js");
jest.unstable_mockModule("../../utils/logger.util.js", () => ({
  ...actualLogger,
  createLogger: (context: Record<string, unknown>) => {
    const real = actualLogger.createLogger(context);
    if (context.module !== "jobs-worker") return real;
    return Object.assign(Object.create(real), { info: mockWorkerLogInfo });
  },
}));

const mockTransition = jest.fn<
  (
    jobId: string,
    status: string,
    patch?: Record<string, unknown>
  ) => Promise<void>
>(async () => {});

const mockUpdateProgress = jest.fn<
  (jobId: string, update: Record<string, unknown>) => Promise<void>
>(async () => {});

const mockTransitionIfNonTerminal = jest.fn<
  (
    jobId: string,
    status: string,
    patch?: Record<string, unknown>
  ) => Promise<boolean>
>(async () => false);

const mockTransitionUnlessCancelled = jest.fn<
  (
    jobId: string,
    status: string,
    patch?: Record<string, unknown>
  ) => Promise<boolean>
>(async () => true);

// #1459: whether the per-org cap admits the job. When it does, the opening
// patch is recorded as an `active` transition, as before the cap.
let admit: boolean | "ended" = true;
const mockActivateWithinOrgCap = jest.fn(
  async (jobId: string, patch: Record<string, unknown>) => {
    if (admit === "ended") return "ended";
    if (!admit) return "waiting";
    await mockTransition(jobId, "active", patch);
    return "started";
  }
);

jest.unstable_mockModule("../../services/job-events.service.js", () => ({
  JobEventsService: {
    transition: mockTransition,
    activateWithinOrgCap: mockActivateWithinOrgCap,
    transitionIfNonTerminal: mockTransitionIfNonTerminal,
    transitionUnlessCancelled: mockTransitionUnlessCancelled,
    publishCustomEvent: jest.fn(async () => {}),
    updateProgress: mockUpdateProgress,
  },
}));

// The worker reads the job row before each attempt and in its failure hook.
// No row exists here; without this mock each read went to the unreachable
// test DATABASE_URL, and the reads slowed as the suite went on, until the
// later cases ran past Jest's timeout (#1459).
const mockFindById = jest.fn<(id: string) => Promise<unknown>>(
  async () => undefined
);
jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: { repository: { jobs: { findById: mockFindById } } },
}));

jest.unstable_mockModule("../../queues/jobs.queue.js", () => ({
  JOBS_QUEUE_NAME: "jobs",
}));

// #1422: the bulk transform terminal hook imports this when it runs.
const mockNotifyJobTerminal = jest.fn<
  (
    portalId: string,
    jobId: string,
    terminal: Record<string, unknown>
  ) => Promise<void>
>(async () => {});
jest.unstable_mockModule("../../services/portal.service.js", () => ({
  PortalService: { notifyJobTerminal: mockNotifyJobTerminal },
}));

const { createJobsWorker } = await import("../../queues/jobs.worker.js");
const { UnrecoverableError, DelayedError } = await import("bullmq");
const { environment } = await import("../../environment.js");

const job = (type: string): BullJob =>
  ({ data: { jobId: "job-1", type } }) as unknown as BullJob;

/** The status the worker transitioned to, ignoring the earlier `active`. */
const terminalCall = () =>
  mockTransition.mock.calls.filter((c) => c[1] !== "active").at(-1);

describe("jobs worker startup log (#1459)", () => {
  it("names the queue it serves and its concurrency", () => {
    mockWorkerLogInfo.mockClear();

    createJobsWorker({} as never, { queueName: "bulk-jobs", concurrency: 4 });

    expect(mockWorkerLogInfo).toHaveBeenCalledWith(
      { queue: "bulk-jobs", concurrency: 4 },
      "Jobs worker started"
    );
  });
});

/**
 * #1459: an organization at its cap of running jobs under the job's cap key
 * isn't started. The job goes back to BullMQ's delayed set for
 * JOB_ORG_DEFER_MS and the handler throws DelayedError, which BullMQ treats
 * as neither a failure nor a spent attempt.
 */
describe("jobs worker defers a job over its organization's cap (#1459)", () => {
  beforeEach(() => {
    captured = undefined;
    admit = true;
    mockTransition.mockClear();
    mockActivateWithinOrgCap.mockClear();
  });

  const queued = (type = "bulk_geocode") => {
    const moveToDelayed = jest.fn(async (_ts: number, _token?: string) => {});
    const bullJob = {
      data: { jobId: "job-1", type },
      moveToDelayed,
    } as unknown as BullJob;
    return { bullJob, moveToDelayed };
  };

  it("moves a job over the cap to the delayed set and doesn't run it", async () => {
    admit = false;
    const processor = jest.fn(async () => ({}));
    createJobsWorker({ bulk_geocode: processor } as never);
    const { bullJob, moveToDelayed } = queued();

    const before = Date.now();
    await expect(captured!(bullJob, "token-1")).rejects.toBeInstanceOf(
      DelayedError
    );

    expect(moveToDelayed).toHaveBeenCalledTimes(1);
    const [until, token] = moveToDelayed.mock.calls[0]!;
    expect(token).toBe("token-1");
    expect(until).toBeGreaterThanOrEqual(before + environment.JOB_ORG_DEFER_MS);
    expect(processor).not.toHaveBeenCalled();
    // A deferral is not a failed attempt: nothing but the cap check ran.
    expect(mockTransition).not.toHaveBeenCalled();
  });

  // #1459 code review: a hold-back that fails mustn't spend an attempt. It
  // is retried, and if Redis still refuses, the job is left to BullMQ's
  // stall recovery (a DelayedError), which re-delivers it for a fresh check.
  it("retries a failed hold-back without spending an attempt", async () => {
    admit = false;
    createJobsWorker({ bulk_geocode: jest.fn(async () => ({})) } as never);
    const { bullJob, moveToDelayed } = queued();
    moveToDelayed
      .mockRejectedValueOnce(new Error("redis blip"))
      .mockResolvedValueOnce(undefined);

    await expect(captured!(bullJob, "token-1")).rejects.toBeInstanceOf(
      DelayedError
    );
    expect(moveToDelayed).toHaveBeenCalledTimes(2);
    expect(mockTransition).not.toHaveBeenCalled();
  });

  it("still ends as a deferral when every hold-back attempt fails", async () => {
    admit = false;
    createJobsWorker({ bulk_geocode: jest.fn(async () => ({})) } as never);
    const { bullJob, moveToDelayed } = queued();
    moveToDelayed.mockRejectedValue(new Error("redis down"));

    await expect(captured!(bullJob, "token-1")).rejects.toBeInstanceOf(
      DelayedError
    );
    expect(moveToDelayed.mock.calls.length).toBeGreaterThan(1);
    expect(mockTransition).not.toHaveBeenCalled();
  });

  it("drops a job whose row ended before it started, without re-queueing it", async () => {
    admit = "ended";
    const processor = jest.fn(async () => ({}));
    createJobsWorker({ bulk_geocode: processor } as never);
    const { bullJob, moveToDelayed } = queued();

    await expect(captured!(bullJob, "token-1")).resolves.toEqual({
      skipped: true,
    });
    expect(processor).not.toHaveBeenCalled();
    expect(moveToDelayed).not.toHaveBeenCalled();
    expect(mockTransition).not.toHaveBeenCalled();
  });

  it("runs a job the cap admits", async () => {
    const processor = jest.fn(async () => ({
      recordCounts: { created: 0, updated: 0, unchanged: 0, deleted: 0 },
    }));
    createJobsWorker({ connector_sync: processor });
    const { bullJob, moveToDelayed } = queued("connector_sync");

    await captured!(bullJob, "token-1");

    expect(mockActivateWithinOrgCap).toHaveBeenCalledWith(
      "job-1",
      expect.objectContaining({ progress: 0, error: null })
    );
    expect(processor).toHaveBeenCalledTimes(1);
    expect(moveToDelayed).not.toHaveBeenCalled();
  });
});

/**
 * #410 — the worker used to transition every non-throwing processor to
 * `completed`. Batch jobs wrap each item in its own try/catch, so a run where
 * every item failed reached here having thrown nothing and was recorded as a
 * success. That is how app-dev's geocoding stayed broken indefinitely.
 */
describe("jobs worker classifies batch outcomes (#410)", () => {
  beforeEach(() => {
    captured = undefined;
    mockTransition.mockClear();
  });

  const run = async (result: unknown) => {
    createJobsWorker({ bulk_geocode: async () => result });
    if (!captured) throw new Error("worker handler was not captured");
    await captured(job("bulk_geocode"));
  };

  it("fails a batch where nothing succeeded", async () => {
    await run({ recordsProcessed: 10, recordsFailed: 10, recordsSucceeded: 0 });
    expect(terminalCall()?.[1]).toBe("failed");
  });

  it("persists the result on a classified failure", async () => {
    // `partialFailures` is the only record of WHY each row failed — losing it
    // on the failure path would make the new status less useful than the bug.
    const result = {
      recordsProcessed: 2,
      recordsFailed: 2,
      recordsSucceeded: 0,
      partialFailures: [{ sourceKey: "r1", error: { code: "X" } }],
    };
    await run(result);
    const patch = terminalCall()?.[2] as { result?: unknown; error?: string };
    expect(patch.result).toEqual(result);
    // And a stated reason: nothing threw, so there is no exception to format.
    expect(patch.error).toContain("Every record failed");
  });

  it("completes a partial failure", async () => {
    await run({ recordsProcessed: 10, recordsFailed: 2, recordsSucceeded: 8 });
    expect(terminalCall()?.[1]).toBe("completed");
  });

  it("completes a fully successful batch", async () => {
    await run({ recordsProcessed: 5, recordsFailed: 0, recordsSucceeded: 5 });
    expect(terminalCall()?.[1]).toBe("completed");
  });

  it("completes an empty batch", async () => {
    await run({ recordsProcessed: 0, recordsFailed: 0, recordsSucceeded: 0 });
    expect(terminalCall()?.[1]).toBe("completed");
  });

  it("leaves a non-batch job type untouched", async () => {
    // Seven of nine job types carry no per-item accounting and must be
    // unaffected — this change must not be able to fail a connector_sync.
    createJobsWorker({
      connector_sync: async () => ({
        recordCounts: { created: 0, updated: 0, unchanged: 0, deleted: 0 },
      }),
    });
    if (!captured) throw new Error("worker handler was not captured");
    await captured(job("connector_sync"));
    expect(terminalCall()?.[1]).toBe("completed");
  });

  it("completes a legacy batch result with no recordsSucceeded", async () => {
    // A processor that has not been updated keeps the old behavior rather than
    // being retroactively failed.
    await run({ recordsProcessed: 10, recordsFailed: 10 });
    expect(terminalCall()?.[1]).toBe("completed");
  });

  it("still fails a job whose processor throws", async () => {
    createJobsWorker({
      bulk_geocode: async () => {
        throw new Error("provider exploded");
      },
    });
    if (!captured) throw new Error("worker handler was not captured");
    await expect(captured(job("bulk_geocode"))).rejects.toThrow(
      "provider exploded"
    );
    const call = terminalCall();
    expect(call?.[1]).toBe("failed");
    expect((call?.[2] as { error?: string }).error).toContain(
      "provider exploded"
    );
  });

  // #719: every org member reads `jobs.error`, so a database failure records
  // a fixed sentence, never the SQL, params or the row values pg quotes.
  it("records a database failure without the SQL, params or row values", async () => {
    const pg = Object.assign(
      new Error('duplicate key value violates unique constraint "uq_x"'),
      {
        name: "PostgresError",
        severity: "ERROR",
        code: "23505",
        detail: "Key (source_id)=(secret-source) already exists.",
      }
    );
    createJobsWorker({
      bulk_geocode: async () => {
        throw new Error(
          'Failed query: insert into "entity_records" values ($1)\nparams: secret-source',
          { cause: pg }
        );
      },
    });
    if (!captured) throw new Error("worker handler was not captured");
    await expect(captured(job("bulk_geocode"))).rejects.toThrow();
    const error = (terminalCall()?.[2] as { error?: string }).error;
    expect(error).toBe(
      "Database error (unique violation, SQLSTATE 23505). See the server log."
    );
  });
});

/**
 * #458 — the progress event used to guard `typeof progress === "number"`,
 * silently dropping any object. Connector-sync now reports a structured
 * `SyncProgressUpdate`; the handler normalizes numbers (every other
 * processor) into `{ percent }` and passes objects through.
 */
describe("jobs worker forwards progress events (#458)", () => {
  beforeEach(() => {
    captured = undefined;
    onHandlers = new Map();
    mockTransition.mockClear();
    mockUpdateProgress.mockClear();
  });

  const fireProgress = async (progress: unknown) => {
    createJobsWorker({ bulk_geocode: async () => ({}) });
    const handler = onHandlers.get("progress");
    if (!handler) throw new Error("progress handler was not registered");
    await handler(job("bulk_geocode"), progress);
  };

  it("normalizes a bare number into { percent }", async () => {
    await fireProgress(42);
    expect(mockUpdateProgress).toHaveBeenCalledWith("job-1", { percent: 42 });
  });

  it("passes a structured update through verbatim", async () => {
    await fireProgress({ processed: 123954, total: 397960 });
    expect(mockUpdateProgress).toHaveBeenCalledWith("job-1", {
      processed: 123954,
      total: 397960,
    });
  });

  it("passes a processed-only update through (unknown total)", async () => {
    await fireProgress({ processed: 500 });
    expect(mockUpdateProgress).toHaveBeenCalledWith("job-1", {
      processed: 500,
    });
  });

  it("drops an empty-object update without calling the service", async () => {
    await fireProgress({});
    expect(mockUpdateProgress).not.toHaveBeenCalled();
  });

  it("drops a null update without calling the service", async () => {
    await fireProgress(null);
    expect(mockUpdateProgress).not.toHaveBeenCalled();
  });
});

/**
 * #1417: a bulk transform's writes refuse only a cancelled row, so a cancel
 * is never overwritten by the processor's return, its failure or a retry,
 * while a finish after a reap still records its outcome.
 */
describe("jobs worker keeps a bulk transform's cancel (#1417)", () => {
  beforeEach(() => {
    captured = undefined;
    mockTransition.mockClear();
    mockTransitionUnlessCancelled.mockClear();
  });

  // #1444: every transform stores a per-batch count; a retry starts its
  // batches over, so the failed attempt's count mustn't greet a new stream.
  it("clears the previous attempt's stored progress when an attempt starts", async () => {
    createJobsWorker({
      bulk_transform: async () => ({
        recordsProcessed: 0,
        recordsFailed: 0,
        recordsSucceeded: 0,
        durationMs: 1,
      }),
    } as never);
    await captured!(job("bulk_transform"));
    expect(mockTransition).toHaveBeenCalledWith(
      "job-1",
      "active",
      expect.objectContaining({ progress: 0, progressDetail: null })
    );
  });

  it("writes completion through the guard", async () => {
    createJobsWorker({
      bulk_transform: async () => ({
        recordsProcessed: 0,
        recordsFailed: 0,
        recordsSucceeded: 0,
        durationMs: 1,
      }),
    } as never);
    await captured!(job("bulk_transform"));
    expect(mockTransitionUnlessCancelled).toHaveBeenCalledWith(
      "job-1",
      "completed",
      expect.objectContaining({ progress: 100 })
    );
    expect(terminalCall()).toBeUndefined();
  });

  it("writes a final failure through the guard", async () => {
    createJobsWorker({
      bulk_transform: async () => {
        throw new UnrecoverableError("compute timed out");
      },
    } as never);
    await expect(captured!(job("bulk_transform"))).rejects.toThrow(
      "compute timed out"
    );
    expect(mockTransitionUnlessCancelled).toHaveBeenCalledWith(
      "job-1",
      "failed",
      expect.objectContaining({
        error: expect.stringContaining("compute timed out"),
      })
    );
    expect(terminalCall()).toBeUndefined();
  });

  it("writes a retry's pending through the guard", async () => {
    const retrying = {
      ...job("bulk_transform"),
      attemptsMade: 0,
      opts: { attempts: 3 },
    } as unknown as BullJob;
    createJobsWorker({
      bulk_transform: async () => {
        throw new Error("connection reset");
      },
    } as never);
    await expect(captured!(retrying)).rejects.toThrow("connection reset");
    expect(mockTransitionUnlessCancelled).toHaveBeenCalledWith(
      "job-1",
      "pending",
      expect.objectContaining({ error: expect.any(String) })
    );
    expect(terminalCall()).toBeUndefined();
  });
});

describe("jobs worker reports a bulk transform's per-target counts (#1422)", () => {
  beforeEach(() => {
    captured = undefined;
    mockNotifyJobTerminal.mockClear();
  });

  it("passes writesByTarget to the portal's job report", async () => {
    const writesByTarget = [
      {
        targetConnectorEntityId: "ce-summary",
        targetLabel: "loan_summary",
        matchedBy: "key",
        recordsFilled: 2,
        recordsAdded: 1,
      },
    ];
    createJobsWorker({
      bulk_transform: async () => ({
        recordsProcessed: 3,
        recordsFailed: 0,
        recordsSucceeded: 3,
        durationMs: 1,
        writesByTarget,
      }),
    } as never);
    await captured!({
      data: { jobId: "job-1", type: "bulk_transform", portalId: "portal-1" },
    } as unknown as BullJob);

    expect(mockNotifyJobTerminal).toHaveBeenCalledWith(
      "portal-1",
      "job-1",
      expect.objectContaining({ status: "completed", writesByTarget })
    );
  });

  it("passes a key failure's source record id to the job report (#1441)", async () => {
    const error = { success: false, code: "BULK_TRANSFORM_KEY_INVALID" };
    createJobsWorker({
      bulk_transform: async () => ({
        recordsProcessed: 2,
        recordsFailed: 2,
        recordsSucceeded: 0,
        durationMs: 1,
        partialFailures: [
          { sourceKey: "L2", sourceRecordId: "er-2", error },
          { sourceKey: "row-7", error },
        ],
      }),
    } as never);
    await captured!({
      data: { jobId: "job-1", type: "bulk_transform", portalId: "portal-1" },
    } as unknown as BullJob);

    expect(mockNotifyJobTerminal.mock.calls[0]![2].partialFailures).toEqual([
      { sourceKey: "L2", sourceRecordId: "er-2", error },
      { sourceKey: "row-7", error },
    ]);
  });
});

/**
 * #1459 code review: a bulk transform whose last attempt died before the
 * worker's catch (held back, then the cap check failing) is failed by the
 * `failed` handler. Its portal's chat input is locked until the terminal
 * hook runs, so the handler writes through the transform's guarded terminal
 * write and runs the hook when that writes.
 */
describe("jobs worker fails a lost bulk transform on its last attempt (#1459)", () => {
  const lostTransform = {
    data: { jobId: "job-1", type: "bulk_transform", portalId: "portal-1" },
    attemptsMade: 3,
    opts: { attempts: 3 },
  } as unknown as BullJob;

  beforeEach(() => {
    onHandlers = new Map();
    mockTransition.mockClear();
    mockTransitionUnlessCancelled.mockReset().mockResolvedValue(true);
    mockNotifyJobTerminal.mockClear();
    mockFindById.mockResolvedValue({
      id: "job-1",
      type: "bulk_transform",
      status: "pending",
    });
  });

  afterEach(() => {
    mockFindById.mockReset().mockResolvedValue(undefined);
  });

  it("writes failed through the guarded write and runs the terminal hook", async () => {
    createJobsWorker({ bulk_transform: async () => ({}) } as never);

    await onHandlers.get("failed")!(lostTransform, new Error("db down"));

    expect(mockTransitionUnlessCancelled).toHaveBeenCalledWith(
      "job-1",
      "failed",
      expect.objectContaining({ error: expect.stringMatching(/db down/) })
    );
    expect(mockTransition).not.toHaveBeenCalled();
    expect(mockNotifyJobTerminal).toHaveBeenCalledWith(
      "portal-1",
      "job-1",
      expect.objectContaining({ status: "failed" })
    );
  });

  it("runs no hook when the guard kept a cancel", async () => {
    mockTransitionUnlessCancelled.mockResolvedValue(false);
    createJobsWorker({ bulk_transform: async () => ({}) } as never);

    await onHandlers.get("failed")!(lostTransform, new Error("db down"));

    expect(mockNotifyJobTerminal).not.toHaveBeenCalled();
  });
});
