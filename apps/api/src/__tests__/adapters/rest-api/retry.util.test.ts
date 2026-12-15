import {
  jest,
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
} from "@jest/globals";

import { ApiCode } from "../../../constants/api-codes.constants.js";
import { ApiError } from "../../../services/http.service.js";
import {
  withRetry,
  DEFAULT_RETRY_POLICY,
  INTERACTIVE_RETRY_POLICY,
  parseRetryAfter,
  type RetryPolicy,
} from "../../../adapters/rest-api/retry.util.js";

beforeEach(() => {
  jest.useFakeTimers();
});

afterEach(() => {
  jest.useRealTimers();
});

function fetchFailedError(
  status: number,
  headers: Record<string, string> = {}
): ApiError {
  return new ApiError(
    502,
    ApiCode.REST_API_FETCH_FAILED,
    `Endpoint returned HTTP ${status}`,
    { status, headers, url: "https://x.test" }
  );
}

describe("withRetry — happy paths", () => {
  it("returns on the first call when fn succeeds", async () => {
    const fn = jest.fn<() => Promise<string>>().mockResolvedValueOnce("ok");
    const result = await withRetry(fn);
    expect(result).toBe("ok");
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("retries with exponential backoff (250ms, 500ms) and succeeds on the 3rd attempt", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(fetchFailedError(502))
      .mockRejectedValueOnce(fetchFailedError(502))
      .mockResolvedValueOnce("ok");

    const onRetry = jest.fn();
    const promise = withRetry(fn, DEFAULT_RETRY_POLICY, { onRetry });

    // First failure → wait 250ms.
    await jest.advanceTimersByTimeAsync(250);
    // Second failure → wait 500ms.
    await jest.advanceTimersByTimeAsync(500);

    await expect(promise).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);

    expect(onRetry).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenNthCalledWith(1, 1, 250, 502);
    expect(onRetry).toHaveBeenNthCalledWith(2, 2, 500, 502);
  });

  it("honors a numeric Retry-After header on 429", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(fetchFailedError(429, { "retry-after": "3" }))
      .mockResolvedValueOnce("ok");

    const promise = withRetry(fn);
    await jest.advanceTimersByTimeAsync(3_000);
    await expect(promise).resolves.toBe("ok");
  });

  it("honors an HTTP-date Retry-After (~2s in the future)", async () => {
    const fixedNow = new Date("2026-05-23T12:00:00.000Z").getTime();
    jest.setSystemTime(fixedNow);
    const inTwoSeconds = new Date(fixedNow + 2_000).toUTCString();

    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(
        fetchFailedError(429, { "retry-after": inTwoSeconds })
      )
      .mockResolvedValueOnce("ok");

    const promise = withRetry(fn);
    await jest.advanceTimersByTimeAsync(2_000);
    await expect(promise).resolves.toBe("ok");
  });
});

describe("withRetry — error paths", () => {
  it("rethrows non-retryable status (e.g. 400) without retrying", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(400));

    await expect(withRetry(fn)).rejects.toMatchObject({
      code: ApiCode.REST_API_FETCH_FAILED,
      details: expect.objectContaining({ status: 400 }),
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("rethrows non-ApiError throws without retrying", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(new Error("plain"));

    await expect(withRetry(fn)).rejects.toThrow(/plain/);
    expect(fn).toHaveBeenCalledTimes(1);
  });

  it("after maxRetries on 5xx, rethrows REST_API_FETCH_FAILED with details.attempts", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(502));

    const policy: RetryPolicy = { ...DEFAULT_RETRY_POLICY, maxRetries: 5 };
    const promise = withRetry(fn, policy);
    promise.catch(() => {}); // prevent unhandled rejection warning while we step

    // 5 backoffs: 250, 500, 1000, 2000, 4000 (each capped at maxDelayMs).
    await jest.advanceTimersByTimeAsync(250);
    await jest.advanceTimersByTimeAsync(500);
    await jest.advanceTimersByTimeAsync(1_000);
    await jest.advanceTimersByTimeAsync(2_000);
    await jest.advanceTimersByTimeAsync(4_000);

    await expect(promise).rejects.toMatchObject({
      code: ApiCode.REST_API_FETCH_FAILED,
      details: expect.objectContaining({ attempts: 6, status: 502 }),
    });
    expect(fn).toHaveBeenCalledTimes(6);
  });
});

// ── #435: statusless (network-level) failures must retry ────────────────
//
// A dropped socket never produces an HTTP response, so the ApiError
// carries no `status`. The original gate read `status === undefined` as
// "not retryable" and threw on the first attempt — meaning the 5-retry
// budget only ever served failures that *did* get a response (429/5xx),
// while the failure mode actually seen in production (UND_ERR_SOCKET,
// "other side closed", ~1 per 330 requests) was always fatal.

