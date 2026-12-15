/**
 * #1310: BullMQ asks `syncRetryBackoff` how long to wait before a sync job's
 * next attempt. A rate-limited attempt that carries the upstream's
 * Retry-After waits that long; anything else keeps the queue's exponential
 * 2 s backoff.
 */
import { describe, it, expect } from "@jest/globals";

import { ApiCode } from "../../constants/api-codes.constants.js";
import { ApiError } from "../../services/http.service.js";
import {
  SYNC_BACKOFF_TYPE,
  syncRetryBackoff,
} from "../../queues/sync-retry-backoff.util.js";

const rateLimited = (details: Record<string, unknown>) =>
  new ApiError(502, ApiCode.REST_API_RATE_LIMITED, "limited", details);

describe("syncRetryBackoff (#1310)", () => {
  it("names a type BullMQ doesn't already know", () => {
    expect(["fixed", "exponential"]).not.toContain(SYNC_BACKOFF_TYPE);
  });

  it("waits the upstream's Retry-After for a rate-limited attempt", () => {
    expect(
      syncRetryBackoff(
        1,
        SYNC_BACKOFF_TYPE,
        rateLimited({ upstreamRetryAfterMs: 90_000 })
      )
    ).toBe(90_000);
  });

  it("keeps the exponential 2 s backoff for any other failure", () => {
    const err = new Error("boom");
    expect(syncRetryBackoff(1, SYNC_BACKOFF_TYPE, err)).toBe(2000);
    expect(syncRetryBackoff(2, SYNC_BACKOFF_TYPE, err)).toBe(4000);
  });

  it("a rate limit without a usable wait falls back to the exponential delay", () => {
    expect(syncRetryBackoff(1, SYNC_BACKOFF_TYPE, rateLimited({}))).toBe(2000);
    expect(
      syncRetryBackoff(
        1,
        SYNC_BACKOFF_TYPE,
        rateLimited({ upstreamRetryAfterMs: "soon" })
      )
    ).toBe(2000);
  });

  it("ignores a wait on any other code", () => {
    const err = new ApiError(502, ApiCode.REST_API_FETCH_FAILED, "x", {
      upstreamRetryAfterMs: 90_000,
    });
    expect(syncRetryBackoff(1, SYNC_BACKOFF_TYPE, err)).toBe(2000);
  });
});
