# Cancel watchdog flaky test — Condensed design (#1463)

**Issue:** [EnterpriseBT/portal-ai#1463](https://github.com/EnterpriseBT/portal-ai/issues/1463) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The integration test "never signals a backend that isn't running the job's compute" reads `watchdog.fired()` once after a 0.6 s sleep. The watchdog sets `fired` before its `pg_cancel_backend` query and resets it when nothing was signalled, so a read that lands while a check's query runs sees `true`, and an unrelated PR fails the required Integration Tests check. Test-only change in `apps/api`.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `startCancelWatchdog` | `apps/api/src/queues/processors/compute-cancel-watchdog.util.ts` | `fired = true` before the signal query, `false` after it when no row was signalled. The order is deliberate: the compute may fail with the cancel before the query returns |
| The flaky test | `apps/api/src/__tests__/__integration__/services/bulk-transform-whole-source.integration.test.ts` ("never signals a backend…") | 50 ms ticks, one read after `pg_sleep(0.6)` |

## Decision — fix the read, not the watchdog

Changing the watchdog's order would break the guarantee the order exists for. Instead, the test stops the watchdog after the sleep (no new checks start) and waits up to 2 s for `fired()` to settle to `false`. The last in-flight check resets it when it signals nothing. A real wrongful signal leaves `fired` set, so the assertion still fails, and `pg_sleep(0.6)` resolving still proves the backend wasn't cancelled.

## Plan — 1 slice

- **Files:** edit the test above.
- **Tests:** `npm run test:integration -- --testPathPattern bulk-transform-whole-source` (from `apps/api`).

## Smoke (manual, against your dev stack)

1. Run the test file above 10 times in a row; every run passes.
2. Temporarily change the watchdog's signal query to drop the `application_name = …` condition, so it signals the backend. Run the test: it fails (the sleep is cancelled, or `fired()` stays `true`). Revert.

## Out of scope

- Any change to `compute-cancel-watchdog.util.ts`.