/** What fetch.util throws when the connection drops: no `status`. */
function networkFailedError(cause = "UND_ERR_SOCKET: other side closed") {
  return new ApiError(
    502,
    ApiCode.REST_API_FETCH_FAILED,
    `Fetch failed: ${cause}`,
    {
      url: "https://x.test",
      cause,
      causeChain: [{ name: "SocketError", code: "UND_ERR_SOCKET" }],
    }
  );
}

describe("withRetry — statusless network failures (#435)", () => {
  it("retries a statusless REST_API_FETCH_FAILED and succeeds on the 3rd attempt", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(networkFailedError())
      .mockRejectedValueOnce(networkFailedError())
      .mockResolvedValueOnce("ok");

    const promise = withRetry(fn, DEFAULT_RETRY_POLICY);
    await jest.advanceTimersByTimeAsync(250);
    await jest.advanceTimersByTimeAsync(500);

    await expect(promise).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(3);
  });

  it("reports the retry through onRetry with no status", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(networkFailedError())
      .mockResolvedValueOnce("ok");

    const onRetry = jest.fn();
    const promise = withRetry(fn, DEFAULT_RETRY_POLICY, { onRetry });
    await jest.advanceTimersByTimeAsync(250);
    await expect(promise).resolves.toBe("ok");

    expect(onRetry).toHaveBeenCalledTimes(1);
    expect(onRetry).toHaveBeenNthCalledWith(1, 1, 250, undefined);
  });

  it("rethrows with details.attempts after the budget is exhausted", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(networkFailedError());

    const promise = withRetry(fn, DEFAULT_RETRY_POLICY);
    const assertion = expect(promise).rejects.toMatchObject({
      code: ApiCode.REST_API_FETCH_FAILED,
      details: expect.objectContaining({
        attempts: 6,
        cause: "UND_ERR_SOCKET: other side closed",
      }),
    });
    // 250 + 500 + 1000 + 2000 + 4000 = 7750ms of backoff across 5 retries.
    await jest.advanceTimersByTimeAsync(10_000);
    await assertion;
    expect(fn).toHaveBeenCalledTimes(6);
  });

  it("preserves the cause chain through the rethrow so the log stays diagnostic", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(networkFailedError());
    const promise = withRetry(fn, DEFAULT_RETRY_POLICY);
    const captured = promise.catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(10_000);
    const err = await captured;
    expect(
      (err as { details: { causeChain: unknown[] } }).details.causeChain
    ).toEqual([expect.objectContaining({ code: "UND_ERR_SOCKET" })]);
  });

  it("carries ApiError.cause across the exhausted rethrow (formatJobError reads it)", async () => {
    const original = new TypeError("fetch failed");
    const err = networkFailedError();
    err.cause = original;
    const fn = jest.fn<() => Promise<string>>().mockRejectedValue(err);

    const promise = withRetry(fn, DEFAULT_RETRY_POLICY);
    const captured = promise.catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(10_000);

    expect(((await captured) as { cause?: unknown }).cause).toBe(original);
  });

  it("does NOT retry a statusless error of a different code", async () => {
    const fn = jest.fn<() => Promise<string>>().mockRejectedValue(
      new ApiError(500, ApiCode.REST_API_TRANSFORM_FAILED, "bad jsonata", {
        url: "https://x.test",
      })
    );
    await expect(withRetry(fn, DEFAULT_RETRY_POLICY)).rejects.toMatchObject({
      code: ApiCode.REST_API_TRANSFORM_FAILED,
    });
    expect(fn).toHaveBeenCalledTimes(1);
  });
});

// ── #1310: a 429 retries only on the upstream's own Retry-After ─────────
//
// An hourly limit can't be waited out in seconds, and every retry inside
// the window spends a request that pushes the reset further away. So a 429
// waits in-request only when the upstream says how long and that's short;
// otherwise it ends the request loop at once, carrying the wait (if any) for
// the job to decide on.

