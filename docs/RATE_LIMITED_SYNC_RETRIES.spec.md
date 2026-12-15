# Rate-limited sync retries — Spec

Pins the retry contract for an upstream 429 in REST API syncs and endpoint tools: when the request loop waits, when the job's retry is delayed, when the job ends, and what the user reads. Discovery: `docs/RATE_LIMITED_SYNC_RETRIES.discovery.md`. Issue: [#1310](https://github.com/EnterpriseBT/portal-ai/issues/1310).

## Key decisions (flag for review)

1. **Only a standard `Retry-After` header retries a 429** (seconds or HTTP-date, RFC 9110). Vendor headers (`X-RateLimit-*`, the draft IETF `RateLimit` fields) are never read.
2. **≤ 30 s waits in-request, at most 2 retries.** The sync then carries on from the same page. A longer wait ends the request loop.
3. **≤ 15 min delays the job's retry**, through a BullMQ Worker `backoffStrategy` that returns the upstream's wait. The 3-attempt budget and the `pending` bookkeeping (#441) are unchanged.
4. **Final on the first attempt** when there's no `Retry-After`, when it's longer than 15 min, or when this was the last attempt. The job is `failed` and the lock is released.
5. **Interactive callers never wait on a 429** (endpoint test, preview, sample). They answer `REST_API_RATE_LIMITED` at once.
6. **502, 503, 504 and network failures keep today's retries**, byte for byte.
7. **One message helper, in relative time.** The wait travels as `details.upstreamRetryAfterMs`, never `retryAfterSeconds`, which `HttpService.error` would turn into our own `Retry-After` header.
8. Enterprise leans carried forward: the in-request cap (30 s) bounds how long one org's rate-limited sync holds one of the worker's 2 slots. Waits longer than that release the slot. Every wait is bounded by constants beside the policy.

## Scope

### In scope
- The 429 branch of `withRetry`, plus a per-call policy for interactive callers.
- Conditional finality for `REST_API_RATE_LIMITED` in the sync processor.
- The Worker `backoffStrategy`, and per-type backoff for `connector_sync`.
- Messages, a troubleshooting entry, and the swagger description of the code.

### Out of scope
- Resuming from the page where a sync stopped (a retry starts at page 1).
- `Retry-After` on 503.
- Proactive throttling.
- Rate limits in Google Sheets, Excel or the geocoder.
- The `totalCount` probe (one unretried request, failure means "no total").

## Surface

### `apps/api/src/adapters/rest-api/retry.util.ts`

```ts
export interface RetryPolicy {
  maxRetries: number;          // unchanged: 5, for 502/503/504/network
  baseDelayMs: number;         // unchanged
  maxDelayMs: number;          // unchanged
  retryOnStatus: Set<number>;  // now {502, 503, 504}; 429 is handled by the fields below
  /** In-request retries of a 429 that carries a usable Retry-After. */
  rateLimitMaxRetries: number;     // sync 2 · interactive 0
  /** The longest Retry-After the request loop waits out. */
  rateLimitMaxWaitMs: number;      // sync 30_000 · interactive 0
}
export const DEFAULT_RETRY_POLICY: RetryPolicy;      // the sync policy above
export const INTERACTIVE_RETRY_POLICY: RetryPolicy;  // DEFAULT with rateLimit* = 0
export const RATE_LIMIT_JOB_MAX_WAIT_MS = 15 * 60_000;
export function parseRetryAfter(value: string | undefined, now?: number): number | null; // now exported
```

The 429 rule in `withRetry`, for each 429 caught:

| Retry-After | wait ≤ `rateLimitMaxWaitMs` and retries left | Outcome |
|---|---|---|
| absent / unparseable | n/a | throw at once: `REST_API_RATE_LIMITED`, no `upstreamRetryAfterMs` |
| parsed | yes | `sleep(wait)`, retry (consumes one of `rateLimitMaxRetries`) |
| parsed | no | throw at once: `REST_API_RATE_LIMITED`, `upstreamRetryAfterMs: wait` |

The 429 throw is `new ApiError(502, ApiCode.REST_API_RATE_LIMITED, rateLimitMessage({ retryAfterMs }), { ...err.details, attempts, upstreamRetryAfterMs? })`. Here `attempts` counts this request's tries, and `lastRetryAfter` is dropped. A 429 never consumes `maxRetries`, and 502/503/504/network never consume `rateLimitMaxRetries`.

### `apps/api/src/adapters/rest-api/rate-limit-message.util.ts` (new)

```ts
export function formatWait(ms: number): string;
//  < 90 s → "about a minute"; < 120 min → "about N minutes" (ceil); else "about N hours" (round)
export function rateLimitMessage(o: { retryAfterMs?: number; retrying?: boolean }): string;
```

| Case | Message |
|---|---|
| `retrying` | `The API's request limit was reached. It asked to wait {wait}, so the sync will retry automatically then.` |
| `retryAfterMs`, not retrying | `The API's request limit was reached. It asked to wait {wait} before trying again. If a full sync needs more requests than the API allows in that time, set a lower Max pages on the endpoint.` |
| neither | `The API's request limit was reached, and it didn't say how long to wait. Wait before trying again. If a full sync needs more requests than the API allows, set a lower Max pages on the endpoint.` |

### `apps/api/src/adapters/rest-api/fetch-first-page.util.ts`

`fetchOnePage(…, options: { skipRecordsExtraction?: boolean; retryPolicy?: RetryPolicy } = {})` passes `options.retryPolicy ?? DEFAULT_RETRY_POLICY` to `withRetry`. `fetchFirstPage` passes `INTERACTIVE_RETRY_POLICY`, since its only callers are the endpoint test (`rest-api.adapter.ts:1257`), preview (`:1469`) and sample (`:1671`). `streamFetchOnePage` keeps `DEFAULT_RETRY_POLICY` (sync only).

### `apps/api/src/queues/processors/connector-sync.processor.ts`

`runUnlessRefused(run, bullJob)` gains a rate-limit branch, found by the same 6-deep `cause` walk:

| Found `REST_API_RATE_LIMITED` with… | Throws |
|---|---|
| `upstreamRetryAfterMs ≤ RATE_LIMIT_JOB_MAX_WAIT_MS` **and** `attemptsMade + 1 < opts.attempts` | `new ApiError(502, REST_API_RATE_LIMITED, rateLimitMessage({ retryAfterMs, retrying: true }), { upstreamRetryAfterMs })`, **no `cause`**, so `jobErrorText` reads this message. Retryable. |
| anything else | `UnrecoverableError(original.message)` with `cause = original`. Final on this attempt. |

`FINAL_CODES` is unchanged, and the rate-limit branch is checked first.

### `apps/api/src/queues/sync-retry-backoff.util.ts` (new) + the worker

```ts
export const SYNC_BACKOFF_TYPE = "upstreamRetryAfter";
export const syncRetryBackoff: BackoffStrategy =
  (attemptsMade, _type, err) =>
    err instanceof ApiError && err.code === ApiCode.REST_API_RATE_LIMITED &&
    typeof (err.details as { upstreamRetryAfterMs?: unknown })?.upstreamRetryAfterMs === "number"
      ? (err.details as { upstreamRetryAfterMs: number }).upstreamRetryAfterMs
      : Math.round(2 ** (attemptsMade - 1) * 2000); // = today's exponential 2 s
```

- **`jobs.worker.ts`:** `new Worker(…, { connection, concurrency: 2, settings: { backoffStrategy: syncRetryBackoff } })`.
- **`services/jobs.service.ts`:** `queueOptions` adds `backoff: { type: SYNC_BACKOFF_TYPE }` for `connector_sync` only (a `BACKOFF_BY_TYPE` map beside `MAX_ATTEMPTS_BY_TYPE`). Every other type keeps the queue default.

### Copy and docs
- **`packages/core/src/content/troubleshooting.util.ts`:** a new entry. Symptom: "An API sync fails because the API's request limit was reached". Cause: the API limits how many requests a key can make in a period; a full sync makes one request per page, and Portals retries on its own only when the API says how long to wait, up to 15 minutes. Fix: wait for the time the message names (or until the API's window resets), then sync again; for a sync that needs more requests than the window allows, set a lower Max pages. Aliases: `rate limited`, `too many requests`, `429`, `request limit`, `REST_API_RATE_LIMITED`.
- **`api-codes.constants.ts:878-883`** and the swagger description at **`routes/api-endpoints.router.ts:1157`:** re-describe the code ("the upstream's request limit; retried only on its Retry-After").

## Migration
## Seed
None. No schema or seed change.

## TDD test plan

Run per package with `npm run test:unit -- --testPathPattern <file>` and `npm run test:integration -- --testPathPattern <file>`. Never call jest directly.

### api unit
- `__tests__/adapters/rest-api/retry.util.test.ts` (edit):
  - 429 with no header: 1 call, throws `REST_API_RATE_LIMITED`, no `upstreamRetryAfterMs`
  - `Retry-After: 5`, then 200: 2 calls, success
  - `Retry-After: 5` three times: 3 calls, then throws with `upstreamRetryAfterMs: 5000`
  - `Retry-After: 600`: 1 call, throws with `600000`
  - HTTP-date form inside and outside 30 s
  - `INTERACTIVE_RETRY_POLICY` with `Retry-After: 5`: 1 call
  - 503 ×6 unchanged, and a network failure unchanged
  - 429 then 503 then 200: each budget is counted separately
  - `parseRetryAfter`: seconds, date, past date → 0, garbage → null

  (≈ 12)
- `__tests__/adapters/rest-api/rate-limit-message.util.test.ts` (new): `formatWait` at 89 s, 90 s, 119 min, 120 min, and the three messages. (≈ 6)
- `__tests__/queues/processors/connector-sync.processor.test.ts` (edit): retrying branch (message, no cause, details), last attempt → final, > 15 min → final, no header → final, and `jobErrorText` of each. (≈ 5)
- `__tests__/queues/sync-retry-backoff.util.test.ts` (new): returns `upstreamRetryAfterMs`; otherwise 2000, 4000, … (≈ 3)
- `__tests__/services/jobs.service.test.ts` (edit, or the closest existing `queueOptions` test): `connector_sync` gets `backoff.type`, and others don't. (≈ 2)

### api integration
- `__integration__/queues/jobs.queue.integration.test.ts` (edit, real Redis): a `connector_sync`-typed job whose first attempt throws the retrying `ApiError` with `upstreamRetryAfterMs: 1500` runs its second attempt **≥ 1,500 ms** later, and the row is `pending` in between. This proves the error reaches `backoffStrategy` unwrapped. (≈ 2)
- `__integration__/connectors/rest-api.paginated.integration.test.ts` (edit): 429 with no header on page 2 → the sync throws `REST_API_RATE_LIMITED` after 2 fetches, with no retry of that page. The existing `retry-after: "0"` case still passes, because 0 s is within the in-request cap. (≈ 2)

### core
- `help-findability.test.ts` covers the new entry's aliases. Run `npm run test:unit -- --testPathPattern 'troubleshooting|help'`. (≈ 1)

**Totals ≈ 33 cases.**

## Acceptance criteria

- [ ] A 429 with no `Retry-After` fails the sync on its first attempt, after exactly one request for that page, with the "didn't say how long" message. The connector unlocks at once.
- [ ] A 429 with `Retry-After` ≤ 30 s is waited out in-request, and the sync continues from the same page.
- [ ] A 429 with `Retry-After` between 30 s and 15 min leaves the job `pending` with "…will retry automatically then", then retries after about that wait. It fails after 3 attempts at most.
- [ ] A 429 with `Retry-After` > 15 min fails on the first attempt, with a message naming the wait.
- [ ] Endpoint test, preview and sample never wait on a 429.
- [ ] 502, 503, 504 and network failures retry exactly as before.
- [ ] Help → Troubleshooting finds the entry by "rate limited", "429" and "too many requests".

## Risks & rollback

- **The backoff strategy never sees our error** (wrapped by BullMQ or the worker). This is detected by the queue integration test, which is slice 1's gate. Fallback: `syncRetryBackoff` walks `err.cause` the way `runUnlessRefused` does.
- **The "may be stuck" hint during a pending retry.** `STALE_JOB_HINT_MS` (15 min, from `startedAt ?? created`) can show for a minute or two in the worst case (a long first attempt, then a 15-min wait). This is accepted: it is copy, not behaviour, and the job detail shows the retry message.
- **Fail-closed toward the upstream.** A misparsed header means no retry (final), never a hammering loop. The safety cost is a user re-sync.
- **Rollback.** Revert the PR. No data or schema to unwind, and jobs queued with `backoff.type` "upstreamRetryAfter" need the strategy, so drain or redeploy together.

## Files touched

- edit `apps/api/src/adapters/rest-api/retry.util.ts`, `fetch-first-page.util.ts`
- new `apps/api/src/adapters/rest-api/rate-limit-message.util.ts`
- edit `apps/api/src/queues/processors/connector-sync.processor.ts`, `queues/jobs.worker.ts`, `services/jobs.service.ts`
- new `apps/api/src/queues/sync-retry-backoff.util.ts`
- edit `apps/api/src/constants/api-codes.constants.ts`, `routes/api-endpoints.router.ts` (doc text)
- edit `packages/core/src/content/troubleshooting.util.ts`
- tests as listed; new `release-notes/unreleased/1310-rate-limited-sync-retries.md` (`kind: fix`)

## Next step

`/plan 1310` writes `docs/RATE_LIMITED_SYNC_RETRIES.plan.md` in about 4 TDD slices on this branch:
1. The backoff strategy plus per-type backoff, gated by the queue integration test.
2. The request-loop 429 rule, `parseRetryAfter` export and message helper.
3. Processor finality, plus the interactive policy.
4. Help entry, code descriptions, the paginated integration case, and the release note.
