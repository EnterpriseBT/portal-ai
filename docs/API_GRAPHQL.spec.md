# API connector: GraphQL mode, pagination limits, "API" rename — Spec

**Issue:** [EnterpriseBT/portal-ai#1164](https://github.com/EnterpriseBT/portal-ai/issues/1164) · **Discovery:** `docs/API_GRAPHQL.discovery.md`

This spec pins the contract for three changes to the API connector:
- a `GRAPHQL` request method with structural variable templating, `errors` handling and a `relay` pagination strategy;
- optional per-endpoint `maxPages`/`maxRecords`, enforced with the platform ceiling by one `PageBudget`, where a truncated sync is a success that keeps prior records and is recorded on the instance;
- termination guards for repeating upstreams;
- the user-facing rename from "REST API" to "API".

## Key decisions (flag for review)

1. **GraphQL is a method value.** `method: "GRAPHQL"` with a required `graphql: {query, variables?}`. On the wire it is `POST` with `Content-Type: application/json`, which the endpoint's own headers can't override (D1).
2. **Variables are templated structurally.** A string value that is exactly `"{{cursor}}"` or `"{{pageNumber}}"` becomes the typed value. Any other `{{…}}` in a variable is refused, and the query text is never templated. No credentials are templated (D2, Q1).
3. **A 200 with a non-empty `errors` array fails probe and sync** with `REST_API_GRAPHQL_ERRORS`, whatever `data` holds. Preview still returns the raw body, so the user can read the errors in the preview pane. A mid-sync failure deletes nothing and keeps earlier pages (Q2).
4. **The `relay` strategy is valid only with `GRAPHQL`.** A `GRAPHQL` endpoint accepts `none` or `relay` and nothing else (D3).
5. **Limits:** `maxPages` from 1 to 1,000 and `maxRecords` from 1 to 1,000,000, on every strategy; `none` takes `maxRecords` only. Both ceilings are exported from core, so the form and the schema share them (D4, Q3).
6. **`PageBudget` is the single place limits and the ceiling are enforced.** It covers the buffered loop and the streaming path. The iterators lose their own `MAX_PAGES` loop bound. The ceiling is a constructor input, so a future tier can clamp it (enterprise: contract stability).
7. **Truncation only counts when the upstream had more.** An upstream that ends exactly at the limit isn't truncated. A truncated endpoint skips its watermark reap and its wide-table cascade, so records past the limit are kept (D5). Failing closed for data, not deleting what wasn't seen, is the enterprise failure-mode lean.
8. **Truncation is persisted** on `connector_instances.last_sync_truncation` (jsonb array, nullable), written in the same update as `lastSyncAt`. An untruncated success writes `null`, and a failed sync leaves it as it was (D6, auditability).
9. **The guards fail with their own codes** for a repeated cursor, URL or page. An empty page that still carries a continuation is a clean end. Error details never include a URL, since an apiKey placed in the query would ride it (D7).
10. **The rename is user-facing copy only.** Identifiers, the slug, `REST_API_*` codes and the Swagger tag stay. The seeded display name changes with no migration, and existing demo orgs keep "Demo REST API" (Q4).

## Scope

### In scope
- **Core:** endpoint and pagination schemas, the ceilings, `SyncTruncationSchema`, `ConnectorSyncResultSchema.truncated`, `ConnectorInstanceSchema.lastSyncTruncation`, contract refines, and the Help content (copy, aliases, new troubleshooting and FAQ entries).
- **API:**
  - schema columns and migration;
  - the GraphQL request body and `errors` check;
  - the `relay` iterator, `PageBudget` and the guards;
  - truncation through `syncOneEndpoint` → `syncInstance` → the job result and the instance row;
  - new `ApiCode`s and the reworded ceiling message;
  - the seed display name and demo seed name.
- **Web:**
  - the GraphQL fields, limits fields and relay sub-form;
  - the draft mapping and validation;
  - the truncation note on the live feedback and the instance view;
  - `EXAMPLE_TRANSFORM` and helper copy, and the dialog title;
  - Storybook stories for every new or changed UI state.
- **Site:** three copy hits.

### Out of scope
- Subscriptions, introspection, persisted queries, and credentials in variables.
- All-or-nothing ingest, resumable syncs, and tier-governed ceilings.
- Renaming identifiers, codes, the slug or the Swagger tag.
- Backfilling the demo instance name.

## Surface

### Core — `packages/core/src/models/api-connector.model.ts`

```ts
export const PAGINATION_MAX_PAGES_CEILING = 1000;
export const PAGINATION_MAX_RECORDS_CEILING = 1_000_000;

const maxPagesField = z.number().int().min(1)
  .max(PAGINATION_MAX_PAGES_CEILING, { message: "Max pages can't be more than 1,000, the platform limit." });
const maxRecordsField = z.number().int().min(1)
  .max(PAGINATION_MAX_RECORDS_CEILING, { message: "Max records can't be more than 1,000,000, the platform limit." });
const PaginationLimitsShape = { maxPages: maxPagesField.optional(), maxRecords: maxRecordsField.optional() };
```

- **Limits on every strategy:**
  - `PaginationNoneSchema` gains `maxRecords: maxRecordsField.optional()`.
  - Both `pageOffset` styles, `cursor`, `linkHeader` and `linkBody` gain `...PaginationLimitsShape`.
  - Defaults are unchanged, so a stored config with no limits parses as it does today.
- **The new `relay` strategy**, added as a member of `PaginationConfigSchema`:
  ```ts
  export const PaginationRelaySchema = z.object({
    strategy: z.literal("relay"),
    hasNextPagePath: z.string().min(1),   // e.g. "data.repository.issues.pageInfo.hasNextPage"
    endCursorPath: z.string().min(1),     // e.g. "data.repository.issues.pageInfo.endCursor"
    cursorVariable: z.string().regex(/^[A-Za-z_]\w*$/),
    ...PaginationLimitsShape,
  });
  ```
- **The GraphQL request:**
  ```ts
  export const ApiGraphqlRequestSchema = z.object({
    query: z.string().min(1).max(32_768),
    variables: z.record(z.string(), z.unknown()).optional(),
  });
  export const ApiEndpointMethodSchema = z.enum(["GET", "POST", "GRAPHQL"]);
  ```
  `ApiEndpointConfigBaseSchema`: `method: ApiEndpointMethodSchema`, plus a new field `graphql: ApiGraphqlRequestSchema.optional()`.
- **`ApiEndpointConfigSchema` refines.** The existing refines stay. The `bodyTemplate` refine becomes "bodyTemplate is only valid when method is POST" for GET and GRAPHQL. New refines, each with a `path`:

  | Rule | Message | `path` |
  |---|---|---|
  | `GRAPHQL` ⇔ `graphql` set | "A GraphQL endpoint needs a query." / "graphql is only valid when method is GRAPHQL" | `["graphql"]` |
  | `relay` ⇒ `GRAPHQL` | "Relay pagination is only for GraphQL endpoints." | `["pagination"]` |
  | `GRAPHQL` ⇒ `pagination.strategy ∈ {none, relay}` | "A GraphQL endpoint pages with Relay or not at all." | `["pagination"]` |
  | `GRAPHQL` ⇒ no `totalCount` | "A record-count probe isn't available for GraphQL endpoints." | `["totalCount"]` |
  | `relay.cursorVariable` must not collide with a non-placeholder key in `variables` | "The cursor variable is set by pagination; remove it from Variables or leave it null." | `["graphql", "variables"]` |
  | every string in `variables` containing `{{` is exactly `{{cursor}}` or `{{pageNumber}}` (whitespace allowed inside the braces) | "Variables can only use {{cursor}} or {{pageNumber}}, as a whole value." | `["graphql", "variables"]` |

- **Truncation shape:**
  ```ts
  export const SyncTruncationSchema = z.object({
    connectorEntityId: z.string(),
    limit: z.enum(["maxPages", "maxRecords"]),
    value: z.number().int().positive(),         // the limit that stopped it
    pagesFetched: z.number().int().nonnegative(),
    recordsImported: z.number().int().nonnegative(),
  });
  export type SyncTruncation = z.infer<typeof SyncTruncationSchema>;
  ```

### Core — other models and contracts
- `packages/core/src/models/job.model.ts` `ConnectorSyncResultSchema`: `truncated: z.array(SyncTruncationSchema).min(1).optional()`, absent on an untruncated run.
- `packages/core/src/models/connector-instance.model.ts`: `lastSyncTruncation: z.array(SyncTruncationSchema).nullable().optional()`. It is optional so the existing create paths don't have to set it.
- `packages/core/src/contracts/api-connector.contract.ts`: the probe-draft, preview, create and patch bodies compose the endpoint schemas, so they pick up the new fields. Each `.strict()` stays.

### API — schema and migration
- `apps/api/src/db/schema/api-endpoint-configs.table.ts`:
  - new `graphql: jsonb("graphql").$type<{query: string; variables?: Record<string, unknown>}>()`, nullable;
  - the method CHECK becomes `IN ('GET','POST','GRAPHQL')`;
  - the pagination CHECK adds `'relay'`.
  - Limits and relay fields live in the existing `pagination_config` jsonb.
- `apps/api/src/db/schema/connector-instances.table.ts`: `lastSyncTruncation: jsonb("last_sync_truncation").$type<SyncTruncation[]>()`, nullable.
- `zod.ts` and `type-checks.ts` follow.
- `api-endpoints.router.ts:99`: the `method` cast widens to `ApiEndpointMethod`. The create (`:532`) and patch paths write `graphql`.

### API — request building (`apps/api/src/adapters/rest-api/`)
- **New `graphql-request.util.ts`:**
  ```ts
  export function wireMethod(method: ApiEndpointMethod): "GET" | "POST";   // GRAPHQL → POST
  export function buildGraphqlBody(req: ApiGraphqlRequest, pagination: PaginationConfig, ctx: PageContext): string;
  export function assertNoGraphqlErrors(body: unknown): void;
  ```
- **`buildGraphqlBody`:**
  - Deep-copies `variables`. A string matching `/^\{\{\s*(cursor|pageNumber)\s*\}\}$/` becomes `ctx.cursor === "" ? null : ctx.cursor` (for cursor) or `ctx.pageNumber`, as a number.
  - Any other string containing `{{` throws `REST_API_TEMPLATE_UNKNOWN_VARIABLE` (400). Save-time validation already refuses it, so at run time this is a backstop.
  - For `relay`, it sets `variables[cursorVariable] = ctx.isFirstPage ? null : ctx.cursor`.
  - Returns `JSON.stringify({ query, variables })`, with `variables` omitted when empty.
- **`assertNoGraphqlErrors`:** when `body` is an object whose `errors` is a non-empty array, it throws `ApiError(502, REST_API_GRAPHQL_ERRORS, "The API returned GraphQL errors: <first message>")`.
  - The first message comes from `extractUserMessage(JSON.stringify(body))`. If none is readable, it falls back to "The API returned GraphQL errors."
  - `details: { count, messages }`: up to 5 messages, each cut to 500 characters. There's no echo of the request.
- **`fetchOnePage`** (`fetch-first-page.util.ts:56`):
  - for `GRAPHQL`, `method: "POST"`, body `buildGraphqlBody(...)`, and headers `{...templatedHeaders, "Content-Type": "application/json", Accept: "application/json"}`, set last so they win;
  - after `fetchJson`, it calls `assertNoGraphqlErrors(response.body)` unless `options.skipRecordsExtraction` (the preview).
- The same `wireMethod` applies at `fetch-first-page.util.ts:293` (stream) and `rest-api.adapter.ts:444` (total count).
- `isStreamingEligible` (`rest-api.adapter.ts:680`) also requires `method !== "GRAPHQL"`, because the `errors` check needs the whole body.
- `template.util.ts` is unchanged. `bodyTemplate` stays POST-only.

### API — pagination
- `pagination/types.ts`: `MAX_PAGES = PAGINATION_MAX_PAGES_CEILING`, imported from core. **No iterator bounds its own loop any longer.** Each is `while (true)` and ends on its own termination conditions or a guard.
- **New `pagination/budget.ts`:**
  ```ts
  export interface PageBudgetOptions { maxPages?: number; maxRecords?: number; ceilingPages?: number /* default MAX_PAGES */; strategy: PaginationConfig["strategy"]; }
  export class PageBudget {
    constructor(opts: PageBudgetOptions);
    /** Before each yielded page. false → stop (a user limit, recorded as truncation).
     *  Throws REST_API_PAGINATION_EXCEEDED when the ceiling is reached with no user maxPages. */
    admitPage(): boolean;
    /** After each fetched page: returns the records to write, sliced to maxRecords. */
    take(records: unknown[]): unknown[];
    /** Streaming path: false once maxRecords records were admitted and another arrives (truncation). */
    admitRecord(): boolean;
    get pagesFetched(): number;
    get recordsImported(): number;
    truncation(connectorEntityId: string): SyncTruncation | null;
  }
  ```
  - **`admitPage`:** returns `false` and records `maxPages` truncation when `pagesFetched === maxPages`. It records `maxRecords` truncation when `recordsImported === maxRecords`. Otherwise, at `pagesFetched === ceilingPages`, it throws.
  - **`take`:** when the page would pass `maxRecords`, it returns the first `maxRecords − recordsImported` records and records `maxRecords` truncation.
  - **Truncation is recorded only when the iterator yields another page** (or `take` cuts records, or a streamed record arrives past the limit). An upstream that ends exactly at the limit isn't truncated.
- **The ceiling message** (code unchanged): "Pagination reached the platform limit of 1,000 pages without finding the end. Set Max pages or Max records on this endpoint to import part of the data." `details: { strategy, maxPages: 1000 }`.
- **`syncOneEndpoint`** (`rest-api.adapter.ts:479`):
  - builds a `PageBudget` from the config;
  - in the buffered loop, `if (!budget.admitPage()) break` before each fetch, and passes `budget.take(fetched.records)` to `writer.add`, breaking after a page `take` cut;
  - in the streaming loop, `if (!budget.admitRecord()) break`, which ends the for-await and aborts the body.
  - Its return gains `truncation: SyncTruncation | null`. When it is set, `softDeleteBeforeWatermark` and `markDeletedFromRecordsBestEffort` are skipped, `deleted: 0`, and it logs `event: "rest-api.sync.reap-skipped"`.
- **`syncInstance`:** collects truncations. It returns `truncated` when there are any, and its `connectorInstances.update` at `:325` writes `lastSyncTruncation: truncations.length ? truncations : null`.
- **New `pagination/relay.iterator.ts`:** `relayIterator(config: PaginationRelay): PageIterator`, registered in `resolveIterator`.
  - Read `hasNextPagePath`. If it is missing on page 1, throw `REST_API_CURSOR_NOT_FOUND` naming the path; if missing later, it's done.
  - `false` → done. An empty records page → done.
  - Read `endCursorPath`. If it is null or `""` while `hasNextPage` is true, throw `REST_API_CURSOR_NOT_FOUND` ("hasNextPage is true but endCursor is empty").
  - A cursor seen before → `REST_API_PAGINATION_CURSOR_REPEATED`.
- **Guards in the existing iterators.** Each throws `ApiError(502, …)` with `details: { strategy, pageNumber }`:

  | Iterator | New behaviour |
  |---|---|
  | `cursor` | an empty records page → done; a cursor already seen this run → `REST_API_PAGINATION_CURSOR_REPEATED` |
  | `linkHeader`, `linkBody` | an empty records page → done; a next URL already seen (exact string) → `REST_API_PAGINATION_NEXT_URL_REPEATED` (no URL in message or details) |
  | `pageOffset` | a non-empty page whose records serialize identically (sha-256 of `JSON.stringify(records)`) to the previous page's → `REST_API_PAGINATION_PAGE_REPEATED` |

- **New `ApiCode`s** (`api-codes.constants.ts`, beside the `REST_API_PAGINATION_*` group, each with a JSDoc):
  - `REST_API_GRAPHQL_ERRORS`
  - `REST_API_PAGINATION_CURSOR_REPEATED`
  - `REST_API_PAGINATION_NEXT_URL_REPEATED`
  - `REST_API_PAGINATION_PAGE_REPEATED`

  User-facing messages: "The API returned the same page cursor twice, so pagination would never end." / "…the same next-page link twice…" / "…the same page of records twice; check the page parameter."

### API — seeds and copy
- `seed.service.ts:538`: `display: "API"`. Every deploy upserts it, so no migration is needed.
- `demo-seed.service.ts:138`: `"Demo API"`.
- Any thrown or user-visible message under `apps/api/src/adapters/rest-api/` that says "REST API" says "API". Log messages stay.

### Web — `apps/web/src/workflows/RestApiConnector/`
- **`ApiEndpointForm.component.tsx`:**
  - `EndpointDraft.method: "GET" | "POST" | "GRAPHQL"`, plus `graphqlQuery: string` and `graphqlVariables: string` (JSON text, `""` → none).
  - The method select gains "GraphQL". For GRAPHQL it renders `GraphqlRequestFieldsUI` in place of `BodyTemplateField`, and the strategy select offers `none` and `relay` only.
  - The `relay` strategy is hidden for GET and POST.
- **New `GraphqlRequestFields.component.tsx`:** `GraphqlRequestFieldsUI` (pure).
  - Props: `{ query, variables, onQueryChange, onVariablesChange, queryError?, variablesError?, disabled? }`.
  - A monospace query textarea, labelled "Query", with helper text "Pages with Relay set the cursor variable for you."
  - A variables JSON textarea labelled "Variables (JSON)", with helper text "Use \"{{cursor}}\" or \"{{pageNumber}}\" as a whole value."
- **`PaginationFields.component.tsx`:**
  - The relay sub-form: a "pageInfo path" field that fills `hasNextPagePath`/`endCursorPath` as `<path>.hasNextPage`/`<path>.endCursor`, a "Set the two paths separately" switch that shows both, and "Cursor variable".
  - Every strategy renders `PaginationLimitsFieldsUI` (`none` shows Max records only).
- **New `PaginationLimitsFields.component.tsx`:** `PaginationLimitsFieldsUI` (pure).
  - Props: `{ maxPages, maxRecords, onChange, errors: { maxPages?, maxRecords? }, showMaxPages }`.
  - Helper text: "Optional. Stop after this many pages (up to 1,000); the sync keeps what it imported." and "Optional. Stop after this many records (up to 1,000,000)."
- **`utils/rest-api-validation.util.ts`:**
  - `PaginationDraft` gains `maxPages: string`, `maxRecords: string`, `pageInfoPath: string`, `hasNextPagePath: string`, `endCursorPath: string`, `cursorVariable: string` and `splitRelayPaths: boolean`.
  - `paginationDraftToConfig` maps them, omitting empty limits.
  - New `validatePaginationLimits(draft): { maxPages?: string; maxRecords?: string }` returns the core messages, plus "Enter a whole number of 1 or more." for non-integers.
  - New `validateGraphqlVariables(text): string | undefined` covers JSON parse, object-only, and the placeholder rule.
  - The template-variable lint skips GraphQL, since the structural rule replaces it there.
- **`TransformEditor.component.tsx`:** `EXAMPLE_TRANSFORM`'s comment covers a GraphQL shape (`data.repository.issues.nodes`). `RestApiConnectorWorkflow.component.tsx:178`: "Connect an API". The draft → body mapping at `:654` and `:875` sends `graphql` for GRAPHQL.
- **New `apps/web/src/components/SyncTruncationNote.component.tsx`:** `SyncTruncationNoteUI` (pure).
  - Props: `{ truncations: SyncTruncation[]; entityLabels: Record<string, string> }`.
  - One line per endpoint: "<entity>: stopped at the 50-page limit, 5,000 records imported." or "…at the 250-record limit." A record count of 1 is singular.
  - It has `role="status"` only when it is live feedback, through a prop `live?: boolean`.
- **Where the note shows:**
  - `ConnectorInstanceSyncFeedbackUI` renders it when the job result has `truncated`.
  - `use-connector-instance-sync.util.ts` extracts `truncated`.
  - `ConnectorInstance.view.tsx:521` adds a "Last sync" companion row, "Sync limits", rendering the note from `ci.lastSyncTruncation`, hidden when null.
- **Storybook (`apps/web/src/stories/`).** All stories render the pure UI. These are the user's sign-off surface before the containers are wired.
  - `ApiEndpointForm.component.stories.tsx`: Get, Post, GraphQL, GraphQLWithRelay, GraphQLInvalidVariables.
  - `PaginationFields.component.stories.tsx`: one story per strategy (None, PageStyle, OffsetStyle, Cursor, LinkHeader, LinkBody, Relay, RelaySplitPaths), plus WithLimits and LimitAboveCeiling (errors shown).
  - `GraphqlRequestFields.component.stories.tsx`: Empty, Filled, VariablesError.
  - `PaginationLimitsFields.component.stories.tsx`: Empty, Set, Errors, RecordsOnly.
  - `SyncTruncationNote.component.stories.tsx`: PageLimit, RecordLimit, TwoEndpoints.
  - `ConnectorInstanceSyncFeedback.stories.tsx`: a new Truncated story.

### Help, site, agent and docs
- **`packages/core/src/content/`:**
  - Replace "REST API" with "API": `glossary.util.ts:81`, `faq.util.ts:49, 148`, `troubleshooting.util.ts:219`.
  - Add `aliases: ["REST", "REST API", "GraphQL", "API connector"]` to the Connector Definition glossary entry.
  - New FAQ: "Can I connect a GraphQL API?"
  - New troubleshooting entries, each naming the permission (connector write), never a role:
    1. "An API sync stopped before importing everything": a limit was reached; raise or clear it.
    2. "An API sync fails at the 1,000-page limit": set a limit, or check pagination.
    3. "An API sync fails with 'returned GraphQL errors'": the upstream message is quoted; fix the query or token.
    4. "An API sync fails because a page repeats": the cursor, link or page parameter.
- **Other surfaces:**
  - `apps/web/src/utils/getting-started.util.ts:19`.
  - `apps/site/src/pages/index.astro:24`, `features.astro:23, 27`, `apps/site/src/lib/use-cases.ts:48`.
  - The agent prompt follows the seeded display name, so only test fixtures change.
- **Release note:** `release-notes/unreleased/1164-api-graphql.md`, `kind: feature`: "Connect GraphQL APIs, and cap how many pages or records an API sync imports. The REST API connector is now called API."

## Migration

`cd apps/api && npm run db:generate -- --name api-graphql-and-sync-limits` creates `0147_api-graphql-and-sync-limits.sql`, committed with its journal and snapshot:
- `ALTER TABLE api_endpoint_configs ADD COLUMN graphql jsonb;`
- drop and re-add `api_endpoint_configs_method_check` (`+ 'GRAPHQL'`) and `api_endpoint_configs_pagination_check` (`+ 'relay'`). Each drop carries `-- destructive-ok: widening the … CHECK; the superset CHECK is re-added below, so every existing row still satisfies it (#1164).`, following `0107`.
- `ALTER TABLE connector_instances ADD COLUMN last_sync_truncation jsonb;`

The migration is expand-only, needs no backfill, and existing rows are valid unchanged.

## Seed

`SeedService` changes only the `rest-api` definition's `display`. It is a global seed re-upserted by `db:upgrade`, so there's no per-org backfill. The demo seed's new instance name reaches new demo orgs only.

## TDD test plan

Run from each package: `npm run test:unit` / `npm run test:integration` (never raw jest).

### Core (`packages/core`)
- `__tests__/models/api-connector.model.test.ts` (+14):
  - limits accepted at 1 and at the ceiling, refused above it with the message, refused at 0 or for non-integers;
  - `none` refuses `maxPages`;
  - a relay config parses, and is refused without GRAPHQL;
  - GRAPHQL needs `graphql`, refuses `bodyTemplate`, `totalCount`, `cursor` and `pageOffset`;
  - the variables placeholder rule (whole value OK, embedded refused, unknown refused);
  - a `cursorVariable` collision is refused;
  - a legacy config with no limits round-trips unchanged.
- `__tests__/contracts/api-connector.contract.test.ts` (+3): the probe, create and patch bodies accept a GraphQL endpoint and stay strict.
- `__tests__/models/job.model.test.ts` (+1): `truncated` parses and is absent when unset. `api-connector.model.test.ts` (+1): `SyncTruncationSchema` parses, and `lastSyncTruncation` accepts null (covered through the instance model's import).
- `__tests__/content/help-findability.test.ts` (+3): "REST", "GraphQL" and "sync stopped early" each find the right entry.
- A new `__tests__/content/api-connector-copy.guard.test.ts` (1): no "REST API" string in `src/content`.

### API unit (`apps/api`)
- New `__tests__/adapters/rest-api/graphql-request.util.test.ts` (+11):
  - `wireMethod`;
  - the cursor becomes null on the first page and a string after;
  - `pageNumber` becomes a number;
  - nested placeholders;
  - embedded or unknown placeholders throw;
  - relay sets `cursorVariable`;
  - the body has no `variables` when empty;
  - the `errors` cases: absent, empty, non-empty with data, the 5 × 500 cap, an unreadable message.
- New `__tests__/adapters/rest-api/pagination/budget.test.ts` (+10):
  - maxPages stops and records truncation only when another page is yielded;
  - an exact-end upstream isn't truncated;
  - maxRecords slices the last page to exactly N;
  - maxRecords hit on a page boundary followed by a further page;
  - `admitRecord` for streaming;
  - the ceiling throws with the new message when no user limit is set;
  - a user maxPages of 1,000 doesn't throw;
  - the ceiling input is honoured.
- New `pagination/relay.iterator.test.ts` (+7): `hasNextPage` false ends; missing on page 1 throws; missing later ends; a true flag with a null cursor throws; repeated throws; an empty page ends; the cursor flows to the next context.
- `pagination/cursor.iterator.test.ts`, `link-header.iterator.test.ts`, `link-body.iterator.test.ts`, `page-offset.iterator.test.ts` (+8): repeated cursor, URL and page; an empty page with a continuation ends; there is no internal ceiling; a URL never appears in the error.
- `fetch-first-page.util.test.ts` (+5): a GRAPHQL request is POST with JSON content type, which overrides a user header; the body is templated; errors throw; the preview skips the errors check.
- `rest-api.adapter.test.ts` (+6):
  - a truncated endpoint skips the reap and cascade with `deleted: 0`;
  - an untruncated one reaps as before;
  - `syncInstance` writes `lastSyncTruncation`, and clears it to null;
  - the result carries `truncated`;
  - GRAPHQL isn't streaming-eligible.
- `error-body.util.test.ts`: unchanged (reused).

### API integration (`apps/api`)
- `__integration__/connectors/rest-api.paginated.integration.test.ts` (+6), against the existing local upstream fixture:
  - maxPages 3 of 10 imports 3 pages and marks truncated; prior records past the limit survive a truncated re-sync;
  - maxRecords 250 at page size 100 imports exactly 250;
  - a never-ending upstream fails at the ceiling with the new message;
  - a repeated cursor fails with its code;
  - a no-limit config behaves as before.
- New `__integration__/connectors/rest-api.graphql.integration.test.ts` (+5):
  - a relay sync follows `pageInfo` across 3 pages;
  - the probe infers columns from `edges[].node` through `recordsPath`/transform;
  - a 200 + `errors` fails the probe and the sync with the upstream message;
  - page 2 errors leave page 1's records and delete nothing;
  - an endpoint PATCH during a running sync is 409 `ENTITY_LOCKED_BY_JOB`.
- The migration test needs no new case: the existing fresh-DB migration run covers it. Seed: the existing seed integration test's display-name assertion is updated.

### Web (`apps/web`)
- `ApiEndpointForm.test.tsx` (+6): the GraphQL method shows the query and variables fields and hides the body template; the strategy options per method; the relay paths fill from pageInfo; submit maps `graphql`; `expectNoAxeViolations` in GraphQL mode.
- New `GraphqlRequestFields.test.tsx` (+4) and `PaginationLimitsFields.test.tsx` (+4): rendering, change callbacks, errors shown with `aria-invalid`/`aria-describedby`, axe.
- `PaginationFields.test.tsx` (+4): limits on every strategy, `none` shows records only, the relay sub-form, the split-paths switch.
- `rest-api-validation.util.test.ts` (+8): the limits mapping and messages, variables validation, a legacy draft unchanged.
- New `__tests__/SyncTruncationNote.test.tsx` (+4): page and record copy, plural/singular, multiple endpoints, axe.
- `ConnectorInstanceSyncFeedback.test.tsx` and `use-connector-instance-sync.util.test.tsx` (+3): `truncated` extracted and rendered.
- `RestApiConnectorWorkflow.test.tsx` (+1): the dialog title "Connect an API".
- `endpoint-testability.util.test.ts`, `system.prompt.test.ts`, `station-context.tool.test.ts`, `swagger.config.test.ts` (unchanged tag), `demo-seed.counts.integration.test.ts`, `portal.service.test.ts`: fixture strings updated.

**Totals ≈ 128 new cases**, plus fixture updates.

## Acceptance criteria

- [ ] A GraphQL endpoint (bearer auth, query + variables, relay on `pageInfo`) probes with inferred columns, and its sync imports every page until `hasNextPage` is false.
- [ ] An HTTP 200 with `errors` fails the probe or sync with the upstream message. A sync that fails on a later page deletes nothing.
- [ ] Max pages 3 against 10 pages imports exactly 3 pages. The sync succeeds and shows "stopped at the 3-page limit" in the live feedback and on the connector page. Records from earlier full syncs aren't deleted.
- [ ] Max records 250 with page size 100 imports exactly 250.
- [ ] With no limits, a never-ending upstream fails at 1,000 pages with a message naming the per-endpoint limits. A repeated cursor, next link or page fails earlier with its own message.
- [ ] Limits above 1,000 pages or 1,000,000 records are refused by the API (400) and flagged on the form.
- [ ] Existing endpoints behave as before with no change to their stored config.
- [ ] No app, Help or site surface says "REST API". Searching Help for "REST" or "GraphQL" finds the API connector.
- [ ] Editing an endpoint during its sync is refused (409), as today.
- [ ] Every new or changed UI state has a Storybook story rendering the pure UI.

## Risks & rollback

- **Skipping the reap keeps stale records.** A truncated run never deletes, so records removed upstream beyond the limit linger until an untruncated sync. This is deliberate (fail-safe for data) and called out in the troubleshooting entry.
- **Removing the per-iterator ceiling.** If any caller iterates without a `PageBudget`, it could loop. Mitigation: `resolveIterator` callers are the sync loop and `fetchFirstPage` (one page). A test asserts that `syncOneEndpoint` always constructs a budget, and the probe uses only the first yield.
- **The `pageOffset` repeat guard on legitimately identical pages** (e.g. two pages of the same constant row). It is unlikely in practice. The error names the cause, and the user can set a limit.
- **Rollback.** The migration is expand-only, so reverting the code leaves the new columns and wider CHECKs harmless. GRAPHQL or relay rows written meanwhile would fail `reconstructPagination` or the method enum on the old code. They'd fail their syncs with `REST_API_PAGINATION_INVALID` rather than corrupt data.

## Files touched

- **Core:**
  - `models/api-connector.model.ts`, `models/job.model.ts`, `models/connector-instance.model.ts`
  - `contracts/api-connector.contract.ts` (if its bodies need explicit widening)
  - `content/glossary.util.ts`, `faq.util.ts`, `troubleshooting.util.ts`
  - tests: `models/api-connector.model.test.ts`, `contracts/api-connector.contract.test.ts`, `content/help-findability.test.ts`, new `content/api-connector-copy.guard.test.ts`
- **API:**
  - `db/schema/api-endpoint-configs.table.ts`, `connector-instances.table.ts`, `zod.ts`, `type-checks.ts`
  - `drizzle/0147_…sql` + journal + snapshot
  - `adapters/rest-api/graphql-request.util.ts` (new), `fetch-first-page.util.ts`, `rest-api.adapter.ts`
  - `pagination/{types,index,budget (new),relay.iterator (new),cursor.iterator,page-offset.iterator,link-header.iterator,link-body.iterator}.ts`
  - `constants/api-codes.constants.ts`, `routes/api-endpoints.router.ts`
  - `services/seed.service.ts`, `demo-seed.service.ts`
  - the test files above
- **Web:**
  - `workflows/RestApiConnector/{ApiEndpointForm,PaginationFields,TransformEditor,RestApiConnectorWorkflow}.component.tsx`
  - new `GraphqlRequestFields.component.tsx`, `PaginationLimitsFields.component.tsx`
  - `utils/rest-api-validation.util.ts`
  - `components/SyncTruncationNote.component.tsx` (new), `components/ConnectorInstanceSyncFeedback.component.tsx`
  - `utils/use-connector-instance-sync.util.ts`, `utils/getting-started.util.ts`
  - `views/ConnectorInstance.view.tsx`
  - six story files in `src/stories/`, and the tests above
- **Site:** `pages/index.astro`, `pages/features.astro`, `lib/use-cases.ts`.
- **Other:** `release-notes/unreleased/1164-api-graphql.md`.

## Next step

`docs/API_GRAPHQL.plan.md` sequences this into about seven TDD slices on this branch:
1. Core schemas + migration.
2. `PageBudget`, the guards and the ceiling rework.
3. Truncation through the sync, result and instance row.
4. The GraphQL request, `errors` and `relay`.
5. **Web pure UI + Storybook stories.** This is the user's sign-off checkpoint before wiring.
6. Web containers, mapping and the instance view.
7. The rename, Help, site, troubleshooting and release note.
