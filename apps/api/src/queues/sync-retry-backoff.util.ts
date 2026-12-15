import type { BackoffStrategy } from "bullmq";

import { ApiCode } from "../constants/api-codes.constants.js";

/**
 * #1310: the backoff type a `connector_sync` job is queued with. BullMQ only
 * consults the Worker's `backoffStrategy` for a type it doesn't know itself,
 * so this must never be "fixed" or "exponential".
 */
export const SYNC_BACKOFF_TYPE = "upstreamRetryAfter";

/** The queue default's delay (`jobs.queue.ts`): 2 s, doubling per attempt. */
const BASE_DELAY_MS = 2000;

/**
 * How long BullMQ waits before a sync job's next attempt. A rate-limited
 * attempt that carries the upstream's Retry-After (`upstreamRetryAfterMs`,
 * set by the sync processor only when it decided to retry) waits that long,
 * so the retry lands after the upstream's window resets instead of spending
 * requests inside it. Any other failure keeps the queue's exponential 2 s.
 */
export const syncRetryBackoff: BackoffStrategy = (attemptsMade, _type, err) => {
  const e = err as
    | { code?: unknown; details?: { upstreamRetryAfterMs?: unknown } }
    | undefined;
  const wait = e?.details?.upstreamRetryAfterMs;
  if (
    e?.code === ApiCode.REST_API_RATE_LIMITED &&
    typeof wait === "number" &&
    Number.isFinite(wait) &&
    wait >= 0
  ) {
    return wait;
  }
  return Math.round(2 ** (attemptsMade - 1) * BASE_DELAY_MS);
};