describe("withRetry — 429 contract (#1310)", () => {
  it("a 429 with no Retry-After throws at once, with no wait to carry", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(429));

    const err = (await withRetry(fn).catch((e: unknown) => e)) as ApiError;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(err.code).toBe(ApiCode.REST_API_RATE_LIMITED);
    expect(err.details).toMatchObject({ status: 429, attempts: 1 });
    expect(err.details).not.toHaveProperty("upstreamRetryAfterMs");
    expect(err.message).toMatch(/didn't say how long/);
  });

  it("an unparseable Retry-After counts as none", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(429, { "retry-after": "soon-ish" }));

    const err = (await withRetry(fn).catch((e: unknown) => e)) as ApiError;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(err.details).not.toHaveProperty("upstreamRetryAfterMs");
  });

  it("waits out a short Retry-After and carries on", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(fetchFailedError(429, { "retry-after": "5" }))
      .mockResolvedValueOnce("ok");

    const onRetry = jest.fn();
    const promise = withRetry(fn, DEFAULT_RETRY_POLICY, { onRetry });
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(promise).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(2);
    expect(onRetry).toHaveBeenCalledWith(1, 5_000, 429);
  });

  it("retries a short Retry-After at most twice, then throws with the wait", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(429, { "retry-after": "5" }));

    const captured = withRetry(fn).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(10_000);
    const err = (await captured) as ApiError;
    expect(fn).toHaveBeenCalledTimes(3);
    expect(err.code).toBe(ApiCode.REST_API_RATE_LIMITED);
    expect(err.details).toMatchObject({
      attempts: 3,
      upstreamRetryAfterMs: 5_000,
    });
  });

  it("a Retry-After past 30 s ends the loop at once, carrying the wait", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(429, { "retry-after": "600" }));

    const err = (await withRetry(fn).catch((e: unknown) => e)) as ApiError;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(err.details).toMatchObject({ upstreamRetryAfterMs: 600_000 });
    expect(err.message).toMatch(/about 10 minutes before trying again/);
  });

  it("reads the HTTP-date form inside and outside the in-request cap", async () => {
    const fixedNow = new Date("2026-05-23T12:00:00.000Z").getTime();
    jest.setSystemTime(fixedNow);
    const at = (s: number) => new Date(fixedNow + s * 1000).toUTCString();

    const short = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(fetchFailedError(429, { "retry-after": at(20) }))
      .mockResolvedValueOnce("ok");
    const promise = withRetry(short);
    await jest.advanceTimersByTimeAsync(20_000);
    await expect(promise).resolves.toBe("ok");

    jest.setSystemTime(fixedNow);
    const long = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(429, { "retry-after": at(120) }));
    const err = (await withRetry(long).catch((e: unknown) => e)) as ApiError;
    expect(long).toHaveBeenCalledTimes(1);
    expect(err.details).toMatchObject({ upstreamRetryAfterMs: 120_000 });
  });

  it("the interactive policy never waits on a 429", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(429, { "retry-after": "5" }));

    const err = (await withRetry(fn, INTERACTIVE_RETRY_POLICY).catch(
      (e: unknown) => e
    )) as ApiError;
    expect(fn).toHaveBeenCalledTimes(1);
    expect(err.details).toMatchObject({ upstreamRetryAfterMs: 5_000 });
  });

  it("the interactive policy still retries a 503 like the sync does", () => {
    expect(INTERACTIVE_RETRY_POLICY.maxRetries).toBe(
      DEFAULT_RETRY_POLICY.maxRetries
    );
    expect(INTERACTIVE_RETRY_POLICY.retryOnStatus).toEqual(
      DEFAULT_RETRY_POLICY.retryOnStatus
    );
  });

  it("a 503 still gets its 5 retries", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValue(fetchFailedError(503, { "retry-after": "1" }));

    const captured = withRetry(fn).catch((e: unknown) => e);
    await jest.advanceTimersByTimeAsync(10_000);
    const err = (await captured) as ApiError;
    expect(fn).toHaveBeenCalledTimes(6);
    expect(err.code).toBe(ApiCode.REST_API_FETCH_FAILED);
  });

  it("counts the 429 and transient budgets separately", async () => {
    const fn = jest
      .fn<() => Promise<string>>()
      .mockRejectedValueOnce(fetchFailedError(429, { "retry-after": "1" }))
      .mockRejectedValueOnce(fetchFailedError(503))
      .mockRejectedValueOnce(fetchFailedError(429, { "retry-after": "1" }))
      .mockRejectedValueOnce(fetchFailedError(503))
      .mockResolvedValueOnce("ok");

    const promise = withRetry(fn);
    await jest.advanceTimersByTimeAsync(5_000);
    await expect(promise).resolves.toBe("ok");
    expect(fn).toHaveBeenCalledTimes(5);
  });
});

describe("parseRetryAfter (#1310)", () => {
  const now = new Date("2026-05-23T12:00:00.000Z").getTime();

  it("reads delta-seconds", () => {
    expect(parseRetryAfter("30", now)).toBe(30_000);
  });

  it("reads an HTTP-date relative to now", () => {
    expect(parseRetryAfter(new Date(now + 90_000).toUTCString(), now)).toBe(
      90_000
    );
  });

  it("floors a past date at 0", () => {
    expect(parseRetryAfter(new Date(now - 5_000).toUTCString(), now)).toBe(0);
  });

  it("returns null for nothing usable", () => {
    expect(parseRetryAfter(undefined, now)).toBeNull();
    expect(parseRetryAfter("", now)).toBeNull();
    expect(parseRetryAfter("soon", now)).toBeNull();
    expect(parseRetryAfter("-5", now)).toBeNull();
  });
});
