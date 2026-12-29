/**
 * `JobEventsService.transition`'s DB patch (#441 slice 1).
 *
 * Two things about this method are load-bearing and neither is visible from
 * its signature:
 *
 *  - **`error` must be settable to `null`.** Drizzle omits `undefined` from a
 *    `SET`, so passing `undefined` to clear a stale error silently keeps the
 *    old text — which is exactly the reported bug: a retried job read
 *    `status=active, progress=88, error="Fetch failed: fetch failed"`, still
 *    carrying the *previous* attempt's failure. Clearing therefore has to be
 *    an explicit `null`, and the patch type has to allow it.
 *  - **Omitting `error` must still leave the column untouched.** Every other
 *    caller relies on that, so widening the type must not turn a missing key
 *    into a null write.
 *
 * `attempts` is added here for the same reason it was missing: nothing could
 * record it, so `jobs.attempts` sat at 0 through every retry in the ticket's
 * evidence.
 */
import { jest, describe, it, expect, beforeEach } from "@jest/globals";

const mockUpdate = jest.fn<(...a: unknown[]) => Promise<unknown>>();
const mockUpdateWhere = jest.fn<(...a: unknown[]) => Promise<unknown[]>>();
const mockPublish = jest.fn<(...a: unknown[]) => Promise<unknown>>();

jest.unstable_mockModule("../../services/db.service.js", () => ({
  DbService: {
    repository: {
      jobs: { update: mockUpdate, updateWhere: mockUpdateWhere },
    },
  },
}));

jest.unstable_mockModule("../../utils/redis.util.js", () => ({
  getRedisClient: () => ({
    publish: mockPublish,
    duplicate: () => ({ on: () => undefined }),
  }),
}));

const NOW = 1_800_000_000_000;
jest.unstable_mockModule("../../utils/system.util.js", () => ({
  SystemUtilities: { utc: { now: () => new Date(NOW) } },
}));

const { JobEventsService } =
  await import("../../services/job-events.service.js");

/** The patch object handed to `jobs.update`. */
const patchFor = (call = 0) =>
  mockUpdate.mock.calls[call][1] as Record<string, unknown>;

/** The event published to Redis. */
const eventFor = (call = 0) =>
  JSON.parse(mockPublish.mock.calls[call][1] as string) as Record<
    string,
    unknown
  >;

