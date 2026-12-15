# Rate-limited sync retries — Plan

**This plan implements the 429 retry contract for REST API syncs and endpoint tools in four TDD slices. The first slice proves the one unverified assumption: that BullMQ hands our error to a custom backoff strategy intact.**

Spec: `docs/RATE_LIMITED_SYNC_RETRIES.spec.md`. Discovery: `docs/RATE_LIMITED_SYNC_RETRIES.discovery.md`. Issue: #1310. It builds on #441 (`pending` between attempts), #931 and #1164 (the sync's `FINAL_CODES` / `runUnlessRefused`).

The 4 slices each sit behind a green test suite and leave the repo compilable. They land as **commits on `fix/1310-rate-limited-sync-retries`**: one fix, one PR.

Run tests from each package. Never invoke jest directly.

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern <file>
```

Each slice follows the same loop:
1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` in each touched package at the boundary.

Sequencing rationale:
1. **The backoff strategy goes first.** It is the design's load-bearing assumption (spec Risks), and it can be proven against real Redis before anything depends on it. On its own it changes nothing: the strategy only returns the upstream's wait when a sync job fails with `upstreamRetryAfterMs`, which nothing throws yet. Every other failure gets today's exponential delay.
2. **The request-loop rule and the message helper come next.** They are leaf logic in the adapter, with no queue dependency.
3. **Processor finality joins slices 1 and 2.** It turns the adapter's error into a retryable error (a delayed retry) or a final one. It also carries the interactive policy, because both change who waits on a 429.
4. **Docs and contract text come last:** the Help entry, the code descriptions, and the paginated integration case that only the full behaviour satisfies.

---

## Slice 1: the sync retry backoff

BullMQ asks `syncRetryBackoff` for the delay before a sync job's next attempt. It returns the upstream's wait when the error carries one, and today's exponential 2 s otherwise. `connector_sync` jobs are queued with this backoff type, including when they're redispatched.

**Files**

- New: `apps/api/src/queues/sync-retry-backoff.util.ts`. Holds `SYNC_BACKOFF_TYPE` and `syncRetryBackoff` (spec "sync-retry-backoff.util.ts").
- Edit: `apps/api/src/queues/jobs.worker.ts`. The Worker gets `settings: { backoffStrategy: syncRetryBackoff }`.
- Edit: `apps/api/src/services/jobs.service.ts`. Adds a `BACKOFF_BY_TYPE` map, and `queueOptions` sets `backoff` for `connector_sync`. `job-redispatch.service.ts:104` calls `queueOptions`, so a redispatched sync keeps the type. Without it, BullMQ throws "Unknown backoff strategy" on a missing strategy, or falls back to the default.
- New: `release-notes/unreleased/1310-rate-limited-sync-retries.md`. It has `kind: fix` and reads: "When an API limits how many requests a sync can make, the sync now waits for the time the API asks before retrying, instead of retrying at once, and says plainly what happened and what to do." This is the first slice that changes `apps/api/src`.

**Steps**

1. **Write the tests (spec: "sync-retry-backoff", "jobs.service", queue integration).** Run them; they fail.
   - `__tests__/queues/sync-retry-backoff.util.test.ts`: the upstream wait is returned; with no wait, the delays are 2000, then 4000; a non-`ApiError` gets the exponential delay.
   - `__tests__/services/jobs.service.test.ts`: `queueOptions` gives `connector_sync` the backoff type, and other types get no `backoff`.
   - `__integration__/queues/jobs.queue.integration.test.ts`: add a `connector_sync` job whose first attempt throws `ApiError(502, REST_API_RATE_LIMITED, …, { upstreamRetryAfterMs: 1500 })`. Its second attempt starts ≥ 1,500 ms after the first fails, and the row reads `pending` in between. This is the gate.
2. **Implement.** Turn the tests green.
3. Run lint and type-check.

**Done when:** the integration case passes against real Redis. If the error arrives wrapped, `syncRetryBackoff` walks `cause` (spec Risks fallback) and this slice says so in its commit.

