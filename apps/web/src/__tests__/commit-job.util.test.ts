import { jest } from "@jest/globals";

import type { JobCompletionResult } from "../utils/job-stream.util";

type Connect = (path: string) => Promise<EventSource>;

const awaitJobCompletionMock =
  jest.fn<
    (
      connect: Connect,
      jobId: string,
      options?: { onProgress?: (percent: number) => void }
    ) => Promise<JobCompletionResult>
  >();

class JobFailedError extends Error {
  constructor(
    message: string,
    readonly status: "failed" | "cancelled",
    readonly details: Record<string, unknown> | null = null
  ) {
    super(message);
  }
}

jest.unstable_mockModule("../utils/job-stream.util", () => ({
  awaitJobCompletion: awaitJobCompletionMock,
  JobFailedError,
}));

const {
  commitAndAwait,
  COMMIT_FAILED_CODE,
  jobFailureAsApiError,
  splitJobError,
} = await import("../utils/commit-job.util");
const { ApiError } = await import("../utils/api.util");

const DRIFT = "Drift at 'warn' severity — region drift knobs require halt.";

type FetchJob = (
  id: string
) => Promise<{ status: string; error: string | null }>;

function deps(overrides: Partial<Parameters<typeof commitAndAwait>[0]> = {}) {
  return {
    enqueue: jest
      .fn<() => Promise<{ jobId: string; connectorInstanceId: string }>>()
      .mockResolvedValue({ jobId: "job-1", connectorInstanceId: "ci-1" }),
    connect: jest.fn<Connect>(),
    fetchJob: jest.fn<FetchJob>().mockRejectedValue(new Error("not expected")),
    connectorExists: jest
      .fn<(id: string) => Promise<boolean>>()
      .mockResolvedValue(false),
    onLanded: jest.fn(),
    pollIntervalMs: 0,
    ...overrides,
  };
}

// jobErrorText (#719) appends the root cause's code: "message | code: X".
const DRIFT_TEXT = `${DRIFT} | code: LAYOUT_PLAN_DRIFT_HALT`;

describe("splitJobError (#887)", () => {
  it.each([
    [DRIFT_TEXT, DRIFT, "LAYOUT_PLAN_DRIFT_HALT"],
    [DRIFT, DRIFT, "LAYOUT_PLAN_COMMIT_FAILED"],
    [
      "dup | detail: Key exists | code: DUPLICATE_KEY",
      "dup | detail: Key exists",
      "DUPLICATE_KEY",
    ],
    [
      "other side closed | code: UND_ERR_SOCKET",
      "other side closed",
      "UND_ERR_SOCKET",
    ],
    // Not an API-shaped code: keep the text whole, use the label.
    ["bad | code: 23505", "bad | code: 23505", "LAYOUT_PLAN_COMMIT_FAILED"],
    ["Job cancelled", "Job cancelled", "LAYOUT_PLAN_COMMIT_FAILED"],
  ])("splits %p", (text, message, code) => {
    expect(splitJobError(text)).toEqual({ message, code });
    expect(COMMIT_FAILED_CODE).toBe("LAYOUT_PLAN_COMMIT_FAILED");
  });
});

describe("splitJobError with a fallback code (#1458)", () => {
  it("uses the fallback when the text carries no code", () => {
    expect(splitJobError("Parse failed", "FILE_UPLOAD_PARSE_FAILED")).toEqual({
      message: "Parse failed",
      code: "FILE_UPLOAD_PARSE_FAILED",
    });
  });

  it("still prefers the text's own code", () => {
    expect(
      splitJobError(
        '"a.csv" has no data. | code: FILE_UPLOAD_PARSE_EMPTY',
        "FILE_UPLOAD_PARSE_FAILED"
      )
    ).toEqual({
      message: '"a.csv" has no data.',
      code: "FILE_UPLOAD_PARSE_EMPTY",
    });
  });
});

describe("jobFailureAsApiError (#1458)", () => {
  const EMPTY =
    '"template.csv" has no data. Add rows to it, or upload a different file.';

  it("turns a failed job into an ApiError under the job's own code", () => {
    const err = jobFailureAsApiError(
      new JobFailedError(`${EMPTY} | code: FILE_UPLOAD_PARSE_EMPTY`, "failed"),
      "FILE_UPLOAD_PARSE_FAILED"
    );
    expect(err).toBeInstanceOf(ApiError);
    expect(err).toMatchObject({
      message: EMPTY,
      code: "FILE_UPLOAD_PARSE_EMPTY",
    });
  });

  it("keeps the failed job's error details", () => {
    const err = jobFailureAsApiError(
      new JobFailedError(`${EMPTY} | code: FILE_UPLOAD_PARSE_EMPTY`, "failed", {
        fileNames: ["template.csv"],
      }),
      "FILE_UPLOAD_PARSE_FAILED"
    );
    expect(err).toMatchObject({ details: { fileNames: ["template.csv"] } });
  });

  it("labels a failure without a code with the fallback", () => {
    expect(
      jobFailureAsApiError(
        new JobFailedError("Job cancelled", "cancelled"),
        "FILE_UPLOAD_PARSE_FAILED"
      )
    ).toMatchObject({
      message: "Job cancelled",
      code: "FILE_UPLOAD_PARSE_FAILED",
    });
  });

  it("passes any other error through unchanged", () => {
    const other = new Error("Job wait aborted");
    expect(jobFailureAsApiError(other, "FILE_UPLOAD_PARSE_FAILED")).toBe(other);
  });
});