describe("JobEventsService.transition — DB patch (#441)", () => {
  beforeEach(() => {
    mockUpdate.mockReset().mockResolvedValue(undefined);
    mockPublish.mockReset().mockResolvedValue(1);
  });

  it("writes error: null when asked to clear it", async () => {
    await JobEventsService.transition("job-1", "active", {
      progress: 0,
      error: null,
    });

    const patch = patchFor();
    // The key must be PRESENT and null — `undefined` would be dropped by
    // Drizzle's SET builder and the stale text would survive.
    expect("error" in patch).toBe(true);
    expect(patch.error).toBeNull();
  });

  it("leaves the error column untouched when error is omitted", async () => {
    await JobEventsService.transition("job-1", "active", { progress: 0 });

    expect("error" in patchFor()).toBe(false);
  });

  it("persists attempts", async () => {
    await JobEventsService.transition("job-1", "active", {
      progress: 0,
      attempts: 2,
    });

    expect(patchFor().attempts).toBe(2);
  });

  it("does not touch attempts when omitted", async () => {
    await JobEventsService.transition("job-1", "active", { progress: 0 });

    expect("attempts" in patchFor()).toBe(false);
  });

  it("still stamps startedAt on active and completedAt on terminal statuses", async () => {
    await JobEventsService.transition("job-1", "active", { progress: 0 });
    expect(patchFor(0).startedAt).toBe(NOW);
    expect("completedAt" in patchFor(0)).toBe(false);

    await JobEventsService.transition("job-1", "failed", { error: "boom" });
    expect(patchFor(1).completedAt).toBe(NOW);
  });

  it("does not stamp completedAt on a non-terminal status", async () => {
    // The retry path writes `pending`, and a job about to run again must not
    // carry a completion time — today's premature `failed` produced a row
    // reading "completed at 18:35" and "active at 18:50".
    await JobEventsService.transition("job-1", "pending", {
      error: "attempt 1 failed",
    });

    expect("completedAt" in patchFor()).toBe(false);
  });

  it("publishes error as null rather than dropping the field", async () => {
    await JobEventsService.transition("job-1", "active", {
      progress: 0,
      error: null,
    });

    const event = eventFor();
    expect(event.error).toBeNull();
    expect(event.status).toBe("active");
  });

  // #1458
  it("persists and publishes error details on a failure transition", async () => {
    await JobEventsService.transition("job-1", "failed", {
      error: "refused",
      errorDetails: { fileNames: ["a.csv"] },
    });

    expect(patchFor().errorDetails).toEqual({ fileNames: ["a.csv"] });
    expect(eventFor().errorDetails).toEqual({ fileNames: ["a.csv"] });
  });

  it("publishes error details as null when none are given", async () => {
    await JobEventsService.transition("job-1", "failed", { error: "boom" });

    expect(eventFor().errorDetails).toBeNull();
  });

  it("publishes the error text on a failure transition", async () => {
    await JobEventsService.transition("job-1", "pending", {
      error: "Fetch failed",
    });

    expect(eventFor().error).toBe("Fetch failed");
  });

  // #1459: a job page opened while the job waited read its first fetch's
  // attempt count (0) after the job ran; the event carries the new count.
  it("publishes attempts when the transition sets them", async () => {
    await JobEventsService.transition("job-1", "active", {
      progress: 0,
      attempts: 2,
    });

    expect(eventFor().attempts).toBe(2);
  });

  it("publishes no attempts when the transition leaves them alone", async () => {
    await JobEventsService.transition("job-1", "completed", { progress: 100 });

    expect("attempts" in eventFor()).toBe(false);
  });
});

