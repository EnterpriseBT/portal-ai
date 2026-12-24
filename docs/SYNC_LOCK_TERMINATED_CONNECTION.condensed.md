# A terminated lock connection — Condensed design (#1429)

**Issue:** [EnterpriseBT/portal-ai#1429](https://github.com/EnterpriseBT/portal-ai/issues/1429) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Every session advisory lock holds a connection reserved from the shared pool, runs `pg_advisory_unlock` on it in `finally`, then `release()`s it. If an operator, a failover or an idle timeout terminates that backend while the lock is held, two things go wrong. The unlock writes to a closed socket, and postgres.js throws a `TypeError` outside any promise, which crashes the API. And once released, the connection carries the killed session's `57P01` back into the pool, where it fails whichever request reconnects it next. #1417 hit both on its compute and fixed them with a one-connection client of its own (`openDedicatedConnection`), ended however the work ends. This applies the same fix to the locks. Package: `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `reserveConnection` | `apps/api/src/db/client.ts:62` | `connection.reserve()` from the 10-connection pool |
| `openDedicatedConnection` | `apps/api/src/db/client.ts:74` | one-connection client outside the pool (#1417); caller `end()`s it |
| `withAdvisoryLockWait` | `apps/api/src/services/sync-lock.service.ts:249` | wait lock; `withInstanceLockWait` (layout-plan commit) and bulk action use it |
| `withAdvisoryLock` | `apps/api/src/services/sync-lock.service.ts:308` | try lock; `withInstanceLock` (sync), dissolve precompute, job redispatch, `db:upgrade` use it |
| `withProvisioningLock` | `apps/api/src/services/sync-lock.service.ts:380` | first-login provisioning, keyed by Auth0 sub |
| `withSeatLock` | `apps/api/src/services/sync-lock.service.ts:440` | invite / accept seat check |
| All four | same file | `reserveConnection()` → `finally { pg_advisory_unlock; release() }` |
| Index sweep | `apps/api/src/queues/processors/wide-table-search-index-sweep.processor.ts:132` | same pattern; holds the lock over `CREATE`/`DROP INDEX CONCURRENTLY` |

## Decision — what holds a session lock

- **A. Keep the reserved connection; guard the unlock.** Catch the throw and skip `release()` after an error. postgres.js has no way to discard a reserved connection, so an unreleased one is a permanent pool leak, and the `TypeError` isn't thrown into the `await`, so there is nothing to catch.
- **B. A dedicated connection per lock (chosen).** One private helper in `SyncLockService` opens `openDedicatedConnection()`, takes the lock (try or wait), runs `fn`, and `end()`s the client in `finally`. Ending the session releases the lock, so no `pg_advisory_unlock` is sent: nothing writes to a socket that may be dead, and the dead connection never reaches the pool. The four helpers become thin callers of it. The sweep switches to the same lock connection and `end()`s it the same way. It still unlocks per entity, since it holds the session across many entities, but the unlock's own error is swallowed so it never replaces the statement's.

B also takes the locks out of the pool's headroom: today each held lock costs one of the pool's 10 connections. Two details, from code review:

- **No lifetime timer.** postgres.js closes an idle connection whose `max_lifetime` (30–60 minutes by default) has run out, and a lock's connection is idle for the whole of its work, so a long sync would lose its lock while still writing. Locks use `openLockConnection` (`max_lifetime: 0`) in `apps/api/src/db/client.ts`, not `openDedicatedConnection`.
- **A cap on request-path lock sessions.** First-login provisioning runs on every request from a user with no membership yet, so a page's burst of parallel requests would open a connection each. Provisioning and seat locks wait for one of `REQUEST_LOCK_SESSION_LIMIT` (5) slots within their existing 10 s limit, and time out with their own error. Background locks aren't counted: the jobs worker's concurrency bounds them, and a sync must never wait behind logins.

A connect failure while taking a lock (the database down or full) is a plain error, as a pool failure was before: a job retries through BullMQ, a request gets its 500.

A lock lost mid-`fn` (the session terminated) still isn't noticed by `fn`. That's today's behavior and out of scope; this ticket only stops the termination from crashing the API or poisoning the pool.

## Plan — 1 slice

**Files**
- Edit `apps/api/src/services/sync-lock.service.ts`: a private `holdLock(namespace, key, fn, { wait })` on a dedicated connection; the four public helpers call it; no explicit unlock; `end({ timeout: 5 })` in `finally`, its own error logged and swallowed so it never masks `fn`'s.
- Edit `apps/api/src/queues/processors/wide-table-search-index-sweep.processor.ts`: `openDedicatedConnection()` and `end()` in place of `reserveConnection()`/`release()`.
- Edit `apps/api/src/db/client.ts`: `reserveConnection`'s doc no longer names advisory locks as its use; `openDedicatedConnection`'s names them.
- Add `release-notes/unreleased/1429-sync-lock-terminated-connection.md` (`kind: fix`).

**Tests** (`npm run test:integration -- --testPathPattern sync-lock`)
- `apps/api/src/__tests__/__integration__/services/sync-lock.integration.test.ts`, for `withInstanceLock` (try), `withInstanceLockWait` (wait) and `withSeatLock`: inside `fn`, terminate the lock's backend from another session (found in `pg_locks` by its key); the helper resolves with no process-level error (an `uncaughtException` listener records none), 20 concurrent `db` queries (more than the pool's 10) all succeed, and a second call takes the key again. All three fail on the reserved-connection version with `TypeError: Cannot read properties of null (reading 'write')`.
- Existing cases still pass: one holder per key, release when the session ends, serial holders of one sub, the sub lock re-acquired after success.
- Integration suites of the lock's callers: `npm run test:integration -- --testPathPattern 'db-upgrade|dissolve-precompute.processor|wide-table-search-index-sweep|bulk-action.processor|job-redispatch|ensure-provisioned|seat.service|layout-plan|connector-sync|sync-lock'`.
- Unit: `apps/api/src/__tests__/services/sync-lock.service.test.ts`, `application.provision.test.ts` and `tools.service.test.ts` mock `reserveConnection`; they move to mocking `openDedicatedConnection` (the lock's client is `end()`ed, and no unlock is sent). `npm run test:unit -- --testPathPattern 'sync-lock|application.provision|tools.service'`.

## Smoke (manual, against your dev stack)

1. Start a sync on a connector with enough rows to run for a while. While it runs: `SELECT pid FROM pg_locks WHERE locktype = 'advisory' AND granted;` then `SELECT pg_terminate_backend(<pid>);`.
2. The API process stays up (`/tmp/portalai-dev.log` shows no `TypeError` and no restart). The sync finishes or fails on its own terms.
3. For the next few minutes, use the app normally (open entities, run a portal prompt that creates a field mapping): no request fails with "Database error (57P01)".
4. Run another sync on the same connector: it acquires the lock (the killed session released it) and completes.
5. Invite a member to an org (seat lock): the invite succeeds as before.

## Out of scope

- Telling `fn` that its lock was lost when the session dies mid-work.
- The boot-time system-principal check's reserved connection (`apps/api/src/index.ts:235`): held for milliseconds at startup, before any request.
