# apps/api — Claude rules

Claude Code loads this file when it works on files under `apps/api/`. The root `CLAUDE.md` still applies: monorepo layout, naming, the Issue → PR workflow and the documentation-sync rule live there. The UI half of job locking is in `apps/web/CLAUDE.md`.

## API Database Scripts (run from `apps/api/`)

```bash
npm run db:generate -- --name <descriptive-name>  # Generate named SQL migration from schema changes
npm run db:migrate                                # Apply pending migrations (db-migrate.ts, the deploy runner; #952)
npm run db:push          # Push schema directly (dev only)
npm run db:studio        # Open Drizzle Studio GUI
npm run db:seed          # Seed the database
npm run db:upgrade       # Deploy-time upgrade: advisory-locked migrate + seed, one signal (#581)
```

**`db:upgrade` is the per-install upgrade path (#581).** It runs migrations + the idempotent global seed as one operation under a session-scoped advisory lock (`SyncLockService.withAdvisoryLock`), so two concurrent passes never both migrate; it prints `UPGRADE COMPLETE` / `UPGRADE FAILED` and exits accordingly. The Helm chart runs it as a `pre-upgrade` hook; `portalops db upgrade --env <env>` runs the same entrypoint on our SaaS/ECS channel (env-shape routing, no deploy-mode branch). Migrations stay **forward-only, expand-only** — a mistake is undone by a new forward migration, and a failed upgrade under `helm upgrade --atomic` rolls the workloads back while the schema stays valid. Two CI guards protect it: **`npm run lint:migrations`** fails a new migration (indexed > 95) carrying destructive DDL (`DROP`/`TRUNCATE`/type change) unless it carries `-- destructive-ok: <reason>`; and a backfill-coverage test fails a new per-org seed entry that lacks a paired backfill migration (see "Adding a system column definition" below).

## Async Job State & Data Locking

Long-running work runs on the shared `jobs` queue (`apps/api/src/queues/`) — file-upload parse, layout-plan commit, connector sync, revalidation, etc. While a job is in flight, **the entities it owns must be treated as read-only across the entire stack**. This keeps the user from racing the worker (e.g., editing a record mid-import, deleting a connector instance whose plan is mid-commit, kicking off a sync against an instance that's still syncing).

### Backend rules

- **One lock model (#769).** A job locks **scopes**, declared per type in `JOB_LOCK_SCOPES` (`packages/core/src/models/job.model.ts`, exhaustive over `JobType`). A scope is one connector entity or a whole connector instance. Sync, import and clear lock their instance; revalidation and bulk geocode their entity; a bulk transform its targets **and its source** (read-dependencies count). The scopes are stored on the row as `jobs.lock_scopes` when it's created. While any **non-terminal** job (`pending` / `active` / `awaiting_confirmation` / `stalled`) holds a scope, everything resolving into it is read-only: the entity's records, field mappings and the entity itself; for an instance, everything under it; for a column definition, every entity that maps it. Lock the scope, not the object classes the job happens to touch: an unlisted dependency (a mapping deleted mid-geocode) is exactly the failure this prevents.
- **Every write goes through `JobLockService`** (`apps/api/src/services/job-lock.service.ts`):
  - **`withUnlocked(target, ctx, tx => …)`** wraps a write. It takes shared transaction-scoped advisory locks on the target's scope keys, checks, and runs the write on that transaction, so a job can't start between the check and the write.
  - **`enqueueExclusive`** is the only way to start a job that locks scopes. It takes exclusive locks, refuses on overlap (`onSameJob: "reuse"` returns an identical running job instead), inserts the row in the transaction and queues it after commit. `JobsService.create` throws for such a type.
  - **`assertNoneRunning`** is a non-atomic pre-check for work worth skipping first (a model call, a remote fetch); the write still re-checks.
  - **`findRunning`** feeds the running-jobs endpoints.
- **The refusal is one `409 ENTITY_LOCKED_BY_JOB`**, with `details.runningJobs` (each with `lockScopes`) and a message naming the job and where it runs ("Revalidation is running on this entity."). There are no per-job-type lock codes; a guard test fails if the retired `BULK_JOB_TARGET_LOCKED` / `REVALIDATION_ACTIVE` reappear. The check is fail-closed by construction: it runs in the write's transaction.
- **Coverage is enforced.** Every non-GET route in `route-authorization.map.ts` declares `locks`: a `target`, the scoped job it `enqueues`, or `none` with a reason. The guard fails one without it. Every agent write tool declares `TOOL_AUTHORIZATION.lock`, and `wrapWithLockGate` runs it under `withUnlocked` (or, for a tool that `enqueues` a job, pre-checks the entities its `entityIdArgs` name), so a refusal is a typed tool result. The gate sits inside the permission gate and **outside the cost gate** (#811): the cost gate is applied first so it wraps innermost, and a refusal is never admitted, charged or counted against the rate window. A race between a running job and a write is a missing lock, not something to guard per row.
- **A delete that outlasts a request goes two-phase (#802).** Entity and connector deletes tombstone everything user-visible in their request (the entity, mappings, tags, group members, curated views) and insert an `entity_data_delete` job row in the same transaction, dispatched after commit (`EntityDataDeleteService`); the job soft-deletes the records in batches and drops the `er__<id>` tables. It locks no scopes: its entities are deleted before it's enqueued, nothing can target them, and lock resolution skips deleted entities. A job that is never queued or runs out of retries is backstopped by the record retention purge's `stranded` scope, which reclaims live records under an entity deleted longer ago than the orphan window.
- **A curated view's columns are pinned while it uses them (#802).** A field mapping a live view projects or filters on can't be deleted (`409 FIELD_MAPPING_DELETE_IN_VIEW`, also for a layout-plan commit that would drop it), and its key can't be renamed while a filter names it (`409 FIELD_MAPPING_KEY_IN_VIEW`); cascading instead would break the view, or widen it to every column when its last projected one went. Each check is only sound under the per-entity **view-dependency lock** (`CuratedViewDependencyService.lockEntities`, namespace `VIEW_DEPS_LOCK_NAMESPACE`): a view create or edit, a mapping delete or rename, and each commit target's reconcile take it, then check, then write, in one transaction. A new path that changes what a view depends on takes it too.
- Worker code itself must not write to the entity through a path that bypasses the lock — the worker IS the holder, so its own writes are fine, but unrelated mutations triggered while the worker runs must be rejected.
- Locks release when the job reaches a terminal status (`completed` / `failed` / `cancelled` — see `TERMINAL_JOB_STATUSES` in `job.model.ts`). No manual unlock paths — but jobs stranded non-terminal by a Redis keyspace loss are reaped to `failed` by the reconciliation sweep (#391, `JobReconciliationService`: BullMQ absence ∧ heartbeat staleness, at boot + every `JOB_STRANDED_SWEEP_INTERVAL_MS`), and `POST /api/jobs/:id/cancel` remains the user's escape hatch.
- **The job-level lock does not cover two passes of the *same* job (#460).** It keys on the job row, so it can't see a BullMQ **stall re-delivery**, which starts a second pass without incrementing `attemptsMade`; two passes reaping by their own watermarks delete each other's writes, on a job that still reports `completed`. Any operation that reaps by watermark takes `SyncLockService.withInstanceLock(connectorInstanceId, …)` first: a **session-scoped Postgres advisory lock**, not a TTL lease (the re-delivery happened because a liveness timer guessed wrong). A pass that can't acquire does no work and reports `superseded` rather than failing. **No reap predicate is an alternative**: the premise that one pass is the only writer is what fails.
- **A failed attempt is not a terminal status while BullMQ still holds retry budget (#441).** `statusForFailedAttempt` in `jobs.worker.ts` writes the non-terminal `pending` when `attemptsMade + 1 < opts.attempts`, and `failed` only when the budget is spent; writing `failed` early releases the lock while the worker keeps writing. `UnrecoverableError` is final on arrival: BullMQ throws it on stall-limit exhaustion (which voids the budget), and a processor throws it for a condition no retry can change (#774: a sync whose connector, definition or adapter is gone), so the job releases its lock at once. A failing read stays a plain error and retries.
- **A job that wrote its data has not failed.** Terminal status describes the *work*, not every best-effort side task: a sync whose records landed but whose `er__<id>` mirror cascade failed reports `completed` with `mirrorDegraded: true` on the result (#441/#456). Guard such side tasks in the repository, not per caller, and put the degradation on a field something renders, not only in a log line.
- **An attempt that dies before the worker's `catch` still records why, from two hooks (#441, #464).** `worker.on("failed")` covers deaths a live worker sees. It fires for *every* failure, so it reads the row and writes only when the status shows the `catch` didn't run, or it overwrites a specific error with a vaguer one. A `SIGKILL`ed process is re-delivered with no failed event, so the resuming execution reads its row before its opening `active` transition and, finding it **still `active`**, increments `lost_executions` (fail-open: an unreadable row skips the increment). `attempts` stays BullMQ's 1-based attempt count (`N / max` in `JobDetail`, which shows `lost_executions` only when nonzero). Each attempt start clears the previous `error` explicitly (`error: null`; Drizzle drops `undefined` from a `SET`).

- **A job's `metadata` and `result` are its creator's (#692).** Every member may read every job in the org (the Jobs list, lock alerts and job streams on shared objects depend on it), but payloads carry data other rules own (an upload's preview cells, a per-user portal's sample rows). `JobPayloadRedactionService` returns them only to the creator or a caller with unconditional job control (owner/admin, the same rule as cancel); others get the row with `metadata: {}` and `result: null`, and the job-events SSE drops custom payload events for them. A new job type's payload follows this automatically. Don't put data in a job's id/type/status/progress/error that its readers mustn't see.

### When you add a new long-running job

1. Add the JobType + per-type metadata/result schemas to `packages/core/src/models/job.model.ts`, its `JOB_TYPE_LABELS` name, its `JOB_LOCK_SCOPES` entry (`[]` when it writes no entity data), and its processor in `apps/api/src/queues/processors/index.ts`; type-check fails until all three exist (#777). The metadata's JSDoc states the scopes. A processor throws `UnrecoverableError` for a condition no retry can change (missing metadata, a missing row), and a plain error for anything a retry could fix.
2. A job with scopes starts through `JobLockService.enqueueExclusive` (the 409 path); its enqueue route declares `locks: { enqueues: … }` in the route map.
3. Every entity-detail view that could surface this job adds it to its lock-state query (or extends an existing aggregate query that returns "running jobs for this entity").
4. The processor's terminal payload (the `result` field) carries enough information for the SSE consumer to refresh its caches without a full refetch loop — same as `file_upload_parse` does today.

## Tool Cost Control (apps/api)

Tool spend is **server-enforced**, never prompt-enforced (a cost gate the agent can't opt out of — per the standing "safety/confirmation gates get server enforcement, not prompt instructions" rule). Every tool call routes through a build-time wrap in `ToolService.buildAnalyticsTools` (`wrapWithCostGate`), which decorates each tool's `execute` with a two-phase charge (#183): `CostGateService.checkAdmission` runs pre-flight (no charge — a denial returns before the tool runs) and `CostGateService.commitCharge` runs only **after** `execute` resolves successfully, so a thrown call is never charged. Both phases are keyed by the tool's declared `costHint` (`free | metered | expensive` on `ToolCapability`) and the org's `TierPolicy` (#172). Async-job tools (`resultKind: "progress"`) defer the commit to their job processor, charging on job success.

- **Who-pays rule.** Units meter *application*-incurred cost only. **Built-in** tools that hit a Portal-paid third party or heavy compute (`web_search`→Tavily, GIS `geocode`) are charged against the org's per-cost-class allocation. **Custom/webhook** tools are org-hosted → **`resolveCallCost` returns 0, never charged**; their `costHint` is surfaced to the agent as *advisory* description text only (there's no Portal cost to enforce). See `docs/CUSTOM_TOOLPACK_INTEGRATION.md`.
- **`free` is immune** — never charged, never denied, never rate-limited (even under an exhausted quota).
- **Where state lives.** The durable per-org usage balance + Settings display are #172 (`usage` table, `UsageService`). The gate *charges* it (`UsageService.tryCharge`, an atomic conditional UPSERT — quota) and a Redis fixed-window counter (rate). Denials return a **typed tool result** (`TOOL_USAGE_RATE_LIMITED` / `TOOL_USAGE_QUOTA_EXCEEDED`), never a throw, so the agent relays them. Infra errors **fail open**. See `docs/TOOL_COST_GATE.spec.md` (#169).
- **A guard test asserts every tool (built-in and custom) is wrapped** — a new tool-construction path that bypasses the gate fails CI.

## Agent Prompt Prefix (#1232)

Every agent turn sends the tool block and the system prompt, cached for 1h, so their size is the cold-turn cost (`docs/TIER_PRICING_MODEL.md` §3). The system prompt is two messages from `buildSystemPrompt`: **`stable` takes no station, org or user data**, so one cached copy serves every station with the same toolpacks, and anything per station, caller or org goes in `variable`. A size guard in `tools.service.test.ts` ("agent prompt prefix budget") fails when a built-in tool's description plus input schema, or either prompt part, grows past its character budget in `__tests__/services/agent-prefix.budgets.ts` (its size plus 10%, rounded up to 50). A new tool gets a budget there; raising one says why in the commit. `npm run measure:agent-prefix` reports the same parts in tokens (it needs `ANTHROPIC_API_KEY`). A rule about how to call a tool lives in that tool's description or schema, once; the prompt keeps routing and policy.

## Database Schema Workflow (Dual-Schema)

This project enforces a dual-schema approach — Zod models in `@portalai/core` and Drizzle tables in the API. Compile-time type assertions prevent drift.

### Adding a new table

1. **Define Zod model** in `packages/core/src/models/<entity>.model.ts` — extend `CoreObjectSchema`
2. **Define Drizzle table** in `apps/api/src/db/schema/<entity>.table.ts` — use `baseColumns`
3. **Generate drizzle-zod schemas** in `apps/api/src/db/schema/zod.ts` — `createSelectSchema` / `createInsertSchema`
4. **Add type guards** in `apps/api/src/db/schema/type-checks.ts` — bidirectional `IsAssignable` checks
5. **Generate & apply migration** — `npm run db:generate -- --name <descriptive-name>` then `npm run db:migrate`

If either side is updated without the other, **the build fails**.

### Adding a system column definition (or any per-org seeded row)

`SYSTEM_COLUMN_DEFINITIONS` (`apps/api/src/services/seed.service.ts`) is seeded by `SeedService.seedSystemColumnDefinitions`, which runs **only at org provisioning and after a reset**. Nothing re-runs it for an organization that already exists, so **an entry added to that array reaches new orgs only** — every existing org keeps the catalog it was provisioned with.

A new entry therefore ships with **two** things:

1. The array entry, and
2. a **data migration that inserts it for every existing organization** — `apps/api/drizzle/0080_backfill-geospatial-column-definitions.sql` is the template. Cross-join `organizations`, and repeat the partial unique index's `WHERE deleted IS NULL` inside the `ON CONFLICT` (a partial index is only matched by an `ON CONFLICT` that restates its predicate) so the migration is a safe no-op on orgs that already hold the key. Mark the backfill with a `-- backfill:system-column:<key>` comment per key (as `0080` now does). Write `created_by` as **`portalai_system_id()`**, never 0080's literal `'SYSTEM'` (#952): the principal is the environment's `SYSTEM_ID` (prod's is a UUID), which every migration runner passes as the `portalai.system_id` setting. `lint:migrations` fails a new migration with a literal `'SYSTEM'`/`'system'`; a `'system'` that isn't a principal (a policy `kind`) carries `-- principal-literal-ok: <reason>`.

**This is now mechanically enforced (#581).** A backfill-coverage test (`apps/api/src/__tests__/services/seed-backfill-coverage.test.ts`) fails CI if a `SYSTEM_COLUMN_DEFINITIONS` key is neither in the pre-guard baseline nor proven by a `-- backfill:system-column:<key>` marker in some `drizzle/*.sql`. Adding a key without the paired backfill therefore fails the build — it cannot silently strand existing orgs on upgrade the way #316 did. This is not hypothetical bookkeeping: #316 added three geospatial definitions with a schema-only migration and stranded four app-dev orgs, which is what #414 had to repair. The same rule applies to any table seeded per-organization rather than globally — global seeds (tiers, connector definitions) are covered by `SeedService.seed()` and `portalops db seed`, which are safe to re-run.

### Ownership & provenance (#641)

Ownership is `createdBy`, and authorization reads nothing else. Every object falls into one of three categories:

- **Platform seed or provisioned default.** `createdBy = SystemUtilities.id.system`, which members read through the `created_by_system` condition. This covers tiers, connector definitions, system column definitions, system roles and policies, and the defaults provisioned into a new org (the Sandbox connector, the Administrate and Playground stations). Housekeeping writes (seats, billing, tier grants) and platform materializations (wide-table columns, dissolve geometries) use it too.
- **Session-generated.** An object the agent creates in a portal session is owned by the **prompting user** (`createdBy = caller`) and records the session as `sourcePortalId`, on `connector_entities`, `field_mappings`, `entity_records`, `roles`, `permission_policies` and `groups`. It is provenance only: it never changes who owns, sees or can share the object. The web derives the "Created in a portal session" chip with `isSessionGenerated` from `@portalai/core` (a record the agent created before #641 counts through `origin = 'portal'`).
- **User-created.** `createdBy = caller`, `sourcePortalId = null`.

Never reach for the system principal on an object a user or an agent session created: it makes the object system-owned, so its creator loses `created_by_caller` and can't share it. A job acts as its creator (`resolveJobActor`), never a phantom `"SYSTEM"`.

`system-principal.guard.test.ts` enforces this:
- the system principal appears only in its `ALLOWED_SYSTEM` files, each with a reason, and the list only shrinks;
- every tool in `SESSION_CREATING_TOOLS` is built with the session's `portalId`;
- the authorization files never read `sourcePortalId`.

A new tool that creates one of these types joins `SESSION_CREATING_TOOLS` and writes `sourcePortalId`. A new type a session can produce gets the column, the model field, and a chip.

### Indexing and ordering a table that will grow (#433)

`created` is the default `sortBy` for **every** paginated list (`usePagination`'s `defaultSortBy`), so any table that can grow follows these rules:

- **Index the scope + sort key + tiebreaker**, partial on the soft-delete guard: `(<scope>, created, id) WHERE deleted IS NULL`, scope first so one tenant/parent is a contiguous range. Without it `WHERE scope = ? ORDER BY created LIMIT 10` can't stream: Postgres sorts every matching row.
- **Every paginated `ORDER BY` ends in a unique tiebreaker**, or pages repeat and skip rows. `base.repository.findMany` and `entity-records.repository`'s clause builder append `id` automatically; a hand-rolled `ORDER BY` must too.

Emit `NULLS LAST` **only for nullable sort columns**: a plain btree serves `ASC NULLS LAST` and `DESC NULLS FIRST` but never `DESC NULLS LAST`, so on a `NOT NULL` column it changes no rows and costs the index.

**Deep pagination cannot be fixed by indexing.** At a large `OFFSET` the planner abandons the sort index. A list that can get big pages by keyset cursor (`usePagination`'s `mode: "keyset"`); `offset` is fine while a table is small. A keyset endpoint also honours `reverse=true` (#649), which the toolbar uses to reach the last page; since NULLs sort last in both directions, flipping `sortOrder` isn't a mirror. Order through `keysetOrdering(sortOrder, reverse)` and match a cursor's `reverse` like its `sortBy`/`sortOrder`.

**Batch a per-record lookup inside a hot loop (#440).** Probed one row at a time, even the right index degrades as statistics go stale: the planner can pick another index and leave the key as a residual `Filter`. Staleness is structural (autoanalyze fires at `50 + 0.1 × reltuples`, so a large sync crosses it at most once). One `= ANY(…)` per batch keeps both columns in the `Index Cond`. The batch primitives (`findBySourceIds`, `upsertManyBySourceId`, `bulkUpdateSyncedAt`, `wideTable.upsertMany`) chunk internally; calling them with a one-element array is the bug.

**A table that soft-deletes at volume needs a retention policy and a tombstone index (#442).** Every `base.repository` read excludes `deleted` rows, so tombstones pile up silently and count toward `reltuples`, raising the analyze threshold above and leaving large writes on stale statistics.

- **Give it a purge.** `entity-record-retention-purge.processor.ts` is the pattern (and `ledger-retention-purge.processor.ts` before it): a repeatable job on the `maintenance` queue, a batch-drain loop that stops on a zero rowcount, env-configured windows, and the run summary as the BullMQ return value. Delete by `IN (<subquery>)` so the ids stay server-side rather than marshalled through Node. An operator view belongs in `portalops` (#685 removed `GET /api/admin/maintenance` as an unauthorized cross-tenant route).
- **Index `deleted`, partial on `deleted IS NOT NULL`.** Every *other* index carries `WHERE deleted IS NULL`, so without it a `LIMIT`-batched purge slows as it drains. The dense head of a drain stays a sequential scan, correctly.

**Classify the tombstone from data you already have.** Retention usually wants different windows per reason for deletion, but a `deleted_reason` column can't be backfilled. Prefer a discriminator the schema already holds: #442 splits on whether the row's parent is *also* soft-deleted, which applies to rows already on disk.

**Don't assert query plans in the test suites.** Plan choice depends on table size and statistics, which no fixture reproduces (#442's plan guard failed permanently on a ~2,000-row fixture). Assert **correctness** (right rows, right counts) and keep plan evidence as a measurement against a production-sized database.

### Adding a new repository

Extend `Repository<TTable, TSelect, TInsert>` in `apps/api/src/db/repositories/`. The base class provides `findById`, `findMany`, `count`, `create`, `createMany`, `update`, `updateWhere`, `updateMany`, `softDelete`, `softDeleteMany`, `hardDelete`, `hardDeleteMany`. All reads/updates automatically skip soft-deleted rows (`deleted IS NOT NULL`).

## API Style Guide

- **Services**: Export classes with static methods, not loose functions
- **Logging**: Log at route, service, and database layers using Pino logger
- **Request validation**: Middleware with typed `Request` interfaces. A body or query is `safeParse`d against its `@portalai/core/contracts` schema, and a failure answers `invalidPayload(code, label, parsed.error)` (`utils/zod-issue.util.ts`): `400 <DOMAIN>_INVALID_PAYLOAD` for a body and `<DOMAIN>_INVALID_QUERY` for a query, the first failing field in the message, the first 20 Zod issues in `details.issues` and their total in `details.issueCount` (#745; capped, with long unknown-key lists cut, so the response and its log line can't scale with the body). A rule a query field must meet (an allowed `sortBy`, a required id) goes in the schema, not in a check after it. Request-body schemas are **`.strict()`**, so an unknown key is a 400 naming it rather than a field the route silently drops; put `.strict()` on the inner `z.object` before any `.refine`. A body `express.json()` can't parse never reaches a route: a POST, PUT or PATCH body that isn't `application/json` is a `415 REQUEST_UNSUPPORTED_MEDIA_TYPE` from `json-body-only.middleware.ts` (#775, mounted after `cors()` so the SPA can read it), since otherwise a form-encoded body would arrive as `{}` and pass a strict schema with every key dropped. A request with no body still reaches its route as `{}`, whatever the method: Express 5 leaves `req.body` undefined there, and `empty-body.middleware.ts` (#897, mounted after `rejectNul`) restores Express 4's `{}`. The query parser is Express 5's default `simple`, so a query key stays flat (`?a[b]=c` is the key `"a[b]"`) and no route may read a nested query. Route files type `req` with `Request` from `types/request.ts` (string params; no route may register a `*` wildcard, which a guard test enforces). **No string may carry U+0000** (#805), since no Postgres `text` or `jsonb` value can store one and it used to fail at the database as a route's 500. `reject-nul.middleware.ts`, mounted after `json-body-only`, refuses a NUL in a body, route param or query with `400 REQUEST_INVALID_CHARACTERS` and `details: { location, path }`. A base64 `?filters=` expression hides it from that check, so `parseFilterPayload` refuses one too. Agent tool input gets the typed result `TOOL_INPUT_INVALID_CHARACTERS` from `input-character-gate.service.ts`, which wraps outside the cost gate so a refusal is never charged. Data the user didn't type is stripped instead (`stripNulDeep`, `utils/nul-character.util.ts`): the workbook cache's session writer, Google Sheets sync, REST sync and bulk-transform tool results strip on ingest and report `nulStrippedValues` on the job result, and webhook-staged rows (`rejectNul` skips that route's body) and assistant message blocks are stripped before they're stored. A new ingest path strips the same way. `strict-request-bodies.test.ts` (core) sweeps every exported `*BodySchema`/`*RequestSchema` and fails on a loose one unless its `LOOSE` list records why. A route-specific check that must outrank the schema (column-definition's `422 COLUMN_DEFINITION_KEY_IMMUTABLE`) runs before the parse. `invalid-request-code.guard.test.ts` fails CI on a hand-built `new ApiError(400, …)` inside an `if (!x.success)` branch or carrying `issues`; its allowlist is empty. It also fails CI on any `<schema>.parse(req.query | req.body | req.params)` in a route (#756): the throw lands in the route's `catch` and becomes a 500, which is how a malformed list query used to answer `500 *_NOT_FOUND`. Hand-written *semantic* checks (a duplicate, an unknown reference) keep their own messages
- **Response validation**: Validate payload structure before sending
- **Error handling**: Use `ApiError` class with `next(error)` — never send error responses directly. The one exception is an OAuth connector's `/callback` (#924): the popup needs an HTML page, not JSON, so it answers every failure through `answerOAuthCallback` (`utils/oauth-callback-html.util.ts`), which does what the global handler would (DB-cancellation mapping, `req.log`, the 500 rule, and fixed copy for a 502's provider text) A **500's message never reaches the client** (#687): `HttpService.error` answers it with `Internal server error`, keeping the `code` and an authored `recommendation` and dropping `details`, and the catch-all logs the original. So a caught DB error's text is safe to wrap, but put anything the user needs in a 4xx, or in a 502/503 written for them (those pass through)
- **Authorization (#685, #692)**: every route (mutations, SSE **and reads**) authorizes **server-side** and is classified in `apps/api/src/__tests__/config/route-authorization.map.ts`. The guard test fails CI on an unclassified or stale route. Reads were added by #692, whose first inventory found by-id GETs that returned another org's rows. The rules:
  - **Resolve the caller from the request.** That means `getApplicationMetadata`, on SSE too (after `sseAuth`). Never trust an `organizationId` or user id from the body.
  - **Load the object org-scoped first, reads included.** `PermissionSet` doesn't see orgs, so without the row's org check an owner or admin of *any* org passes a bare `can`. Lists filter by org **and** `visibilityPredicate`; a by-id read checks org **and** `can("resource.read")`, else 404.
  - **Then check the verb on the object itself.** `PermissionService.check(ctx, "resource.<verb>", {type, id, createdBy})`. A create checks the type's create rule: owned `{type, createdBy: userId}`, or class `{type}` for owner/admin-only types. An object a create only references (a group member's entity, a curated view's entity, a field mapping's column definition, #832) needs read, not write; changing a reference re-checks it, resending the stored one doesn't.
  - **Objects and parts (#829).** Read means read only, and write must be granted explicitly. **Parts have no permission of their own:** records and field mappings are an entity's data and schema, so read on the entity reads every one of them, and write on it creates, edits and deletes any of them (whoever created it) and covers import, revalidate, clear, bulk geocode and bulk transform. `entity_record` and `field_mapping` aren't permission types, so no policy names them; their `createdBy`/`sourcePortalId` are provenance only. Row-level scoping is a curated view's job. **An object inside an object follows the directory rule:** creating or deleting an entity also needs `write` on its connector instance, and editing it needs only its own `write`. The pairs live in core's `PART_OWNERS` / `OBJECT_CONTAINERS`; `ParentAccessService` checks them for the routes, `ObjectCapabilitiesService.attachParts` / `attachContained` and the agent permission gate alike (an unreadable entity or connector is 404, a read-only one 403). An existing part's entity comes from its stored row, never from input. Agent tools on parts are `parts` descriptors naming entity ids (`objectPaths`) or part ids (`partType`), and an entity create names its connector (`containerPaths`); core's schema refines enforce it, and the gate answers `TOOL_TARGET_NOT_FOUND` / `TOOL_PERMISSION_DENIED` with the same split. There's no carve-out for system-owned objects: a default member reads the Sandbox connector and demo entities but can't write them.
  - **A curated view conveys its projection (#829).** Reading a view reads its projected columns and rows; a share writes only `read curated_view`. Choosing a view's columns needs read on its entity.
  - **Other child rows** (group member, tag assignment) are authorized through their parent, for reads as well as writes: the parent must be in the org and readable, writable for a write, and the child must belong to it.
  - **Unreadable == absent (404).** Readable but not permitted is 403.
  - **The shared loaders** are `PortalAccessService`, `ConnectorInstanceAccessService`, `FileUploadAccessService` and `ObjectAccessService`. A by-id write, delete or share on a row the route already loaded goes through `ObjectAccessService.loadForVerb` (#713), which answers the route's 404 before any 403; a hand-written org compare + verb check skips the read step and leaks existence. Hiding a UI action is never a substitute (#684).
- **Request DB work is cancellable, and the pool is shared (#698)**: the API has one 10-connection pool, shared with the in-process workers, so one route's expensive queries can stall every other route. `client.ts` instruments it (`db/request-cancellation.util.ts`). By default (`"before-start"`) a request's queries are cancelled only **before it has started DB work**: when the client disconnects, or when its first query waits longer than `DB_ADMISSION_MAX_WAIT_MS` (30s) for a connection, which fails with `503 DB_ADMISSION_TIMEOUT` and no write applied. Started work is never cut between two writes. A **read-only** route whose work is safe to stop mid-statement opts into `setDbCancelPolicy("always")`. Map tiles are the reference: their txns always roll back. Expensive per-request DB work goes behind an `AdmissionGate` (`utils/admission-gate.util.ts`: bounded concurrency + per-org share + bounded queue/wait) and answers overload with a typed `503` + `Retry-After`, not an unbounded wait. The tile gate (`MAP_TILE_BUSY`) is the reference. Map tiles also have their **own per-user rate-limit bucket** (#705, `AUTH_TILE_RATE_LIMIT_PER_MIN`), mounted in `protected.router.ts` ahead of the API limiter, because a pan fans out dozens of tile requests and on the shared bucket that throttled the whole app. It refuses with its own `429 MAP_TILE_RATE_LIMITED`, logged at warn like `MAP_TILE_BUSY`; the API bucket's `API_RATE_LIMITED` stays an error, since that is a runaway client. A backoff hint goes in `details.retryAfterSeconds`, and `HttpService.error` turns it into the `Retry-After` header, so never set that header by hand.
- **Error codes**: Add to `ApiCode` enum in `src/constants/api-codes.constants.ts`, format: `<DOMAIN>_<FAILURE>`
- **Permission refusals name the permission, never a role (#711)**: policies govern permissions; roles and groups only package them, and a custom policy, a group or a direct grant can give anyone any permission. A refusal throws `permissionDenied(action, object)` (`services/permission-refusal.ts`): `403 PERMISSION_DENIED`, message "You don't have permission to manage billing." There are no role-named codes. Only a rule that is *about* roles (owner/admin assignment, `MEMBER_ROLE_ASSIGNMENT_RESTRICTED`) may name them. The same goes for hints, help, OpenAPI descriptions and the agent prompt: say what access is needed ("Needs `member.invite`"), not who by role. `permission-copy.guard.test.ts` (api and web, which also scans `packages/core/src/content`) fails CI on role-framed phrasing; the API allowlist holds only that role rule.
- **OpenAPI annotations**: Every route handler must carry a `@openapi` JSDoc block above it. The block declares the route path, method, tags, security scheme, parameters, request body schema, and per-status response schemas. SSE endpoints declare `text/event-stream` as the response content type and reference the event's payload schema.

  Request bodies, payloads, and response shapes are referenced by `$ref` against components registered in `src/config/swagger.config.ts`, **not** spelled inline. Adding a new route generally means: (a) register the shape(s) under `components.schemas` (often `z.toJSONSchema` from the source Zod schema), and (b) refer to them via `$ref: '#/components/schemas/<Name>'` in the route's JSDoc. Inline shapes are reserved for tiny one-off `properties` that exist nowhere else; if you'd reuse a shape twice, register it.

  The annotations feed the OpenAPI document (Swagger UI at `http://localhost:3001/api/docs`, raw spec at `/api/docs/spec`); a route without `@openapi`, or one that re-spells a shape inline that's already a registered component, is a missing-docs bug, not "deferred."

### Include / Join Convention

Routes are **not** responsible for join logic. The router's job is to intake an `include` query parameter, parse it, and pass the resulting array to repository methods. The repository layer handles the actual joins or batch-loading. This pattern applies primarily to **GET requests** (list and detail endpoints).

#### URL Standard

Standard query parameters for list endpoints: `limit`, `offset`, `sortBy`, `sortOrder`, `search`, `include`. The specific values accepted by `include` are determined at an endpoint level — each endpoint defines which relations it supports. Additional custom parameters (single strings or comma-separated) are allowed per endpoint.

```
/api/resource?include=<comma,separated,attrs>&limit=10&offset=0&sortOrder=asc&sortBy=created&search=keyword
```

#### Router Layer

Parse `include` from the query string and pass to the repository:

```typescript
const include_ = req.query.include?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
```

#### Repository Layer

Repository methods accept `include` as an option. Pagination values are always optional:

```typescript
repository.findMany(where, { include, ...opts })
repository.findById(id, { include, ...opts })
repository.findByCustom(customValue, { include, ...opts })
```

Concrete repositories extend `ListOptions` with `include?: string[]` and override `findMany` (or add custom finders) to handle the join/batch-loading logic. Two implementation patterns are used:

1. **LEFT JOIN** — for 1-to-1 relations (e.g., `connectorDefinition` on `connectorInstances`)
2. **Post-query batch-loading** — for 1-to-many relations (e.g., `fieldMappings` on `connectorEntities`)
