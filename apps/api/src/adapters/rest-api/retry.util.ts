/**
 * Retry wrapper for REST API fetches.
 *
 * Wraps any `() => Promise<T>` and retries on:
 *
 *   - the transient statuses in `retryOnStatus` (502, 503, 504), and
 *   - **statusless `REST_API_FETCH_FAILED`**, a network-level failure
 *     that never produced an HTTP response (#435). A dropped keep-alive
 *     socket is ordinary upstream behaviour, not a permanent fault, and
 *     is the failure that actually kills long paginated syncs.
 *
 * These use exponential backoff (`baseDelayMs * 2^n`, capped at
 * `maxDelayMs`) up to `maxRetries`, then rethrow the underlying error with
 * `details.attempts` patched on.
 *
 * **A 429 is different (#1310).** A rate limit is a window, often an hour,
 * and every retry inside it spends a request that pushes the reset
 * further away. So a 429 is retried in-request only when the upstream
 * sends a standard `Retry-After` (seconds or HTTP-date; vendor headers are
 * never read) of at most `rateLimitMaxWaitMs`, and at most
 * `rateLimitMaxRetries` times. Otherwise it ends the loop at once as
 * `REST_API_RATE_LIMITED`, carrying the upstream's wait as
 * `details.upstreamRetryAfterMs` when it sent one, so the sync job can
 * decide whether to retry later (`connector-sync.processor.ts`). Not
 * `retryAfterSeconds`: `HttpService.error` turns that into *our* own
 * `Retry-After` header, which would throttle our client on the endpoint
 * test route.
 *
 * Non-`ApiError` throws and non-retryable statuses propagate immediately.
 */
import { ApiCode } from "../../constants/api-codes.constants.js";
import { ApiError } from "../../services/http.service.js";
import { rateLimitMessage } from "./rate-limit-message.util.js";

export interface RetryPolicy {
  /** Retries of a transient failure (`retryOnStatus`, network). */
  maxRetries: number;
  baseDelayMs: number;
  maxDelayMs: number;
  retryOnStatus: Set<number>;
  /** In-request retries of a 429 that carries a usable Retry-After. */
  rateLimitMaxRetries: number;
  /** The longest Retry-After the request loop waits out. */
  rateLimitMaxWaitMs: number;
}

/** A sync's requests: short rate-limit waits are worth keeping the page. */
export const DEFAULT_RETRY_POLICY: RetryPolicy = {
  maxRetries: 5,
  baseDelayMs: 250,
  maxDelayMs: 8000,
  retryOnStatus: new Set([502, 503, 504]),
  rateLimitMaxRetries: 2,
  rateLimitMaxWaitMs: 30_000,
};

/**
 * The endpoint test, preview and sample: someone is waiting on the answer,
 * so a 429 answers at once with the upstream's wait in the message.
 */
export const INTERACTIVE_RETRY_POLICY: RetryPolicy = {
  ...DEFAULT_RETRY_POLICY,
  rateLimitMaxRetries: 0,
  rateLimitMaxWaitMs: 0,
};

/**
 * The longest upstream wait a sync job's retry is delayed by (#1310).
 * Longer, the job fails and names the wait: holding the connector's lock
 * for longer costs the user more than a re-sync, and 15 minutes stays
 * inside the stranded-job and "may be stuck" thresholds.
 */
export const RATE_LIMIT_JOB_MAX_WAIT_MS = 15 * 60_000;

export interface RetryHooks {
  /** Called once per retry, *before* the wait completes. */
  onRetry?: (attempt: number, delayMs: number, status?: number) => void;
}

export async function withRetry<T>(
  fn: () => Promise<T>,
  policy: RetryPolicy = DEFAULT_RETRY_POLICY,
  hooks?: RetryHooks
): Promise<T> {
  let calls = 0;
  let transientRetries = 0;
  let rateLimitRetries = 0;

  for (;;) {
    try {
      calls++;
      return await fn();
    } catch (err) {
      if (!(err instanceof ApiError)) throw err;
      const details = err.details as
        | { status?: number; headers?: Record<string, string> }
        | undefined;
      const status = details?.status;

      if (status === 429) {
        const wait = parseRetryAfter(details?.headers?.["retry-after"]);
        if (
          wait !== null &&
          wait <= policy.rateLimitMaxWaitMs &&
          rateLimitRetries < policy.rateLimitMaxRetries
        ) {
          rateLimitRetries++;
          hooks?.onRetry?.(calls, wait, status);
          await sleep(wait);
          continue;
        }
        throw new ApiError(
          502,
          ApiCode.REST_API_RATE_LIMITED,
          rateLimitMessage(wait !== null ? { retryAfterMs: wait } : {}),
          {
            ...(err.details ?? {}),
            attempts: calls,
            ...(wait !== null ? { upstreamRetryAfterMs: wait } : {}),
          }
        );
      }

      // #435: a dropped socket never produced an HTTP response, so there
      // is no `status` to match against `retryOnStatus`. That absence is
      // the signal, not a reason to give up. Replay is safe even for a
      // POST carrying a cursor in `bodyTemplate`: a connector endpoint is
      // a data read by contract, and the request never reached a live
      // connection.
      const isNetworkFailure =
        status === undefined && err.code === ApiCode.REST_API_FETCH_FAILED;
      if (
        !isNetworkFailure &&
        (status === undefined || !policy.retryOnStatus.has(status))
      ) {
        throw err;
      }

      if (transientRetries >= policy.maxRetries) {
        // Re-throw the original code with attempts patched on.
        const exhausted = new ApiError(
          err.status ?? 502,
          err.code,
          err.message,
          { ...(err.details ?? {}), attempts: calls }
        );
        // Carry the original `cause` across the re-wrap: `jobErrorText`
        // walks `.cause` to build the job row's error text, so dropping it
        // would undo #435's cause preservation for exactly the failure
        // that reaches an operator.
        if (err.cause !== undefined) exhausted.cause = err.cause;
        throw exhausted;
      }

      const delay = Math.min(
        policy.baseDelayMs * 2 ** transientRetries,
        policy.maxDelayMs
      );
      transientRetries++;
      hooks?.onRetry?.(calls, delay, status);
      await sleep(delay);
    }
  }
}

/**
 * Parse a standard `Retry-After` header value (RFC 9110 §10.2.3) to
 * milliseconds.
 *
 *   - delta-seconds (`Retry-After: 30`) → milliseconds.
 *   - HTTP-date → `parsed - now`, floored at 0.
 *   - Anything else (including undefined) → null.
 */
export function parseRetryAfter(
  value: string | undefined,
  now: number = Date.now()
): number | null {
  if (value === undefined) return null;
  const trimmed = value.trim();
  if (trimmed === "") return null;
  if (/^\d+$/.test(trimmed)) {
    return parseInt(trimmed, 10) * 1000;
  }
  // A bare number that isn't delta-seconds ("-5", "1.5") is malformed, not
  // a date Date.parse would happily read as a year.
  if (/^[-+]?[\d.]+$/.test(trimmed)) return null;
  const parsed = Date.parse(trimmed);
  if (Number.isNaN(parsed)) return null;
  return Math.max(0, parsed - now);
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}
