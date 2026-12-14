# Capped results: say so, and page every row — Spec

This spec pins the contract for [#1267](https://github.com/EnterpriseBT/portal-ai/issues/1267), from `docs/CAPPED_RESULTS.discovery.md` (confirmed 2026-12-14). It covers:
- the handle envelope without `sampled`;
- a total order staged with each handle;
- the handle read route's `cursor` continuation past the 100,000-row saved copy;
- the core `PartialDataNotice` and its text;
- the table pager;
- the agent's stored summary and tool copy;
- the docs.

## Key decisions (flag for review)

1. **`sampled` and `sampleSize` leave the envelope, and `SAMPLING_THRESHOLD` is deleted.** Nothing was ever sampled. This is a clean cut with no alias.
2. **The notice wording for an inexact total is "at least".** Discovery said "about", but `matchedCount` is a lower bound when inexact (`portal-sql.contract.ts`), and `dataCapNote` already says "at least". "About" would be wrong.
3. **The extra sort order is applied inside the SQL session.** A result's column names exist only after it runs, so `produce` asks `runSqlQuery` for a *stable order*. The session reads the projection's columns with a zero-row run (`LIMIT 0`), picks the tiebreaker (`_record_id`, else `id`), and stages `ORDER BY <the query's order>, <tiebreaker>`. The order is recorded in the handle's meta as `_order`.
4. **A continuation exists only when all of these hold:**
   - the result is truncated, and `sql` is not null;
   - the query has no top-level LIMIT, OFFSET or aggregate (`needsImplicitLimit`);
   - each top-level ORDER BY item is a plain output column or position;
   - a tiebreaker exists.

   Otherwise the saved copy is all there is: the pager ends there and the notice says the rest can't be paged. This is discovery's recommendation 5. It keeps the analyst's order, and never re-orders a result by its key.
5. **The cursor is opaque and unsigned.** It holds the last row's key values (limited to string, number, boolean or null), its absolute position and a fingerprint of the handle's SQL and order. Values become SQL literals only through `sqlLiteral`. A tampered cursor can only move the starting point within a result the reader can already read. It re-runs as the handle's user: the reader, or for a pin, its definer after the pin's per-read check.
6. **Pages past the cap can only be reached by Next.** Previous uses cursors the client kept for pages it visited. When the final page lies past the saved copy, Last becomes "Go to last saved page", the page holding row 100,000, and Next goes on from there. Amended after the adversarial walk, where row 100,001 was 1,000 Next clicks away.
7. **Paging past the cap is free, on every tier, and rate-limited per user.** It gets its own bucket, `handle-pages` (`AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN`, default 120). It is bounded by `STATEMENT_TIMEOUT_MS` and by the shared pool's admission wait. Offset reads within the saved copy aren't counted in it.
8. **Failures (from the PRD):**
   - an expired handle is renewed through the widget's existing refresh, and paging resumes at the same offset or cursor;
   - lost access ends the table: rows never outlive the reader's access (#1038). A portal table's page answers the expired-handle 404 for a stale reference, its renewal is refused, and it shows "This result is no longer available to you."; a page refused outright (403, `PERMISSION_DENIED`, `PORTAL_RESULT_*`) drops the rows and gives the server's reason, so a pin manager still reads whose access ended. Amended after the smoke walk and its review;
   - a failed page keeps the rows on screen, and the pager stays on their page. A server error, rate limit or dropped connection offers Retry; any other refusal says why without Retry, and Next asks again (amended after the adversarial walk, where a removed sort column left a Retry that could never succeed).

## Scope

### In scope
- The core envelope contract, constants, `PartialDataNotice`, `partialDataNote` and `DataTableBlock` paging.
- The API: the stable order in `runSqlQuery`/`produce`, `getPage` with the continuation, the handle read route, the rate bucket, the stored summary, and the tool descriptions with their mirrors.
- The web: the TableWidget pager, and the notice in D3Widget, MapWidget (inline cap) and VisualDataTable.
- The docs: FAQ, glossary, troubleshooting, the ACR rows, `A11Y_AUDIT.md` KB-09, and the release note.

### Out of scope
- Server-side search and sort on paged tables (#1305).
- Export (#912).
- The editable-pins page (#1262, #1264).
- Charts paging past the cap (#1264).
- The map's tile notices (aggregated tiles).

## Surface

### Core: `packages/core/src/contracts/portal-sql.contract.ts`

- `QueryHandleEnvelopeFieldsSchema` loses `sampled` and `sampleSize`. `QueryHandleEnvelopeSchema` loses its `superRefine` and becomes the fields schema itself. The type `QueryHandleEnvelope` is otherwise unchanged. Every `.extend()` of the fields schema (d3, data-table, map-spec, pinned-result) loses the two fields with it.
- New schemas for the read route:

```ts
/** GET /api/portal-sql/handle/:handleId query (#1267). */
export const QueryHandleSnapshotQuerySchema = z
  .object({
    offset: z.coerce.number().int().nonnegative().optional(),
    limit: z.coerce.number().int().min(1).max(5_000).default(1_000),
    cursor: z.string().min(1).max(4_096).optional(),
  })
  .refine((q) => !(q.offset !== undefined && q.cursor !== undefined), {
    message: "Pass offset or cursor, not both",
    path: ["cursor"],
  });

/** One page of a handle (#1267). `range` is 1-based and inclusive; empty ⇒ null. */
export const QueryHandleSnapshotResponseSchema = z.object({
  rows: z.array(z.record(z.string(), z.unknown())),
  /** Rows in the saved copy (`rowCount`). */
  total: z.number().int().nonnegative(),
  offset: z.number().int().nonnegative(),
  limit: z.number().int().positive(),
  range: z.object({ from: z.number().int().positive(), to: z.number().int().positive() }).nullable(),
  truncated: z.boolean(),
  matchedCount: z.number().int().nonnegative().optional(),
  matchedCountExact: z.boolean().optional(),
  /** Whether rows past the saved copy can be paged (Key decision 4). */
  continuable: z.boolean(),
  /** Opaque; present when this page ends at or past the saved copy's end and more rows follow. */
  nextCursor: z.string().nullable(),
});
export type QueryHandleSnapshotResponse = z.infer<typeof QueryHandleSnapshotResponseSchema>;
```

- `swagger.config.ts` `QueryHandleSnapshotResponse` (`:2488`) is regenerated from the new schema with `z.toJSONSchema`.

### Core: `packages/core/src/constants/large-data-ops.constants.ts`
- Delete `SAMPLING_THRESHOLD` (`:30`), and every use of it in `portal-sql-handle.service.ts` (`:197-199`, `:269-271`, `:410-412`).

### Core: `packages/core/src/utils/partial-data-note.util.ts` (new; replaces `apps/web/src/utils/data-cap-note.util.ts`)

```ts
export interface PartialDataNoteInput {
  /** Rows (or features) the view can show: the saved count for a chart, or the reachable count for a table that can't continue. */
  shown: number;
  matchedCount?: number;
  matchedCountExact?: boolean;
  truncated: boolean;
  unit: "rows" | "features";
  /** "table": the pager can't go further; "chart"/"map": a drawing of the first rows. */
  surface: "table" | "chart" | "map" | "data";
}
export function partialDataNote(input: PartialDataNoteInput): string | undefined;
```

It returns `undefined` when `!truncated`, or when `matchedCount` ≤ `shown`. Otherwise the sentence is built from parts. Numbers are formatted `en-US`.

The total part:

| `matchedCount` | `matchedCountExact` | Total part |
|---|---|---|
| present, > `shown` | true | `of 1,234,567` |
| present, > `shown` | false or absent | `of at least 1,234,567` |
| absent | — | `of more than 100,000` (i.e. `shown`) |

The lead and tail by surface:

| `surface` | Lead | Tail |
|---|---|---|
| `table` | `Showing the first 100,000` | ` rows. The rest can't be paged here.` |
| `data` | `Showing the first 100,000` | ` rows.` |
| `chart` | `This chart draws the first 100,000` | ` rows.` |
| `map` | `Showing the first 5,000` | ` features.` |

### Core: `packages/core/src/ui/PartialDataNotice.tsx` (new, pure UI)

```ts
export interface PartialDataNoticeProps {
  /** From `partialDataNote`; undefined renders the reserved line empty. */
  message?: string;
  "data-testid"?: string;
}
```

- It renders a caption line with a fixed `min-height` (a theme style, never `sx`), so the layout never shifts when the message arrives.
- Beside the caption, it renders a `StatusMessage visuallyHidden` that stays mounted for the component's lifetime and receives `message`.
- It is exported from `@portalai/core/ui`, with a story (`PartialDataNotice.stories.tsx`) for each surface and total shape.

### Core: `packages/core/src/ui/DataTableBlock.tsx`

`DataTableBlockPaging` gains:

```ts
  /** #1267: `total` is a lower bound: the label reads "of at least N". */
  totalIsLowerBound?: boolean;
  /** #1267: pages at or after this index are reached only by Next (a keyset continuation). When the final page lies there, Last jumps to the page before this index ("Go to last saved page"). Absent ⇒ every page is jumpable. */
  sequentialFrom?: number;
  /** #1267: overrides Next's availability (false at the continuation's end). */
  hasNext?: boolean;
```

`labelDisplayedRows` reads `from–to of [at least ]count`.

### API: stable order (`apps/api/src/services/portal-sql.service.ts`, new `portal-sql-order.util.ts`)

```ts
export interface HandleOrderKey { column: string; direction: "asc" | "desc"; nulls: "first" | "last" }
export interface HandleOrder {
  keys: HandleOrderKey[];
  /** The unique tiebreaker column, always last, ascending. */
  tiebreaker: "_record_id" | "id";
}
/** The query's top-level ORDER BY as output-column keys; null when an item isn't a plain column or position, or when there is a top-level LIMIT, OFFSET or aggregate. [] when there is no ORDER BY. */
export function resolveOrderKeys(sql: string, columns: string[]): HandleOrderKey[] | null;
```

`resolveOrderKeys` reads `SelectStmt.sortClause` from `parsePortalSql(sql).statement`:
- A `SortBy` whose node is a one-field `ColumnRef` naming an output column becomes that column. A positive integer `A_Const` *n* becomes `columns[n-1]`. Anything else returns `null`.
- `SORTBY_DEFAULT` and `SORTBY_ASC` become `asc`, and `SORTBY_DESC` becomes `desc`.
- Nulls follow `sortby_nulls`, or Postgres's default when unset: `asc` → `last`, `desc` → `first`.

`PortalSqlParams` gains `stableOrder?: boolean`, and the response gains `appliedOrder?: HandleOrder | null`. With `stableOrder`, inside the session:
1. `SELECT * FROM (<fenced>) _d LIMIT 0` reads the columns (`result.fields`).
2. The tiebreaker is resolved, then the keys.
3. When both resolve, the executed SQL is `SELECT * FROM (<fenced>) _s ORDER BY <keys with explicit NULLS>, "<tb>" ASC LIMIT <rowCap+1>`, and the exact count runs as before. Otherwise the existing path runs unchanged.

`produce` passes `stableOrder: true` and stores `_order: HandleOrder | null` in `StoredHandleMeta`.

### API: `PortalSqlHandleService.getPage` (`portal-sql-handle.service.ts`)

```ts
static async getPage(
  handleId: string,
  req: { offset?: number; cursor?: string; limit: number }
): Promise<QueryHandleSnapshotResponse>;
```

- **`offset`:** serves the saved copy, exactly as `getSnapshot` does. If `continuable` and the page runs past `rowCount`, it fills the remainder from the continuation, seeded by the last saved row. `nextCursor` is set when the page ends at or past the saved copy's end and more rows follow.
- **`cursor`:** the cursor is decoded, and its fingerprint (`sha256(sql + JSON(_order))`, first 16 hex characters) must match. The continuation then runs, as the handle's user:

  ```sql
  SELECT * FROM (<fenced sql>) "_cur" WHERE <after> ORDER BY <order> LIMIT <limit + 1>
  ```

  The extra row decides `nextCursor`. `range.from` is the cursor's position + 1.
- **`<after>` is the lexicographic "after" over (keys…, tiebreaker).** It's built by `keysetAfterSql(order, values)` in `portal-sql-order.util.ts`. Per key, with v the cursor value:

  | Direction / nulls | v not null: strictly after | v null: strictly after |
  |---|---|---|
  | asc, nulls last | `k > v OR k IS NULL` | none (nulls are last) |
  | asc, nulls first | `k > v` | `k IS NOT NULL` |
  | desc, nulls first | `k < v` | `k IS NOT NULL` |
  | desc, nulls last | `k < v OR k IS NULL` | none |

  Equality is `k = v`, or `k IS NULL` when v is null. The tiebreaker is never null. The whole condition is the OR over i of (keys before i equal AND key i strictly after).
- **Cursor schema** (zod, in the util), `base64url(JSON)`:

  ```ts
  { v: 1, f: string /* fingerprint */, p: number /* position of last row, ≥ rowCount */,
    after: Array<string | number | boolean | null> /* keys + tiebreaker, length = keys+1 */ }
  ```

  Dates are carried as ISO strings. A bad, mismatched or wrong-length cursor, a null tiebreaker, or a position before the last saved row is rejected with `400 PORTAL_SQL_HANDLE_CURSOR_INVALID` (the last two added after the adversarial walk, where a forged cursor labelled the reader's rows with a false range).
- **Not continuable:** a `cursor` request is rejected with `400 PORTAL_SQL_HANDLE_CURSOR_INVALID`.
- `getSnapshot` stays for its internal callers (`streamHandle`, D3 progressive reads). `streamHandle` itself is unchanged.

### API: route `GET /api/portal-sql/handle/:handleId` (`portal-sql-handle.router.ts:90-151`)

- The query is parsed with `QueryHandleSnapshotQuerySchema` through `invalidPayload(ApiCode.PORTAL_SQL_INVALID_QUERY, …)`, which replaces the hand check at `:98-104`.
- The access checks are unchanged (org → pin `authorizeHandleRead` → caller `_userId` + `authorizeCallerRead`).
- A `cursor` request passes `authenticatedRateLimit({ bucket: "handle-pages", limitPerMinute: environment.AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN })` before it runs, invoked in-route. Over the limit, it answers `429 PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED` with `retryAfterSeconds`.
- The route answers `getPage(...)` and calls `setDbCancelPolicy("always")` (it's read-only).
- The `@openapi` block documents `cursor`, the `400` codes and the `429`.
- The `route-authorization.map.ts` entry (`:465`) is unchanged in kind (read) and notes the bucket.

New `ApiCode`s: `PORTAL_SQL_INVALID_QUERY`, `PORTAL_SQL_HANDLE_CURSOR_INVALID`, `PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED`. `AuthRateLimitBucket` gains `"handle-pages"`, with the key prefix `authed-handle-pages` and the refusal "Too many table page requests.". The new environment variable is `AUTH_HANDLE_PAGE_RATE_LIMIT_PER_MIN` (default 120), added to `.env.example` and the Helm env (`_env.tpl`, `values.yaml`, README).

### API: the agent's stored summary and tool copy

- `StoredResultSummary` (`stored-result.util.ts:35`) gains `truncated?: true`, `matchedCount?: number` and `matchedCountExact?: boolean`, copied from the result when `truncated`.
- `describeStoredResult` then reads:

  ```text
  [Previous <tool> result: the first 100,000 of 1,234,567 rows (capped; compute figures in SQL over the whole result), columns: [...]. …]
  ```

  When the total is inexact, it says "of at least".
- Each of these tool descriptions gains one sentence: `sql-query.tool.ts`, `display-entity-records.tool.ts`, `visualize-d3.tool.ts`, `visualize-map.tool.ts`, and their `builtin-toolpacks.ts` mirrors. The sentence: *"A result over 100,000 rows comes back `truncated` with its true `matchedCount`; never compute a figure from the returned rows: count, sum or average in SQL over the whole result."* The `agent-prefix.budgets.ts` budgets are raised to match, with the reason in the commit.
- `portal.service.ts:795` and `webhook.tool.ts:355` stop reading `sampled`.

### Web

- **TableWidget** (`modules/TableWidget/TableWidget.component.tsx`):
  - It renders `DataTableBlock` with `paging` whenever `total > rowsPerPage` or `truncated`.
  - Pages come from a new `sdk.portalSql.handlePage` (`useAuthMutation`, GET, `{handleId, offset?, cursor?, limit}`). It keeps a `page → cursor` map for pages past the saved copy, and resets to page 0 when rows per page changes.
  - The `paging` props are set as follows: `total = matchedCount ?? total`, `totalIsLowerBound = !matchedCountExact`, `sequentialFrom = ceil(rowCount / rowsPerPage)` when `continuable`, and `hasNext = nextCursor != null` past the saved copy.
  - When `!continuable && truncated`, the last saved page shows `PartialDataNotice` with `surface: "table"`. It replaces the `query-result-row-cap-notice` `Alert` (`:147-170`) and `SNAPSHOT_LIMIT`.
  - Failure states:

    | Failure | Behaviour |
    |---|---|
    | `READ_HANDLE_EXPIRED` | The widget's refresh runs, then the same page is requested again. The line "Rows now come from a fresh run." is shown under the table. |
    | `403`, `404` or `422` `PORTAL_RESULT_*` | The rows stay. `serverErrorMessage` is shown in a `StatusMessage` error, and Next is disabled. |
    | 5xx, 429 or no response (status 0) | The rows stay, and the pager stays on their page. An error `StatusMessage` is shown with a **Retry** button for the failed page. |
    | Any other refusal | The same, without Retry: asking again won't help. Next asks again. |
- **D3Widget:** once rendering completes with `truncated`, it shows `PartialDataNotice` (`surface: "chart"`, `shown = rowCount`). The transient "Rendering X of Y" stays.
- **MapWidget:** the inline cap caption (`:265-271`, `:819-826`) becomes `PartialDataNotice` (`surface: "map"`). The tile notices are unchanged.
- **VisualDataTable:** the caption from `dataCapNote` becomes `PartialDataNotice` (`surface: "data"`). `data-cap-note.util.ts` and its test are deleted.

### Docs

- `faq.util.ts:439` and `glossary.util.ts:428`: replace "you see every row" with what's true: a table pages through every row; a chart or map draws the first 100,000 rows and says so.
- `troubleshooting.util.ts`: a new entry, "I only see some of my rows". It covers the cause (the saved copy is capped; some results can't be paged past it) and the fix (page the table; ask for a narrower or aggregated query; export, once #912 ships). It gets help-search aliases ("missing rows", "only 100,000").
- `ACCESSIBILITY_CONFORMANCE_REPORT.md` rows 1.1.1, 1.3.1 and 4.1.3, and `A11Y_AUDIT.md` KB-09.
- `release-notes/unreleased/1267-capped-results.md`, `kind: update`.

## Migration / Seed

None. No schema change. Handles live in Redis with a 24h TTL. A handle staged before this ships has no `_order`, so it isn't `continuable` and pages its saved copy.

## TDD test plan

Run from each package with `npm run test:unit` / `npm run test:integration`, never raw jest.

### Core (`packages/core`): ≈ 26 cases
- `__tests__/utils/partial-data-note.util.test.ts`: each surface × exact, inexact and absent totals; undefined when not truncated or when matched ≤ shown; number formatting (≈ 14).
- `__tests__/ui/PartialDataNotice.test.tsx`: renders the message; the reserved line is present when there's no message; the live region stays mounted and updates; axe (≈ 5).
- `__tests__/ui/DataTableBlock.test.tsx`: "of at least"; Last becomes "Go to last saved page" from `sequentialFrom`, disabled on that page; `hasNext=false` disables Next; axe holds (≈ 5).
- `portal-sql.contract` test: no `sampled`/`sampleSize`; the query schema refuses offset with cursor and a limit over 5,000 (≈ 2).

### API unit (`apps/api`): ≈ 30 cases
- `__tests__/services/portal-sql-order.util.test.ts`:
  - `resolveOrderKeys`: by name, by position, ASC/DESC, explicit and default nulls; null for an expression, a function, a top-level LIMIT or an aggregate; `[]` for no ORDER BY.
  - `keysetAfterSql` for each direction/nulls row, with a null value and multiple keys; literals escaped.
  - Cursor encode and decode, with rejections for type, length and fingerprint (≈ 20).
- `stored-result.util.test.ts`: the truncated summary (exact and inexact); untruncated unchanged (≈ 3).
- `portal-sql-handle.router.test.ts`: the query schema's 400s; a cursor counted in the bucket and an offset not; 429 code (≈ 4).
- `tools.service.test.ts` budgets and `builtin-toolpack-schema-parity`: green with the new sentence (≈ 3, existing).

### API integration (`apps/api`, real Postgres + Redis): ≈ 12 cases
`__integration__/services/portal-sql-handle.integration.test.ts` (seeding a table past `HANDLE_ROW_CAP`, as the #129 test at `:122` does with 120,000 rows; one seeded table shared across the cases):
- the staged copy is in (order, tiebreaker) order;
- paging by offset then cursor across the boundary yields every row exactly once, compared with `ORDER BY` over the whole table;
- the same with rows inserted before and after the cursor between pages (none repeated; inserts behind the cursor not shown, inserts ahead shown);
- DESC and NULLS keys across the seam;
- not continuable for an expression ORDER BY, no tiebreaker, `sql: null`, or a top-level LIMIT;
- a cursor from another handle's SQL is refused.

`__integration__/routes/portal-sql-handle.router.integration.test.ts`:
- a pin handle's cursor page re-checks the definer, and an unshared pin refuses the next page;
- a caller handle whose view was revoked refuses the cursor page even inside the 30s decision cache (the re-run fails under the reader role).

### Web (`apps/web`): ≈ 16 cases
- `TableWidget.test.tsx`:
  - paging within the saved copy, then into the continuation via cursor;
  - Previous past the cap uses a stored cursor;
  - rows-per-page change resets to page 0;
  - the not-continuable notice on the last saved page;
  - expired → refresh → same page with the fresh-run line;
  - a lost-access refusal drops the rows and shows the server's reason; another 4xx keeps the rows, stays on their page and offers no Retry;
  - error + Retry for 5xx/429/status 0, error alone otherwise, the pager on the page shown;
  - axe (≈ 10).
- `D3Widget.test.tsx` and `MapWidget.test.tsx`: the notice when truncated, and none otherwise (≈ 4).
- `VisualDataTable.test.tsx`: the notice replaces the caption (≈ 2).

### Docs (core content): ≈ 3 cases
- `help-findability.test.ts`: "missing rows" finds the troubleshooting entry.
- The glossary/FAQ pins still pass with the new copy.
- `permission-copy` guards.

**Totals ≈ 87 cases.**

## Acceptance criteria

- [ ] Every table, chart, map and Show data view that shows fewer rows than its result has states the shown count and the true total ("at least" when inexact), and announces it. No view of a truncated result lacks it.
- [ ] A table result over 100,000 rows with a plain ORDER BY and a `_record_id`/`id` column pages from row 1 to the last row, with nothing repeated or skipped, including when rows are inserted between pages.
- [ ] A result that can't continue pages its saved copy, and its last page says the rest can't be paged here.
- [ ] An expired handle resumes at the same page. Lost access ends the table, with "This result is no longer available to you." or the server's reason (#1038). A failed page keeps the page shown; Retry is offered where retrying can help.
- [ ] Paging past the cap is limited per user (429 `PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED`) and is never metered.
- [ ] On a later turn the agent reads "the first N of M rows (capped…)" for a capped result, and the four tool descriptions tell it to compute figures in SQL.
- [ ] No envelope, contract or UI mentions `sampled`, and the FAQ and glossary no longer claim every row is shown.

## Risks & rollback

- **Staging with an extra ORDER BY adds a sort** (a top-N heap of `HANDLE_ROW_CAP + 1`) to every large `produce`. It's bounded by `STATEMENT_TIMEOUT_MS`, and the exact count already scans the whole result. A query that times out through it fails as it would today (`PORTAL_SQL_TIMEOUT`). Rollback is dropping `stableOrder: true` in `produce`, after which handles aren't continuable.
- **Each page past the cap re-sorts the whole result.** The cost is held by the per-user bucket, the statement timeout and the pool's admission wait (#698). Overload fails closed with a 503 or 429, never an unbounded wait.
- **Cursor values become SQL literals.** The zod type limits, `sqlLiteral` escaping and the fingerprint bound them. The re-run is read-only under the reader's or definer's role. The adversarial phase probes crafted cursors.
- **Access fails closed:** each continuation re-runs under the role. Rate limiting fails open on a Redis outage, like the existing buckets.
- **The contract cut (`sampled`)** breaks anything reading the field. The repo has three readers, and all of them change in this PR. No production data stores envelopes long-term (24h TTL).

## Files touched

- **Core**
  - new: `src/utils/partial-data-note.util.ts`, `src/ui/PartialDataNotice.tsx` (+ story)
  - edit: `src/contracts/portal-sql.contract.ts`, `src/constants/large-data-ops.constants.ts`, `src/ui/DataTableBlock.tsx`, `src/registries/builtin-toolpacks.ts`, `src/content/{faq,glossary,troubleshooting,help-search}.util.ts`
  - extending contracts (d3, data-table, map-spec, pinned-result) as the type-check requires
- **API**
  - new: `src/services/portal-sql-order.util.ts`
  - edit: `src/services/portal-sql.service.ts`, `src/services/portal-sql-handle.service.ts`, `src/routes/portal-sql-handle.router.ts`, `src/middleware/authenticated-rate-limit.middleware.ts`, `src/environment.ts`, `.env.example`, `src/constants/api-codes.constants.ts`, `src/config/swagger.config.ts`, `src/services/stored-result.util.ts`, `src/services/portal.service.ts`, `src/tools/{sql-query,display-entity-records,visualize-d3,visualize-map,webhook}.tool.ts`, `src/__tests__/services/agent-prefix.budgets.ts`, `src/__tests__/config/route-authorization.map.ts`
- **Web**
  - edit: `src/api/portal-sql.api.ts`, `src/modules/TableWidget/TableWidget.component.tsx`, `src/modules/D3Widget/D3Widget.component.tsx`, `src/modules/MapWidget/MapWidget.component.tsx`, `src/components/VisualDataTable.component.tsx`
  - delete: `src/utils/data-cap-note.util.ts` (+ test)
- **Helm:** `deploy/helm/portalai/{values.yaml,templates/_env.tpl,README.md}` (the new env var)
- **Docs:** `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`, `docs/A11Y_AUDIT.md`, `release-notes/unreleased/1267-capped-results.md`

## Next step

`docs/CAPPED_RESULTS.plan.md` slices this into about 8 TDD commits on this branch:
1. `partialDataNote` + `PartialDataNotice` (core).
2. The envelope cut (`sampled`, `SAMPLING_THRESHOLD`).
3. `resolveOrderKeys` / `keysetAfterSql` / the cursor util.
4. Stable-order staging in `runSqlQuery`/`produce`.
5. `getPage` + the route + the rate bucket, with the boundary and concurrency integration tests.
6. `DataTableBlock` paging props + the TableWidget pager.
7. The notice on the chart, map and Show data.
8. The agent summary and descriptions, then the docs and the release note.
