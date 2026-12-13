# Request-scoped error logs lose all detail — Condensed design (#1243)

**Issue:** [EnterpriseBT/portal-ai#1243](https://github.com/EnterpriseBT/portal-ai/issues/1243) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Inside a request, every error logged under `err` reaches the logs as `{"type":"object"}`: route `catch` blocks, the global handler's 500 log, `ai.error`, and pino-http's own response-error line. Since #728 the request logger passes our serializers to `pino-http`, which wraps the `err` one: pino's standard serializer runs first and hands its plain-object copy to `sanitizeError`, which isn't an `Error`, so #540's guard reduces it to its JS type. The fix makes `sanitizeError` sanitize the original error the standard serializer keeps on that copy. `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `sanitizeError` | `apps/api/src/utils/logger.util.ts:36` | allowlist: type, message (DB errors reduced), stack, safe scalar codes, `cause`; a non-`Error` emits only `{ type }` |
| `BASE_ERROR_SERIALIZERS` | `apps/api/src/utils/logger.util.ts:165` | `err` and `error` → `sanitizeError` |
| Request logger | `apps/api/src/middleware/logger.middleware.ts:58` | `pinoHttp({ serializers: { ...BASE_ERROR_SERIALIZERS, req } })`, `wrapSerializers` left at its default `true` |
| The wrap | `node_modules/pino-http/logger.js:27-35` | only the `err` key is wrapped: `wrapErrorSerializer(ours)` = `ours(stdErr(err))` |
| The original | `node_modules/pino-std-serializers/lib/err.js:43`, `lib/err-proto.js:27` | the copy carries `raw`, a non-enumerable getter on its prototype, returning the original error. The copy also holds every enumerable own property, e.g. a PG error's `detail` with customer values, so the copy itself must never be logged |
| Existing test | `apps/api/src/__tests__/middleware/logger.middleware.test.ts:96` | asserts PII is absent in-request, which the bug satisfies trivially; nothing asserts the detail survives |

## Decision — unwrap pino's copy inside `sanitizeError`

- *`wrapSerializers: false`:* the `req` serializer (`redactSerializedRequest`) expects pino's already-serialized request, so it isn't a drop-in fix.
- *A pre-wrapped `err` serializer for the request logger only:* pino-http re-wraps whatever it's given.
- **Unwrap in `sanitizeError`:** when the input isn't an `Error` but `raw` is an `Error` reached through the prototype rather than an own property, sanitize `raw` instead. Requiring the prototype getter means a thrown plain object with its own `raw` field still emits only `{ type: "object" }`, as #540 intends. Every caller, in or out of a request, gets the same allowlist, so the DB-error reduction holds on this path too.

## Plan — 1 slice

**Files**
- Edit: `apps/api/src/utils/logger.util.ts`: the unwrap at the top of `sanitizeError`, with a comment naming pino-http's wrap.
- Edit: `apps/api/src/__tests__/middleware/logger.middleware.test.ts`: through `createHttpLogger`'s `req.log`, (a) an `Error` with `statusCode: 403` logs `type`, `message`, `statusCode` and a `stack`; (b) a `PostgresError`-shaped error (`name: "PostgresError"`, `code: "22P02"`, message and `detail` holding a customer value) logs `"Database error (22P02)"`, and neither its message nor its `detail` appears; (c) `ai.error`-style `createLogger({ module }).warn({ err })` inside the request carries the message.
- Edit: `apps/api/src/__tests__/utils/logger.util.test.ts`: a plain object with an own `raw: new Error()` still emits only `{ type: "object" }`; pino-std-serializers' `err(new Error("x"))` output sanitizes to `type: "Error", message: "x"`.
- New: `release-notes/unreleased/1243-request-error-logs.md`: `kind: none`.

**Tests**: `npm run test:unit --workspace @portalai/api -- --testPathPattern 'logger.middleware|logger.util|log-error-object'`

## Smoke (manual, against your dev stack)

1. Restart the API. In Settings → AI models, put an AI feature on a provider account whose key is invalid (or revoked), then run that feature. The API log's `ai.error` line has `err.type` (e.g. `AI_APICallError`), `err.message` naming the auth failure, and `err.statusCode` 401 or 403, not `{"type":"object"}` — backend.
2. Hit a route that answers a 500 or a caught DB error (for example a list query whose filter makes Postgres reject a value). The log line's `err.message` reads `Database error (<SQLSTATE>)`, and no customer value from the query appears — backend.

## Out of scope

- The `error` key (pino-http doesn't wrap it) and logs outside a request (worker, boot, jobs), which already serialize in full.
- Changing what `sanitizeError` keeps.