describe("JobEventsService.transitionIfNonTerminal (#391)", () => {
  beforeEach(() => {
    mockUpdate.mockReset().mockResolvedValue(undefined);
    mockUpdateWhere.mockReset();
    mockPublish.mockReset().mockResolvedValue(1);
  });

  /** The patch handed to `jobs.updateWhere` (second positional arg). */
  const wherePatch = (call = 0) =>
    mockUpdateWhere.mock.calls[call][1] as Record<string, unknown>;

  it("writes, stamps completedAt on failed, publishes, and returns true when the row is non-terminal", async () => {
    mockUpdateWhere.mockResolvedValue([{ id: "job-1" }]); // guarded write landed

    const did = await JobEventsService.transitionIfNonTerminal(
      "job-1",
      "failed",
      { error: "Stranded: test reason" }
    );

    expect(did).toBe(true);
    const patch = wherePatch();
    expect(patch.status).toBe("failed");
    expect(patch.completedAt).toBe(NOW);
    expect(patch.updated).toBe(NOW);
    expect(patch.error).toBe("Stranded: test reason");
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(eventFor().status).toBe("failed");
  });

  it("returns false and publishes nothing when a terminal status already stands", async () => {
    mockUpdateWhere.mockResolvedValue([]); // guard matched no row

    const did = await JobEventsService.transitionIfNonTerminal(
      "job-1",
      "failed",
      { error: "too late" }
    );

    // First terminal writer wins — a losing writer must not broadcast a
    // status the row never took.
    expect(did).toBe(false);
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it("still returns true when the publish throws — the row is the record of truth", async () => {
    mockUpdateWhere.mockResolvedValue([{ id: "job-1" }]);
    mockPublish.mockRejectedValue(new Error("redis is down"));

    // Redis being down is the very failure mode the caller (the stranded-job
    // sweep) exists to repair — the notification must never undo the repair.
    await expect(
      JobEventsService.transitionIfNonTerminal("job-1", "failed", {
        error: "x",
      })
    ).resolves.toBe(true);
  });

  it("publishes attempts when the guarded transition sets them (#1459)", async () => {
    mockUpdateWhere.mockResolvedValue([{ id: "job-1" }]);

    await JobEventsService.transitionIfNonTerminal("job-1", "active", {
      progress: 0,
      attempts: 3,
    });

    expect(eventFor().attempts).toBe(3);
  });

  it("matches transition's patch semantics: omitted error leaves the column untouched", async () => {
    mockUpdateWhere.mockResolvedValue([{ id: "job-1" }]);

    await JobEventsService.transitionIfNonTerminal("job-1", "active", {
      progress: 5,
    });

    const patch = wherePatch();
    expect("error" in patch).toBe(false);
    expect(patch.startedAt).toBe(NOW); // active stamps startedAt, like transition
  });
});

describe("JobEventsService.transitionUnlessCancelled (#1417)", () => {
  beforeEach(() => {
    mockUpdateWhere.mockReset();
    mockPublish.mockReset().mockResolvedValue(1);
  });

  const result = { recordsProcessed: 3, recordsFailed: 1, durationMs: 5 };

  it("writes and publishes when the row isn't cancelled", async () => {
    mockUpdateWhere.mockResolvedValueOnce([{ id: "job-1" }]);
    await expect(
      JobEventsService.transitionUnlessCancelled("job-1", "completed", {
        result,
      })
    ).resolves.toBe(true);
    expect(mockUpdateWhere).toHaveBeenCalledTimes(1);
    expect(mockPublish).toHaveBeenCalledTimes(1);
  });

  it("keeps a cancel, but stores the result on the cancelled row", async () => {
    mockUpdateWhere
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "job-1", progress: 15 }]);
    await expect(
      JobEventsService.transitionUnlessCancelled("job-1", "completed", {
        result,
      })
    ).resolves.toBe(false);
    expect(mockUpdateWhere).toHaveBeenCalledTimes(2);
    expect(mockUpdateWhere.mock.calls[1][1]).toEqual({
      result,
      updated: NOW,
    });
  });

  // #1422: the cancel's own event carried no result, so an open stream
  // learns the counts only from this one.
  it("publishes the stored result as a cancelled update", async () => {
    mockUpdateWhere
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "job-1", progress: 15 }]);
    await JobEventsService.transitionUnlessCancelled("job-1", "completed", {
      result,
    });
    expect(mockPublish).toHaveBeenCalledTimes(1);
    expect(mockPublish.mock.calls[0][0]).toBe("job:events:job-1");
    expect(eventFor()).toEqual({
      jobId: "job-1",
      status: "cancelled",
      progress: 15,
      error: null,
      result,
      timestamp: NOW,
    });
  });

  it("publishes nothing when the row wasn't cancelled after all", async () => {
    // The guard refused, but the row is no longer cancelled (nothing stored).
    mockUpdateWhere.mockResolvedValueOnce([]).mockResolvedValueOnce([]);
    await JobEventsService.transitionUnlessCancelled("job-1", "completed", {
      result,
    });
    expect(mockPublish).not.toHaveBeenCalled();
  });

  it("still returns false when that publish throws: the row holds the result", async () => {
    mockUpdateWhere
      .mockResolvedValueOnce([])
      .mockResolvedValueOnce([{ id: "job-1", progress: 15 }]);
    mockPublish.mockRejectedValueOnce(new Error("redis down"));
    await expect(
      JobEventsService.transitionUnlessCancelled("job-1", "completed", {
        result,
      })
    ).resolves.toBe(false);
  });

  it("writes nothing more when there's no result to keep", async () => {
    mockUpdateWhere.mockResolvedValueOnce([]);
    await JobEventsService.transitionUnlessCancelled("job-1", "pending", {
      error: "retrying",
    });
    expect(mockUpdateWhere).toHaveBeenCalledTimes(1);
  });
});
