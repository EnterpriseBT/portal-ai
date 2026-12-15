# Max records past the platform page limit — Condensed design (#1309)

**Issue:** [EnterpriseBT/portal-ai#1309](https://github.com/EnterpriseBT/portal-ai/issues/1309) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A REST API endpoint with **Max records** set, whose upstream needs more than 1,000 pages to reach it, *fails* at page 1,000 with "Set Max pages or Max records…", which the user already did. The failed run also drops its last partly filled batch and records no truncation. Setting Max records says the user wants part of the data, so reaching the platform page limit first should end the sync as a partial import that names the page limit. With no user limit, the failure stays as it is. Touches `apps/api` (budget), `packages/core` (one more truncation `limit` value, help copy) and `apps/web` (the truncation sentence).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Budget gate | `apps/api/src/adapters/rest-api/pagination/budget.ts:86-108` | checks the user limits, then **throws** `REST_API_PAGINATION_EXCEEDED` at the ceiling. The doc comment (`:14-17`) assumes "a user limit always stops first", which only holds for `maxPages` |
| Truncation record | `budget.ts:136-149` | `value` is `maxPages` or `maxRecords` |
| Sync loop | `apps/api/src/adapters/rest-api/rest-api.adapter.ts:647-683` | `admitPage() === false` → peek (if `stoppedAtLimitBoundary`) → break → `writer.flush()`. Then `:691` skips the reap and returns the truncation. A *throw* skips all of that |
| Truncation schema | `packages/core/src/models/api-connector.model.ts:396-406` | `limit: z.enum(["maxPages", "maxRecords"])`. Stored in `connector_instances.last_sync_truncation` (jsonb) and the job result's `truncated` |
| Model comment | `api-connector.model.ts:93-98` | "the page ceiling is also the hard stop for a sync with no user limit" (still true) |
| Truncation sentence | `apps/web/src/components/SyncTruncationNote.component.tsx:21-27` | a two-way ternary on `limit`. Rendered in the sync toast and the connector page |
| Final job codes | `apps/api/src/queues/processors/connector-sync.processor.ts:74-80` | the ceiling error isn't retried. Unchanged |
| Help | `packages/core/src/content/troubleshooting.util.ts:304-319` | "An API sync fails at the 1,000-page limit": says it fails "with no limit of its own" |

No agent tool, system prompt or toolpack mirror reads sync truncations. The "capped result" wording that #1267 and #1306 added is about query results, not syncs, so nothing on the agent side changes.

## Decision — how the ceiling stops a Max-records sync

- **A. A third `limit` value, `"platformPages"`, with `value` set to the ceiling.** `admitPage()` sets `stoppedBy = "platformPages"` and `stoppedAtPage = true` when `maxRecords` is set and the ceiling is reached, then returns `false`. Everything after that already works: the boundary peek (an empty next page clears it), flush, reap skipped, truncation recorded.
- **B. Report it as `limit: "maxRecords"` with the records actually imported.** No schema change, but the sentence would say "stopped at the 50,000-record limit" when the sync stopped at 38,300. That's wrong, and wrong is what this ticket is fixing.
- **C. Treat a set `maxRecords` as an implied page limit** (`ceil(maxRecords / pageSize)`). The page size isn't known until the pages arrive, and it varies by page.

**Decided: A.** It's the only option whose result says what happened, and the adapter's existing limit-stop path does the cleanup unchanged. Adding an enum value is additive: stored rows still parse, and older rows never contain it. The schema in core and the sentence in web change together. The new sentence is "*{label}*: stopped at the platform's 1,000-page limit before reaching its record limit, 38,337 records imported." The user's Max records isn't repeated in it, because the endpoint form shows it.

The ceiling only turns into a partial import when **`maxRecords` is set**. A user `maxPages` can't exceed the ceiling (core validates it), so that path is unreachable and stays as it is. With no user limit, the sync still fails with the current message, so a source whose paging never ends is still reported as a misconfiguration.

## Plan — one slice

**Files**
- Edit: `packages/core/src/models/api-connector.model.ts`: `limit: z.enum(["maxPages", "maxRecords", "platformPages"])`, with a doc line. Update the `:93-98` comment.
- Edit: `apps/api/src/adapters/rest-api/pagination/budget.ts`: in `admitPage()`, at the ceiling with `maxRecords` set, set `stoppedBy = "platformPages"` and return `false`; otherwise throw as now. In `truncation()`, `value` is `ceilingPages` for `"platformPages"`. Fix the doc comment.
- Edit: `apps/web/src/components/SyncTruncationNote.component.tsx`: a `switch` over all three `limit` values (exhaustive, so a fourth one fails type-check). Add a story case to `stories/SyncTruncationNote.component.stories.tsx`.
- Edit: `packages/core/src/content/troubleshooting.util.ts`: the 1,000-page entry's cause says it fails "with no Max pages or Max records", and the fix says Max records now imports up to the page limit. Add a `max records failed` alias.
- New: `release-notes/unreleased/1309-max-records-platform-page-limit.md`, `kind: fix`.

**Tests**
- `apps/api/src/__tests__/adapters/rest-api/pagination/budget.test.ts`: with `maxRecords` set above what the ceiling holds, `admitPage()` returns `false` at the ceiling and the truncation is `{ limit: "platformPages", value: ceiling, pagesFetched: ceiling, recordsImported }`. An empty peek clears it. With no user limit, it still throws (the existing test stays).
- `apps/api/src/__tests__/__integration__/connectors/rest-api.paginated.integration.test.ts`: an endless `linkBody` upstream with `maxRecords` past the ceiling (with a small injected ceiling, if the harness allows one) completes, keeps every fetched record including the last partial batch, skips the reap, and stores `lastSyncTruncation` with `platformPages`.
- `packages/core/src/__tests__/models/api-connector.model.test.ts`: `"platformPages"` parses.
- `apps/web/src/__tests__/SyncTruncationNote.test.tsx`: the new sentence.
- Runs `test:unit` in api, core and web, plus the integration file through `npm run test:integration -- --testPathPattern rest-api.paginated`, then `type-check` and `lint` in all three. **Rebuild core** (`npm run build -w @portalai/core`) before the smoke, and touch `apps/api/src` so nodemon reloads.

## Smoke (manual, against your dev stack)

1. Create (or edit) a REST API endpoint on NASA NeoWs `/neo/rest/v1/feed`, paged through `links.next`, with **Max records = 50,000** and Max pages empty. Sync. It takes 1,000 requests, so allow for NASA's 1,000 requests per hour on one key.
2. **Expect** the sync to *complete*, not fail. The toast and the connector page say "…stopped at the platform's 1,000-page limit before reaching its record limit, ~38,000 records imported."
3. The entity's record count equals the "imported" number in the sentence, with no lost final batch.
4. Jobs → that sync job: completed, with the truncation in its result.
5. Regression check: on an endpoint with **no** Max pages or Max records (or Max pages = 20), the 1,000-page case still fails with the current message, and a Max pages = 20 sync still says "stopped at the 20-page limit".

## Out of scope

- Duplicate IDs inside one run (#1308) and rate-limit retries (#1310), which share this repro but have their own tickets. Step 1's 1,000 requests can run into #1310 if the key's hourly limit is already partly used.
- Raising the 1,000-page ceiling, or making it a per-tier setting.
