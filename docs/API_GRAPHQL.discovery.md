# API connector: GraphQL mode, pagination limits, "API" rename — Discovery

**Issue:** [EnterpriseBT/portal-ai#1164](https://github.com/EnterpriseBT/portal-ai/issues/1164)

**Why this exists.** The API connector already sends a `POST` with a `bodyTemplate`, but GraphQL doesn't fit that model:
- the query and its variables are hand-built JSON, spliced in as a raw string;
- a GraphQL failure is an HTTP 200 with an `errors` array, which today reads as an empty page;
- Relay pagination stops on a `hasNextPage` flag, not on a missing cursor.

Pagination is also all-or-nothing. Every strategy runs to a hardcoded `MAX_PAGES = 1000` and then throws, discarding the sync. A user can't ask for "the first 50 pages", and an upstream that never terminates fails the whole sync instead of yielding a partial dataset. The product also calls the connector "REST API", which most users don't understand and which becomes wrong once GraphQL is in. This is the change that makes the API connector speak GraphQL natively, lets each endpoint cap its own sync, and renames the connector **API** in every user-facing surface.

## The current shape

### Endpoint model and storage

| Piece | Location | Note |
|---|---|---|
| Endpoint config | `packages/core/src/models/api-connector.model.ts:186-233` | `path`, `method` (`GET`/`POST` only, :188), `recordsPath`, `transform`, `idField`, `headers`, `queryParams`, `bodyTemplate`, `pagination`, `totalCount`; refines: `bodyTemplate` only on POST, `transform` ⊕ `recordsPath` |
| Pagination union | `api-connector.model.ts:93-176` | plain `z.union` of `none`, `pageOffset` (page / offset styles), `cursor` (`cursorParam`, `cursorPlacement` query/header/body, `cursorResponsePath`), `linkHeader`, `linkBody` (`nextUrlPath`). No limits on any |
| Storage | `apps/api/src/db/schema/api-endpoint-configs.table.ts:24-65` | one row per entity; strategy in `pagination` text, the rest in `pagination_config` jsonb. CHECKs: `method IN ('GET','POST')` (:56), `pagination IN (…5…)` (:60) |
| Reassembly | `apps/api/src/adapters/rest-api/pagination/index.ts:59-81` | `reconstructPagination` merges the two columns |
| Contracts | `packages/core/src/contracts/api-connector.contract.ts` | probe draft (:117, strict), preview page (:135, response carries `truncated` :148), suggest transform (:174), create/patch (:266, :304) |

### Request building and errors

- **`fetchOnePage`** (`fetch-first-page.util.ts:56-170`) templates headers, query params and `bodyTemplate`.
  - The template variables are only `{cursor, pageNumber}` (:65-68).
  - `applyTemplate` (`template.util.ts:37-53`) is plain string replacement with no JSON escaping, so a cursor containing `"` corrupts a JSON body.
  - Credentials are never templated: `applyAuth` (`auth.util.ts:36-96`) injects them as a header or query param.
  - No `Content-Type` is ever set.
- **`fetchJson`** (`fetch.util.ts:110-214`) throws `REST_API_FETCH_FAILED` on a non-2xx response, with the message from `extractUserMessage` (`error-body.util.ts:72-103`), which already reads `errors[0].message`. A 2xx body is never inspected for errors.
- **Extraction and inference:** records come from a JSONata `transform` or `walkRecordsPath` (`rest-api.adapter.ts:96`). `inferColumns` (`inference.util.ts:112`) samples 25 records inside `runProbePipeline` (`rest-api.adapter.ts:1321-1485`).

### Pagination and the sync loop

| Iterator | Stops on | Throws `PAGINATION_EXCEEDED` at |
|---|---|---|
| `cursor.iterator.ts` | null/`""` cursor; missing path after page 1 (page 1 → `CURSOR_NOT_FOUND`) | :73 |
| `page-offset.iterator.ts` | empty page; short page when `stopOnShortPage` | :298 |
| `link-header.iterator.ts` | no `rel=next` | :252 |
| `link-body.iterator.ts` | null next URL (missing → `NEXT_URL_NOT_FOUND`, non-string → `NEXT_URL_INVALID`) | :169 |

- `MAX_PAGES = 1000` lives in `pagination/types.ts:16`, and each iterator enforces it on its own.
- **No termination guards:**
  - a repeated cursor or `next` URL loops to the ceiling;
  - an empty page that still carries a cursor or URL keeps going;
  - `pageOffset` with `stopOnShortPage: false` against an upstream that ignores the page param fetches the same page 1000 times.
- **`syncOneEndpoint`** (`rest-api.adapter.ts:479-666`): the buffered loop (:613-631) runs iterator → `fetchOnePage` → `writer.add`. Then **`softDeleteBeforeWatermark` reaps every record this run didn't see** (:635-640).
- **Streaming path (#72):** `isStreamingEligible` (:680-683) applies to `pagination: none` with no transform. It bypasses the iterators altogether.

### Sync outcome and where it shows

- `connector_sync` result: `ConnectorSyncResultSchema` (`packages/core/src/models/job.model.ts:189-241`) carries `recordCounts`, `mirrorDegraded`, `nulStrippedValues`, `superseded` and `replayWarnings`. The processor is `connector-sync.processor.ts:140-190`.
- The instance persists only `lastSyncAt` and `lastErrorMessage` (`connector-instance.model.ts:21-22`, `connector-instances.table.ts:31-32`), written at `rest-api.adapter.ts:325-329`.
- Web display:
  - `ConnectorInstance.view.tsx:521-533` shows "Last sync" and "Error";
  - `ConnectorInstanceSyncFeedbackUI` renders live job results (`use-connector-instance-sync.util.ts:43-90`), with a story at `apps/web/src/stories/ConnectorInstanceSyncFeedback.stories.tsx`.
- Endpoint writes run under `JobLockService.withUnlocked` (`api-endpoints.router.ts:520, 791, 969`), so editing while a sync runs is already refused.

### Web workflow

- `apps/web/src/workflows/RestApiConnector/` follows the UI + container split.
  - `ApiEndpointForm` (`EndpointDraft` :45, method select GET/POST) and `PaginationFields` (strategy select :76, sub-forms :90–173).
  - `BodyTemplateField` (tooltip lists `{{cursor}}`/`{{pageNumber}}`) and `TransformEditor` (`EXAMPLE_TRANSFORM` :25).
  - `ProbeReviewStep`, `PreviewPane`, `TransformSuggester`.
  - Draft → config mapping: `utils/rest-api-validation.util.ts` (`PaginationDraft` :45, `paginationDraftToConfig` :77, template-variable lint :199-254).
- **No Storybook stories exist for any of these components.** Web stories live in `apps/web/src/stories/`.

### "REST API" copy (user-facing hits)

| Surface | Location |
|---|---|
| Connector definition display name | `apps/api/src/services/seed.service.ts:538` (`display: "REST API"`). Global and re-upserted on every deploy (`upsertManyBySlug`, `db-upgrade.ts:87,105`), so **no data migration** |
| Demo instance name | `apps/api/src/services/demo-seed.service.ts:138` (`"Demo REST API"`) |
| Workflow dialog title | `RestApiConnectorWorkflow.component.tsx:178` (`"Connect REST API"`) |
| Getting started | `apps/web/src/utils/getting-started.util.ts:19` |
| Help | `glossary.util.ts:81` (also on the site), `faq.util.ts:49, 148`, `troubleshooting.util.ts:219` |
| Marketing site | `apps/site/src/pages/index.astro:24`, `features.astro:23, 27`, `apps/site/src/lib/use-cases.ts:48` |
| Developer docs | `swagger.config.ts:2568-2570` (tag "REST API Endpoints") |
| Agent | no tool description says REST. The prompt reads the display name at runtime, so `system.prompt.test.ts` / `station-context.tool.test.ts` assertions follow the seed |

`help-search.util.ts` has no aliases for "REST", "API" or "GraphQL" today.

## The design space

### Decision 1 — How an endpoint says "GraphQL"

- **A. A third method value, `GRAPHQL`.** It needs a new `graphql: {query, variables}` field, the method CHECK widened by migration, and `bodyTemplate` refused on it. It is sent as `POST` on the wire.
- **B. A `requestType: rest | graphql` discriminator beside `method`.** That's two fields for one choice, and every refine has to cross-check them.
- **C. No new type: POST + `bodyTemplate`, plus a GraphQL-errors toggle.** This keeps the JSON hand-building and the splicing bug the issue is about.

| | A | B | C |
|---|---|---|---|
| Matches the form ("next to GET and POST") | yes | partly | no |
| Migration | widen one CHECK + one nullable jsonb | new column + CHECK | none |
| Safe variable templating | yes | yes | no |

**Lean: A.** One select, one discriminant for the refines, and an expand-only migration.

### Decision 2 — Templating into variables

- **A. Structural substitution.** Parse `variables` as JSON once, at save time. At send time, replace any string value that is exactly `"{{cursor}}"` or `"{{pageNumber}}"` with the typed value: the cursor as a string or `null` on the first page, the page number as a number. Nothing is ever spliced into the query text.
- **B. Escape-then-splice.** JSON-escape each value and string-replace it into the variables text. That is fragile across nesting and types.

**Lean: A.** It is correct by construction, and the first-page `null` cursor (which Relay APIs expect as `after: null`) falls out naturally.

### Decision 3 — GraphQL pagination

- **A. A new `relay` strategy.** Fields: `pageInfoPath` (or `hasNextPagePath` + `endCursorPath`) and `cursorVariable`. Valid only with `GRAPHQL`. The pagination CHECK is widened.
- **B. Extend `cursor`** with a `variable` placement and an optional `hasNextPagePath`. That overloads a strategy whose other placements mean nothing to GraphQL.

**Lean: A.** A separate strategy keeps each form section honest, and `cursor` with `cursorPlacement: body` stays for REST bodies. A GraphQL endpoint may also use `none`.

### Decision 4 — Where limits and the ceiling are enforced

- **A. Per iterator:** add `maxPages`/`maxRecords` checks to each of the five iterators, plus the streaming path.
- **B. One `PageBudget` in `syncOneEndpoint`:**
  - it counts pages and records around the iterator loop and slices the last page to `maxRecords`;
  - it owns the platform ceiling, so the per-iterator throws go;
  - the streaming path consults it per record.
  Probe and preview fetch one page and are unaffected.

**Lean: B.** It's one implementation of a cross-strategy rule, and the ceiling's message ("…set a page or record limit on the endpoint") is written once.

### Decision 5 — What a truncated sync does to records it didn't reach

The watermark reap (`rest-api.adapter.ts:635`) deletes everything this run didn't see. After a 3-page truncation, that deletes records 301+ from earlier, fuller syncs.

- **A. Skip the reap on a truncated run.** Records beyond the limit stay as they were, and the result says the reap was skipped.
- **B. Reap anyway.** The entity then mirrors "the first N", which is a dataset the user asked for but one that silently shrinks on every truncated run.

**Lean: A.** "Keeps what it fetched" shouldn't mean "deletes what it didn't fetch". A truncated run can't prove anything past the limit is gone.

### Decision 6 — Where truncation shows

- **A. Job result only:** `truncated` on `ConnectorSyncResultSchema`, rendered by the live feedback. It's gone once the user leaves the page.
- **B. Also persisted on the instance:** a nullable jsonb `last_sync_truncation` on `connector_instances`, written with `lastSyncAt` and cleared by an untruncated sync. It lists per-endpoint `{entityId, limit: "maxPages"|"maxRecords", value, recordsImported}` and is rendered as a "Last sync" note on the instance view.

**Lean: B.** The PRD requires the indicator on the instance, and a sync usually runs while nobody is watching.

### Decision 7 — Termination guards

| Case | Behaviour |
|---|---|
| Cursor repeats a cursor seen in this run (cursor, relay) | fail: new `REST_API_PAGINATION_CURSOR_REPEATED` |
| `next` URL repeats (linkHeader, linkBody) | fail: new `REST_API_PAGINATION_NEXT_URL_REPEATED` |
| Empty page with a non-null cursor or URL | stop cleanly (done) |
| pageOffset page identical to the previous one (record checksum) | fail: new `REST_API_PAGINATION_PAGE_REPEATED` |
| Relay `hasNextPage: true` with a null `endCursor` | fail: `REST_API_CURSOR_NOT_FOUND` |

The seen-set is bounded by the 1000-page ceiling, so memory is trivial. **Lean: as tabled.** A repeat is a defect worth naming, and an empty page is the natural end.

## Tradeoff comparison

| | D1 `GRAPHQL` method | D2 structural vars | D3 `relay` strategy | D4 `PageBudget` | D5 skip reap | D6 persist on instance | D7 guards |
|---|---|---|---|---|---|---|---|
| Migration | CHECK + column | — | CHECK | — | — | column | — |
| New `ApiCode`s | `GRAPHQL_ERRORS` | — | — | `PAGINATION_LIMIT_INVALID`? (see Q3) | — | — | 3 |
| Spread to spec | yes | yes | yes | yes | yes | yes | yes |

## Recommendation

1. Add `GRAPHQL` to the endpoint `method` enum, with a required `graphql: {query, variables?}` for it and `bodyTemplate` refused on it. It is sent as `POST` with `Content-Type: application/json` (a user header can't override it), and the body is `{"query", "variables"}`.
2. Variables are stored as a JSON object. `"{{cursor}}"`/`"{{pageNumber}}"` string values are replaced structurally at send time, and any other `{{…}}` is refused at save with the existing `TEMPLATE_UNKNOWN_VARIABLE`.
3. On every `GRAPHQL` response, a non-empty `errors` array fails the request with a new `REST_API_GRAPHQL_ERRORS` (502), whatever `data` holds. The message comes from `extractUserMessage`. This applies to probe, preview and sync alike.
4. New pagination strategy `relay`: `{hasNextPagePath, endCursorPath, cursorVariable}`, with the form able to fill both paths from one `pageInfo` path. It stops when `hasNextPage` is false, on a null cursor, or on an empty page. It is only valid with `GRAPHQL`.
5. Every strategy except `none` gains optional `maxPages` and `maxRecords`, integers from 1 to the ceiling (`maxRecords` up to ceiling × the largest page size it can see, see Q3). `none` gains `maxRecords` only.
6. A `PageBudget` in `syncOneEndpoint` enforces the limits and the 1000-page ceiling for every strategy and the streaming path. The per-iterator `MAX_PAGES` throws are removed. A ceiling failure keeps `REST_API_PAGINATION_EXCEEDED`, with a message naming the ceiling and the per-endpoint limits.
7. A run stopped by a user limit is `completed`:
   - the result carries `truncated: [{entityId, limit, value, recordsImported}]`;
   - the watermark reap is skipped for that endpoint;
   - the instance stores it in a new nullable `last_sync_truncation` jsonb (cleared by an untruncated sync).
8. Add the three termination guards from Decision 7, each with its own `ApiCode`.
9. Rename the user-facing copy to "API":
   - the seeded display name and demo instance name;
   - the dialog title, getting started, glossary, FAQ, troubleshooting and the three site pages;
   - the user-visible `ApiCode` messages that say "REST API".
   Add a `REST`/`GraphQL` alias to the matching Help entries. Identifiers, slugs, codes and the Swagger tag stay.
10. Troubleshooting gains entries for "sync stopped early (limit reached)", "GraphQL request returned errors" and the repeated-cursor/URL failures. Add a `kind: feature` release note.
11. **Storybook first for the UI (the user's sign-off gate).** Stories in `apps/web/src/stories/`:
    - `ApiEndpointFormUI` in GET, POST and GraphQL modes;
    - `PaginationFieldsUI` for each strategy, with limits set and with a limit above the ceiling (error shown);
    - `ConnectorInstanceSyncFeedbackUI` truncated;
    - the instance view's truncation note.
    The plan lands them in the UI slice, before the container wiring.

## Open questions

> **Resolved 2026-12-04.** All five leans are confirmed, as is Decision 5 (skip the reap on a truncated run). Q1 and Q2 amended the issue's PRD: credentials are not templated into variables, and a mid-sync GraphQL error deletes nothing but keeps earlier pages.

1. **Credentials in variables.** The PRD lists credentials as templatable into variables. Today credentials are never templated anywhere: auth is a header or query param (`auth.util.ts`), which covers GitHub-style bearer GraphQL. Templating a secret into a request body widens where it can leak (an upstream that echoes the request in `errors`, our error bodies, logs). **Lean: don't.** GraphQL auth uses the existing auth modes, and the PRD line is amended to `{{cursor}}`/`{{pageNumber}}` only. Confirm.
2. **Partial writes on a mid-sync GraphQL error.** "No records are written for that sync" holds when page 1 errors. When page 5 errors, pages 1–4 are already upserted, as with any mid-sync fetch failure today. The reap doesn't run, so nothing is deleted. **Lean: same as today's mid-sync failure.** The sync fails and earlier pages stay. All-or-nothing across pages would need a staging table, which is out of proportion. Amend the acceptance line to "fails the sync and deletes nothing".
3. **The `maxRecords` bound.** A pages ceiling doesn't bound records directly. **Lean: cap `maxRecords` at 1,000,000.** That's a fixed, documented platform value, validated in the schema with the form's message naming it, and it doesn't depend on page size.
4. **Demo seed name.** "Demo REST API" is demo data, re-seeded per demo org. **Lean: rename to "Demo API".** New demo orgs get it, and existing demo orgs keep the old name (it's per-org data, not worth a backfill).
5. **`relay` with `stopOnShortPage`-style heuristics.** Some GraphQL APIs omit `pageInfo` on the last page. **Lean: treat a missing `hasNextPage` after page 1 as done** (mirroring the cursor iterator), and on page 1 fail with `CURSOR_NOT_FOUND` naming the path.

## Enterprise-scale considerations

- **Concurrency & correctness.** Endpoint edits already run under `withUnlocked`, and sync starts through `enqueueExclusive`. Nothing new races. **Lean: no change.** The truncation column is written in the same update as `lastSyncAt`.
- **Accuracy & auditability.** A truncated sync must be distinguishable from a complete one after the fact. **Lean: persisted** `last_sync_truncation` plus the job result (Decision 6). The job row is the durable per-run record.
- **Failure modes.** GraphQL `errors` fail closed: no half-result is ingested as a success. A user limit is a success state, and the ceiling stays a failure. **Lean: fail closed on errors and repeats.** Skipping the reap on truncation fails safe for data.
- **Scale & unbounded growth.** This ticket is mostly a runaway-loop fix: per-endpoint caps, guards that end loops early, and a central ceiling. The seen-sets are bounded by the ceiling. **Lean: as recommended.** `maxRecords` also stops the streaming path early.
- **Multi-tenancy.** The limits are per endpoint, within an org's own connector, and the ceiling stays platform-wide. **Lean: N/A beyond that.** The PRD rules tier-governed ceilings out of scope.
- **Contract stability.** The limits live in `pagination_config` jsonb, so a future tier ceiling can clamp the same fields without re-plumbing. `PageBudget` takes the ceiling as an input. **Lean: pass the ceiling in, not as a module constant.**
- **Data lifecycle.** Truncation is per run and not resumable (out of scope). **Lean: N/A.** The reap skip (D5) is the only lifecycle change.

## What this doesn't decide

- GraphQL subscriptions, introspection-driven query builders and persisted queries: out of scope per the PRD.
- Resumable or incremental syncs from where a truncated run stopped: a separate feature.
- Renaming internal identifiers (`RestApiConnector`, the `rest-api` adapter and slug, `REST_API_*` codes) or the Swagger tag: the PRD scopes the rename to user-facing copy.
- A tier-governed ceiling: Contract stability above leaves the hook, not the policy.
- All-or-nothing multi-page ingest (Q2).

## Next step

`docs/API_GRAPHQL.spec.md` pins the schema fields, migration, `ApiCode`s, `PageBudget` and the result/instance shapes. `docs/API_GRAPHQL.plan.md` slices it into roughly seven commits:
1. Core model + migration.
2. `PageBudget`, limits and guards across the existing strategies.
3. Truncation result, instance column and reap skip.
4. GraphQL request + errors + `relay`.
5. Web forms and Storybook stories (your sign-off point before wiring).
6. Web containers, instance view and probe/suggester copy.
7. The "API" rename, Help, site, troubleshooting and release note.