describe("commitAndAwait (#887)", () => {
  beforeEach(() => awaitJobCompletionMock.mockReset());

  it("doesn't settle before the job does, then returns the new connector", async () => {
    let finish!: (r: JobCompletionResult) => void;
    awaitJobCompletionMock.mockReturnValue(
      new Promise((resolve) => (finish = resolve))
    );
    const d = deps();
    let settled = false;
    const done = commitAndAwait(d).then((r) => {
      settled = true;
      return r;
    });
    await new Promise((r) => setTimeout(r, 0));
    expect(settled).toBe(false);
    finish({ result: null });
    await expect(done).resolves.toEqual({ connectorInstanceId: "ci-1" });
    expect(d.onLanded).toHaveBeenCalledTimes(1);
  });

  it("throws the job's error, under its own code, when it failed and the rollback removed the connector", async () => {
    awaitJobCompletionMock.mockRejectedValue(
      new JobFailedError(DRIFT_TEXT, "failed")
    );
    const d = deps();
    const err = await commitAndAwait(d).catch((e) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.code).toBe("LAYOUT_PLAN_DRIFT_HALT");
    expect(err.message).toBe(DRIFT);
    expect(d.connectorExists).toHaveBeenCalledWith("ci-1");
    expect(d.onLanded).not.toHaveBeenCalled();
  });

  it("lands on the connector when a failed or cancelled job left it in place", async () => {
    awaitJobCompletionMock.mockRejectedValue(
      new JobFailedError("Job cancelled", "cancelled")
    );
    const d = deps({
      connectorExists: jest
        .fn<(id: string) => Promise<boolean>>()
        .mockResolvedValue(true),
    });
    await expect(commitAndAwait(d)).resolves.toEqual({
      connectorInstanceId: "ci-1",
    });
    expect(d.onLanded).toHaveBeenCalledTimes(1);
  });

  it("lands on the connector when it can't tell whether the connector survived", async () => {
    awaitJobCompletionMock.mockRejectedValue(
      new JobFailedError(DRIFT, "failed")
    );
    const d = deps({
      connectorExists: jest
        .fn<(id: string) => Promise<boolean>>()
        .mockRejectedValue(new Error("network")),
    });
    await expect(commitAndAwait(d)).resolves.toEqual({
      connectorInstanceId: "ci-1",
    });
  });

  it("polls the job when the stream drops, and reports its real outcome", async () => {
    awaitJobCompletionMock.mockRejectedValue(
      new Error("SSE connection error while waiting for job")
    );
    const fetchJob = jest
      .fn<FetchJob>()
      .mockResolvedValueOnce({ status: "active", error: null })
      .mockResolvedValueOnce({ status: "failed", error: DRIFT_TEXT });
    const d = deps({ fetchJob });
    const err = await commitAndAwait(d).catch((e) => e);
    expect(fetchJob).toHaveBeenCalledTimes(2);
    expect(err).toBeInstanceOf(ApiError);
    expect(err.message).toBe(DRIFT);
    expect(err.code).toBe("LAYOUT_PLAN_DRIFT_HALT");
  });

  it("returns the connector when polling finds the job completed", async () => {
    awaitJobCompletionMock.mockRejectedValue(new Error("SSE dropped"));
    const d = deps({
      fetchJob: jest
        .fn<FetchJob>()
        .mockResolvedValue({ status: "completed", error: null }),
    });
    await expect(commitAndAwait(d)).resolves.toEqual({
      connectorInstanceId: "ci-1",
    });
    expect(d.onLanded).toHaveBeenCalledTimes(1);
  });

  it("falls back to the connector page when the job can't be read: never invites a duplicate commit", async () => {
    awaitJobCompletionMock.mockRejectedValue(new Error("SSE dropped"));
    const d = deps({ maxPollFailures: 3 });
    await expect(commitAndAwait(d)).resolves.toEqual({
      connectorInstanceId: "ci-1",
    });
    expect(d.fetchJob).toHaveBeenCalledTimes(3);
  });

  it("forwards progress from the job stream", async () => {
    awaitJobCompletionMock.mockResolvedValue({ result: null });
    const onProgress = jest.fn();
    const d = deps({ onProgress });
    await commitAndAwait(d);
    expect(awaitJobCompletionMock).toHaveBeenCalledWith(d.connect, "job-1", {
      onProgress,
    });
  });

  it("surfaces an enqueue failure as is, with nothing to wait for", async () => {
    const refusal = new ApiError("Locked", "ENTITY_LOCKED_BY_JOB", 409);
    const d = deps({
      enqueue: jest
        .fn<() => Promise<{ jobId: string; connectorInstanceId: string }>>()
        .mockRejectedValue(refusal),
    });
    await expect(commitAndAwait(d)).rejects.toBe(refusal);
    expect(awaitJobCompletionMock).not.toHaveBeenCalled();
  });
});
