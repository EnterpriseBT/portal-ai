# Rate-limited sync retries — Discovery

**Issue:** [EnterpriseBT/portal-ai#1310](https://github.com/EnterpriseBT/portal-ai/issues/1310)

**Why this exists.** When an upstream API answers 429, a REST API sync retries each request 5 more times within about 16 s. The queue then re-runs the whole job twice more, a few seconds apart, and each run starts again from page 1. An hourly limit (NASA's 1,000 requests per rolling hour) can't be waited out in seconds, so every retry spends requests that push the reset further away. The connector stays locked throughout, and the final error ("Upstream rate-limited after 6 attempts") tells the user nothing they can act on.

The agreed direction on the issue: retry automatically **only** when the upstream sends a standard `Retry-After` header, and then at the time it names. Without one, fail once, as final. Never read vendor headers. Say plainly what happened and what to do. This doc decides where each of those lives. It is the **retry contract** for a rate-limited sync: when a 429 waits in-request, when it delays the job, and when it ends the job.

## The current shape

### Request-level retry

| Piece | Location | Today |
|---|---|---|
| Policy | `apps/api/src/adapters/rest-api/retry.util.ts:38` | `DEFAULT_RETRY_POLICY` `{maxRetries: 5, baseDelayMs: 250, maxDelayMs: 8000, retryOnStatus: {429, 502, 503, 504}}` |
| Loop | `retry.util.ts:50-104` | retries those statuses and statusless `REST_API_FETCH_FAILED` (#435). A 429 waits `Retry-After`, clamped to `maxDelayMs * 2` = 16 s (`:96-100`); with no header, exponential backoff |
| Exhaustion | `retry.util.ts:107-119` | a 429 rethrows as `502 REST_API_RATE_LIMITED`, "Upstream rate-limited after 6 attempts", with `details.attempts` and `lastRetryAfter` |
| Header parse | `retry.util.ts:143` `parseRetryAfter` | seconds or HTTP-date, floored at 0. Module-private |
| Header capture | `fetch.util.ts:125`, `collectHeaders` `:266` | keys lowercased, so `retry-after` is present. A non-OK response throws `502 REST_API_FETCH_FAILED` with `{status, headers}` (`:135`) |

There are only two `withRetry` call sites, both in `fetch-first-page.util.ts`:
- **`:140` `fetchOnePage`:** the paged sync (`rest-api.adapter.ts:653,665`), `fetchFirstPage`, the endpoint test (`rest-api.adapter.ts:1257`), preview and sample (`:1469`, `:1671`), and GraphQL endpoints.
- **`:336` `streamFetchOnePage`:** the streaming sync's initial fetch.

The `totalCount` probe calls `fetchJson` without retrying, and treats any failure as "no total" (`probeGrandTotal`, `rest-api.adapter.ts:386-414`). No other connector, the geocoder or any tool uses this util or reads `Retry-After`.

### Job-level retry and finality

| Piece | Location | Today |
|---|---|---|
| Queue defaults | `apps/api/src/queues/jobs.queue.ts:28-30` | `attempts: 3`, `backoff: {type: "exponential", delay: 2000}`. Per-type `MAX_ATTEMPTS_BY_TYPE` in `services/jobs.service.ts:37` (only `layout_plan_commit: 1`) |
| Final codes (worker) | `queues/jobs.worker.ts:138-142` | `FINAL_JOB_ERROR_CODES` → `UnrecoverableError` |
| Attempt status | `jobs.worker.ts:149` `statusForFailedAttempt` | `pending` while budget remains, else `failed`. Each attempt sets `active` and clears `error` (`:206-224`) |
| Final codes (sync) | `queues/processors/connector-sync.processor.ts:74-82` | `FINAL_CODES` (URL blocked, four pagination codes). `runUnlessRefused` walks `cause` 6 deep and throws `UnrecoverableError` with `cause` kept |
| Instance lock | `connector-sync.processor.ts:147` | `SyncLockService.withInstanceLock` around the sync |

Nothing in `apps/api/src` delays its own retry today. The installed BullMQ is **5.81.4**, which ships `DelayedError`, `job.moveToDelayed(timestamp, token)` and a Worker-level `settings.backoffStrategy`. The processor isn't passed the job's lock `token` today.

### While a retry is pending

- **Lock.** A failed attempt with budget left leaves the row `pending`, which is non-terminal (`db/repositories/jobs.repository.ts:29`). The connector's lock scope (`JOB_LOCK_SCOPES`, `packages/core/src/models/job.model.ts:890`) therefore stays held: `enqueueExclusive` (`services/job-lock.service.ts:384`) answers `409 ENTITY_LOCKED_BY_JOB`, and sync doesn't pass `onSameJob: "reuse"`. **Cancel** is the only way out.
- **Stranded-job sweep.** `JobReconciliationService.sweepStrandedJobs` (`services/job-reconciliation.service.ts:54`) reaps only a row that is stale (`JOB_STRANDED_THRESHOLD_MS`, 15 min) **and** missing from BullMQ. A delayed BullMQ job still exists, so it is safe from reaping.
- **UI.** `ConnectorInstanceLockAlert.component.tsx:24` uses `STALE_JOB_HINT_MS` (15 min), measured from `startedAt ?? created`, to label a job "may be stuck". `JobDetail.view.tsx` shows attempts (`:125`) and `error` (`:157`), and has no "retrying at" state.
- **No scheduler.** Syncs only start from a user action (`services/sync.service.ts:182`). Maintenance crons don't sync (`queues/maintenance.queue.ts:83-127`).

### What the user sees

`utils/job-error-text.util.ts:102` (`jobErrorText`) renders the root cause as `message | code: X`. The sync toast shows it on `failed` (`apps/web/src/utils/use-connector-instance-sync.util.ts:213`, `ConnectorInstanceSyncFeedback.component.tsx:213-235`). Troubleshooting has REST sync entries (`troubleshooting.util.ts:287`, `:307`, `:324`, `:341`), but nothing for an upstream rate limit.

## The design space

### Decision 1: where a `Retry-After` wait happens

- **A. Always at the job level.** Any 429 leaves the request loop at once. With `Retry-After`, the job's next attempt is delayed until that time.
- **B. Short waits in-request, long waits at the job level.** A `Retry-After` up to a short in-request cap is waited out inside the request loop. The sync then carries on from the same page. A longer one ends the attempt and delays the job's retry.
- **C. Only in-request**, with a longer cap. One worker slot is held for the whole wait.

| | A | B | C |
|---|---|---|---|
| Pages already fetched | lost: the retry starts at page 1 | **kept** for short waits | kept |
| Requests spent | a re-run of every page | none extra for short waits | none extra |
| Worker slot held | no | only up to the short cap | **yes, for the whole wait** (noisy neighbour) |
| Matches the issue | yes | yes ("rather than retrying in-request past a short cap") | no |

**Lean: B, with an in-request cap of 30 s.** Per-second and per-minute limits (the common short `Retry-After`) recover without restarting at page 1, and an hourly limit doesn't tie up a worker slot. 30 s stays in line with the up-to-16 s waits the loop already does.

### Decision 2: how the job's retry is delayed

- **A. `DelayedError` + `job.moveToDelayed(retryAt, token)`.** The attempt parks itself. This needs the lock token plumbed into the processor, and a worker catch that doesn't count it as a failure. Whether BullMQ counts the parked run as an attempt needs checking.
- **B. A Worker `settings.backoffStrategy`, with sync jobs on `backoff: {type: "rateLimit"}`.** The failed attempt is an ordinary failure: `statusForFailedAttempt` writes `pending` and the budget of 3 applies. BullMQ asks the strategy for the delay, and the strategy reads the wait from the error (`details.retryAfterMs`). Any other error keeps the current exponential 2 s.
- **C. No automatic job retry. Fail final and name the time.**

| | A | B | C |
|---|---|---|---|
| Plumbing | token into the processor, a new worker branch | one strategy function + per-type backoff | none |
| Attempt accounting | needs checking | **unchanged** (`pending`, attempts N/3, then `failed`) | n/a |
| Retries on Retry-After | yes | yes | no (the issue wants it to) |

**Lean: B.** It uses the attempt bookkeeping that #441 already made correct. The retry budget (3) bounds a misbehaving upstream that keeps sending `Retry-After`, and the change is one function plus a per-type option.

### Decision 3: the ceiling on a job-level wait

- **A. 15 minutes:** the existing stale threshold (`JOB_STRANDED_THRESHOLD_MS`, `STALE_JOB_HINT_MS`). A longer `Retry-After` ends the job as final, naming when to try again.
- **B. 1 hour:** this covers hourly windows such as NASA's. It holds the connector lock for up to an hour, so the lock alert needs a "waiting to retry" state instead of "may be stuck".
- **C. No ceiling.**

**Lean: A, 15 minutes.** An automatic retry is only worth having when it's close. Holding the lock (no edit, no re-sync, only Cancel) for an hour on a user-started sync costs more than asking the user to sync again, and the message tells them when. It also keeps every wait inside the existing stale thresholds, so neither the sweep nor the "may be stuck" hint needs a new state.

### Decision 4: the message

**Lean:** `REST_API_RATE_LIMITED` stays the code, with a message built in one place, a `rateLimitMessage({ retryAfterMs, final })` helper beside `withRetry`:
- With `Retry-After`, ending the job: "The API's request limit was reached. It asked to wait about N minutes before trying again. If a full sync needs more requests than the API allows in that time, set a lower Max pages."
- Without `Retry-After`: "The API's request limit was reached. Wait before syncing again; the API didn't say for how long. If a full sync needs more requests than the API allows, set a lower Max pages."
- On a delayed retry, the row's `error` for the pending attempt reads "…retrying automatically in about N minutes."

The message uses **relative** time, because the worker doesn't know the user's timezone. The wait goes on the error as `details.upstreamRetryAfterMs`, not `retryAfterSeconds`: `HttpService.error` turns that field into **our** `Retry-After` header, which would wrongly throttle our own client on the endpoint test and preview routes.

## Tradeoff comparison

|  | D1: B (30 s in-request) | D2: B (backoffStrategy) | D3: A (15 min ceiling) | D4 (one message helper) |
|---|---|---|---|---|
| Changes the retry contract | yes | yes | yes | no |
| Touches web | no | no | no | no (copy flows through `jobErrorText`) |
| New job state or UI | no | no | no | no |
| Spread to spec | yes | yes | yes | yes |

## Recommendation

1. A 429 is retried in-request only when it carries a parseable `Retry-After` of **30 s or less**, at most twice. A 429 with no `Retry-After`, or with a longer one, ends the request loop at once as `REST_API_RATE_LIMITED`, with `details.upstreamRetryAfterMs` when the header was sent.
2. 502, 503, 504 and network failures keep today's retries unchanged.
3. Interactive callers (endpoint test, preview, sample) never wait in-request on a 429. They answer `REST_API_RATE_LIMITED` at once, with the same message.
4. A sync job that fails `REST_API_RATE_LIMITED` with `upstreamRetryAfterMs` ≤ **15 min** is retried by BullMQ after that wait, through a Worker `backoffStrategy` (sync jobs use `backoff: {type: "rateLimit"}`). Without the header, or beyond 15 min, it is final (`FINAL_CODES` in the sync processor, conditionally).
5. The messages come from one helper and use relative time. Help gains a troubleshooting entry: "An API sync fails because the API's request limit was reached."
6. `parseRetryAfter` is exported. Vendor headers (`X-RateLimit-*`, the draft IETF `RateLimit` fields) are never read.

## Open questions

1. **Should a 503 with `Retry-After` follow the same rule?** RFC 9110 allows it on 503 too. Lean: no. The issue is about rate limits, and 503 keeps its transient retry. A 503 that names a long wait is rare enough for a follow-up.
2. **Does the `totalCount` probe's request count matter?** It spends one request before page 1 on every attempt, and its 429 is swallowed as "no total". Lean: leave it. It's one request, and it doesn't retry.
3. **Can the strategy read our `ApiError.details` after BullMQ's serialization?** BullMQ hands `backoffStrategy` the thrown error, but `UnrecoverableError` and the worker's rethrow may wrap it. Lean: the strategy walks `cause` the way `runUnlessRefused` does. The plan's first slice proves it with a queue integration test before anything builds on it.
4. **How should the sync toast show a pending retry?** The toast renders on `failed`. A pending retry keeps the SSE stream open with the job `pending`. Lean: no new UI. The lock alert and job detail already show the row's `error` ("retrying automatically in about N minutes"), and the toast resolves on the final outcome.

## Enterprise-scale considerations

- **Concurrency & correctness.** The delayed retry is BullMQ's own (no timer of ours), so it survives a worker restart and runs on whichever ECS task picks it up. `withInstanceLock` is taken per attempt, as now. Lean: no new coordination.
- **Accuracy & auditability.** N/A because nothing is billed or ledgered. The job row keeps each attempt's error and the attempt count.
- **Failure modes.** This fails closed toward the upstream: no header means no retry, and a long wait means a final failure, so we never hammer a rate-limited API. A Redis outage loses the delayed job like any other, and the existing reconciliation sweep reaps it. Lean: acceptable.
- **Scale & unbounded growth.** Bounded: at most 2 in-request retries of ≤ 30 s each, and at most 3 job attempts of ≤ 15 min each. Lean: these caps are constants beside the policy.
- **Multi-tenancy.** The 30 s in-request cap limits how long one org's rate-limited sync holds a shared worker slot. Waits longer than that release the slot. Lean: this is the noisy-neighbour bound.
- **Contract stability.** `upstreamRetryAfterMs` is the one new field, and the ceilings are policy inputs, so a tier could raise them later. Lean: no other surface changes.
- **Data lifecycle.** N/A because nothing is stored beyond the job row.

## What this doesn't decide

- **Resuming a sync from the page where it stopped.** A job retry still starts at page 1. This is out of scope on the issue, and it's a much larger change (cursor persistence).
- **Vendor rate-limit headers.** Declined on the issue: their meaning varies by API.
- **Throttling proactively to stay under a known limit** (requests per second per connector). That's a feature, not this bug.
- **Rate limits in Google Sheets, Excel or the geocoder.** None of them use this retry util, and nothing has reported a problem with them.

## Next step

`/spec 1310` writes `docs/RATE_LIMITED_SYNC_RETRIES.spec.md`: the retry contract above as a decision table (status × header × wait → in-request / delayed / final), the message strings, and the acceptance criteria. `/plan 1310` slices it test-first:
1. `parseRetryAfter` export plus the request-loop rule.
2. The `backoffStrategy` and conditional finality, proven by a queue integration test.
3. The message helper, interactive paths and Help entry.
4. Updating `rest-api.paginated.integration.test.ts`'s 429 case, which relies on today's in-request retry.