**Risk:** this slice decides whether the design holds. If BullMQ serializes the error before calling the strategy (it shouldn't: `shouldRetryJob(err)` receives the thrown value), stop and go back to the spec.

---

## Slice 2: the request-loop 429 rule and the message helper

`withRetry` stops retrying a 429 except on a short `Retry-After`, and builds the user-facing message.

**Files**

- New: `apps/api/src/adapters/rest-api/rate-limit-message.util.ts`. Holds `formatWait` and `rateLimitMessage` (spec table).
- Edit: `apps/api/src/adapters/rest-api/retry.util.ts`. Covers:
  - `RetryPolicy` gains `rateLimitMaxRetries` and `rateLimitMaxWaitMs`.
  - 429 leaves `retryOnStatus`.
  - The spec's 429 decision table.
  - `INTERACTIVE_RETRY_POLICY` and `RATE_LIMIT_JOB_MAX_WAIT_MS`.
  - `parseRetryAfter` is exported.

**Steps**

1. **Write the tests (spec "retry.util", "rate-limit-message.util", ≈ 18 cases).** Run them; they fail.
   - Edit `__tests__/adapters/rest-api/retry.util.test.ts`. Update the existing 429-exhaustion and clamp cases, which assert today's behaviour, to the new contract.
   - New `__tests__/adapters/rest-api/rate-limit-message.util.test.ts`.
2. **Implement.** Turn the tests green.
3. **Run the adjacent suites.** `fetch.util`, `fetch-first-page.util` and `rest-api.*` unit tests stay green. A 0 s `Retry-After` is within the in-request cap, so the existing fixtures hold.
4. Run lint and type-check.

**Done when:** every 429 row in the spec's table is asserted, and 502/503/504/network are unchanged.

**Risk:** `rest-api.paginated.integration.test.ts` (`retry-after: "0"`) must stay green. If it doesn't, the cap logic is wrong, not the test.

---

## Slice 3: sync finality and interactive callers

The sync processor decides, per failed attempt, whether a rate-limited job is retried (the spec's first row) or final. Endpoint test, preview and sample never wait.

**Files**

- Edit: `apps/api/src/queues/processors/connector-sync.processor.ts`. `runUnlessRefused(run, bullJob)` gets the rate-limit branch, checked before `FINAL_CODES`.
- Edit: `apps/api/src/adapters/rest-api/fetch-first-page.util.ts`. `fetchOnePage` takes `options.retryPolicy`, and `fetchFirstPage` passes `INTERACTIVE_RETRY_POLICY`.

**Steps**

1. **Write the tests (spec "connector-sync.processor", ≈ 5, plus one interactive case).** Run them; they fail.
   - Edit `__tests__/queues/processors/connector-sync.processor.test.ts`. Cases: a retrying throw (message, no `cause`, `upstreamRetryAfterMs` kept); the last attempt is final; more than 15 min is final; no header is final. Each case also asserts what `jobErrorText` reads.
   - Edit the closest `fetch-first-page.util` test: `fetchFirstPage` makes one call for a 429 with `Retry-After: 5`.
2. **Implement.** Turn the tests green.
3. **Re-run the slice 1 integration case** to confirm the processor's error still reaches the strategy.
4. Run lint and type-check.

**Done when:** the spec's processor table is asserted and the interactive case passes.

**Risk:** `bullJob.opts.attempts` comes from the redispatch's remaining budget (`row.maxAttempts - spent`), so "last attempt" is read the same way `statusForFailedAttempt` reads it. Use the same expression and don't re-derive it.

---

## Slice 4: Help, contract text and the end-to-end case

**Files**

- Edit: `packages/core/src/content/troubleshooting.util.ts`. Adds the new entry and its aliases (spec "Copy and docs").
- Edit: `apps/api/src/constants/api-codes.constants.ts` and `apps/api/src/routes/api-endpoints.router.ts` (swagger text for `REST_API_RATE_LIMITED`).
- Edit: `apps/api/src/__tests__/__integration__/connectors/rest-api.paginated.integration.test.ts`. A 429 with no header on page 2 fails after 2 fetches.

**Steps**

1. **Write the tests (spec "core", the paginated integration case).** Run them; they fail where new behaviour is asserted.
   - `help-findability.test.ts` gets the aliases "rate limited", "429" and "too many requests".
   - Add the paginated case.
2. **Implement** the entry and the text. Rebuild core (`npm run build -w @portalai/core`) before running any API suite that reads the content.
3. Run lint and type-check in core and api. Run the core troubleshooting and permission-copy guards.

**Done when:** every acceptance criterion in the spec has a passing test, apart from the Help criterion, which is held by `help-findability` plus a smoke step.

---

## Sequence summary

| Slice | What lands | Gate |
|---|---|---|
| 1 | Backoff strategy, per-type backoff, release note | Queue integration test: a ≥ 1.5 s delayed retry, `pending` between attempts |
| 2 | Request-loop 429 rule, message helper | `retry.util` + message units; existing paginated `retry-after: 0` still green |
| 3 | Processor finality, interactive policy | Processor units; slice 1's integration case re-run |
| 4 | Troubleshooting entry, code text, paginated 429 case | Help findability; paginated integration |

## Cross-slice notes

- **Doc sync (root CLAUDE.md):**
  - User-visible failure mode → `troubleshooting.util.ts` (slice 4).
  - Release note → slice 1.
  - The API code's doc text → slice 4.
  - No glossary, FAQ, tool or prompt surface changes. No web component changes: the copy reaches the toast and job detail through `jobErrorText`.
- **Deploy ordering.** A `connector_sync` queued by this build carries `backoff.type: "upstreamRetryAfter"`, which only a worker with the strategy can retry. API and worker ship in one image, so this is safe. Note it in the PR body for rollback (spec Risks).
- **Stale core.** Slice 4 changes core content. Rebuild core before the API integration suite, and before any local smoke.
- **Smoke needs a 429 upstream.** No public API returns 429 on demand. `/smoke` will need a local stub (an endpoint that answers 429 with or without `Retry-After`), or a temporary low cap, as #1309 did. Decide that in `/smoke`, not here.

## Next step

Implementation starts on `fix/1310-rate-limited-sync-retries` once this plan is confirmed: slice 1 first, tests first, one commit per slice.
