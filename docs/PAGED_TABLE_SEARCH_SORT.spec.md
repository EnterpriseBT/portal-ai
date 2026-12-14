# Search and sort every row of a paged table — Spec

Pins the contract for server-side search and column sort over a query handle, so a paged table searches and sorts its whole result. Discovery: `docs/PAGED_TABLE_SEARCH_SORT.discovery.md` (confirmed 2026-12-14). Issue: [#1305](https://github.com/EnterpriseBT/portal-ai/issues/1305). It builds on #1267's pager: the saved copy, cursor pages past it, and renewal.

## Key decisions (flag for review)

1. **A search or sort is a derived handle.** The first request for a (search, sort) pair stages a new handle from the parent's SQL, wrapped with the search's `WHERE` and the sort's `ORDER BY`. It runs as the parent's `_userId` (the reader, or a pin's definer). Pages after that are #1267's pages over the derived handle, unchanged.
2. **The wrapper is built inside `runSqlQuery`'s session**, after the zero-row describe that #1267 already runs. That gives it the result's real column names and type OIDs, so the search covers the right columns and the sort column is checked against the result itself. It runs under the same views, reader role and read-only transaction as the parent query, so it can read nothing the parent couldn't.
3. **The derived handle's order is built, not parsed.** The sort column with explicit NULLS, then `_record_id`. It continues past 100,000 rows only when the parent could (`isContinuable`) and the sort column's type is in `SCALAR_KEY_TYPES`.
4. **Search is case-insensitive and per column.** It is `"c"::text ILIKE '%term%'`, OR'd over the result's scalar columns except names starting with `_`. The term enters SQL only as `sqlLiteral('%' + escapeLike(term) + '%')`.
5. **Clicking a column replaces the query's own order.** The sort cycles ascending → descending → off, and off is the query's own order (the parent handle). A search without a sort keeps the parent's `_order` when it has one.
6. **The count** is the exact `count(*)` of the derived query, or "at least N" when that count times out. There is no "about N" (the issue was amended).
7. **A handle with no SQL, or a transform,** is searched and sorted in process over its saved copy, and the result is staged as a derived handle. The response says `scope: "saved"`, and the notice says the rest isn't included.
8. **The derived handle's id never leaves the server.** Every request authorizes on the parent, through the pin branch or `authorizeCallerRead`. A parent keeps its 20 most recent derived handles.
9. **Building a derived handle counts once in the `handle-pages` bucket** (120 a minute per user) and is cancelled when the request closes. Pages that re-run the query count as in #1267.

## Scope

### In scope
- Search and sort parameters on `GET /api/portal-sql/handle/:handleId`, and derived handles in Redis.
- Server-side search and sort in `DataTableBlock`'s paging mode, wired through `useHandlePages` into the table widget (chat sessions and the pin page) and Show data (`VisualDataTable`).
- The saved-copy path for handles without SQL, and its notice.
- Help (Query Handle glossary entry, troubleshooting), the ACR rows, and the release note.

### Out of scope
- Per-column filters, search and sort on small results that fit one page (those keep in-browser search and sort), export (#912), and searching inside charts and maps.
- Agent tools and the system prompt. A reader sorts by clicking; the agent still re-runs SQL when asked.
- pg_trgm. A wrapped query can't use the wide tables' trigram indexes.

## Surface

### Core contract — `packages/core/src/contracts/portal-sql.contract.ts`

```ts
/** The longest search a handle read accepts (#1305). */
export const QUERY_HANDLE_SEARCH_MAX_LENGTH = 200;

export const QueryHandleSnapshotQuerySchema = z
  .object({
    offset: …, limit: …, cursor: …,                  // unchanged
    /** #1305: case-insensitive text every row of the result must contain in
     *  some column. Trimmed; empty means no search. */
    search: z.string().trim().max(QUERY_HANDLE_SEARCH_MAX_LENGTH).optional()
      .transform((s) => (s ? s : undefined)),
    /** #1305: a column of the result to sort the whole result by. */
    sortBy: z.string().min(1).max(128).optional(),
    sortDir: z.enum(["asc", "desc"]).optional(),
  })
  .refine(/* offset xor cursor, unchanged */)
  .refine((q) => q.sortDir === undefined || q.sortBy !== undefined, {
    message: "sortDir needs sortBy", path: ["sortDir"],
  });
```

- When `sortBy` is given without `sortDir`, the direction is `asc`.
- An unknown column fails in the service (not here): 400 `PORTAL_SQL_INVALID_QUERY` "Can't sort by <name>: it isn't a column of this result."
- Amended at code review: a name the result has twice (a join's `a.id, b.id`) is left out of the search, and a sort by it is 400 "Can't sort by <name>: the result has more than one column by that name." A column that isn't a plain value (json, arrays, geometry) sorts by its `::text`, with no continuation. The saved-copy path searches plain values only and sorts numeric and time text by value. The web drops a sort the result refuses and keeps its reason on screen.
- `QueryHandleSnapshotResponseSchema` gains `scope: z.enum(["result", "saved"]).optional()`. `"saved"` means the search or sort covered only the saved copy. Absent means the whole result.

### API — `apps/api/src/services/portal-sql-view.util.ts` (new, pure)

```ts
export interface HandleView {
  search?: string;
  sort?: { column: string; direction: "asc" | "desc" };
}
export function viewFromQuery(q: QueryHandleSnapshotQuery): HandleView | null;   // null ⇒ no view
export function viewKey(view: HandleView): string;          // sha256 of canonical JSON, first 16 hex
export function searchPredicateSql(term: string, columns: ResultColumn[]): string;
export function buildViewSql(input: {
  sql: string; columns: ResultColumn[]; view: HandleView;
  parentOrder: HandleOrder | null; parentContinuable: boolean;
}): { sql: string; order: HandleOrder | null };
export function applyViewToRows(
  rows: Record<string, unknown>[], view: HandleView,
): Record<string, unknown>[];
```

**`searchPredicateSql`**
- It returns `(<c1> OR <c2> …)`, where each term is `quoteIdent(c)::text ILIKE <lit>` over the columns that pass `isSearchable`: the name doesn't start with `_`, and the type is in `SCALAR_KEY_TYPES`.
- No `ESCAPE` clause (amended in slice 2): it parses as a call to `pg_catalog.like_escape`, which the SQL validator refuses when a cursor page re-runs the derived query. A backslash is `LIKE`'s default escape character, so `escapeLike`'s output means the same.
- `<lit>` is `sqlLiteral('%' + escapeLike(term) + '%')`. `escapeLike` is imported from `utils/filter-sql.util.ts`.
- With no searchable column it returns `FALSE`.

**`buildViewSql`** emits:

```
SELECT * FROM (
<fenceSql(sql)>
) "_v"[ WHERE <predicate>][ ORDER BY <orderSql>]
```

The ORDER BY depends on the sort:
- **With a sort:** the column must be in `columns`, or it throws the 400 above. The key is `{column, direction, nulls: asc ? "last" : "first"}`.
  - The order includes the `_record_id` tiebreaker when `columns` holds `_record_id` exactly once.
  - The order is returned as `order` only when `parentContinuable` holds and the key's type is in `SCALAR_KEY_TYPES`. Otherwise `order` is null and the result is staged sorted, without continuation.
- **Without a sort:** the ORDER BY is `orderBySql(parentOrder)` when there is a `parentOrder`, which is also returned as `order`. Otherwise there is no ORDER BY and `order` is null.

**`applyViewToRows`** is the saved-copy path. It matches `DataTableBlock`'s client rules:
- **Search:** `String(v ?? "").toLowerCase().includes(term.toLowerCase())` over keys not starting with `_`.
- **Sort:** `localeCompare(…, undefined, { numeric: true })`, with nulls last when ascending and first when descending. The sort is stable.

`portal-sql-order.util.ts` exports `isScalarKeyType(oid: number): boolean`, which reads `SCALAR_KEY_TYPES`.

### API — `PortalSqlService.runSqlQuery` (`apps/api/src/services/portal-sql.service.ts`)

The params gain:

```ts
/** #1305: wrap the query with a search and sort before staging. Implies
 *  stableOrder's describe; replaces its resolved order with the view's. */
view?: { view: HandleView; parentOrder: HandleOrder | null; parentContinuable: boolean };
```

- With `view` set, the describe (`SELECT * FROM (…) _d LIMIT 0`) always runs, whether or not `needsImplicitLimit` holds.
- `executedSql` becomes `buildViewSql(...).sql + " LIMIT " + (rowCap + 1)`, and `appliedOrder` is that call's `order`.
- `computeExactTotal` counts `SELECT count(*) FROM (<view sql>) _c`.
- The result also returns `viewSql`, the wrapped query. A derived handle stores it as its `sql`, so a page past its saved copy re-runs the search and sort, and its cursors fingerprint it.
- A wrapper error (the sort column check) throws before any statement runs.

### API — `PortalSqlHandleService` (`apps/api/src/services/portal-sql-handle.service.ts`)

`StoredHandleMeta` gains:

```ts
/** #1305: set on a derived handle: the parent it searches or sorts. */
_viewOf?: string;
/** #1305: "saved" when the view covered only the parent's saved copy. */
_viewScope?: "result" | "saved";
```

`ProduceOptions` gains `view?: RunSqlQueryParams["view"]`, passed through to `runSqlQuery`.

The new methods:

```ts
/** The handle that serves `view` over `parentId`: the parent itself when
 *  the view is null, else a derived handle, reused or built. `beforeBuild`
 *  runs once before a build (the route charges the bucket there). */
static async resolveView(
  parentId: string, parent: StoredHandleMeta, view: HandleView | null,
  hooks?: { beforeBuild?: () => Promise<void> },
): Promise<{ handleId: string; meta: StoredHandleMeta }>;

/** Stage the parent's saved copy filtered and sorted (no SQL to re-run). */
private static async produceViewFromSaved(
  parentId: string, parent: StoredHandleMeta, view: HandleView,
): Promise<{ handleId: string; meta: StoredHandleMeta }>;
```

**Mapping**
- `portal-sql:handle:<parentId>:views` is a Redis hash from `viewKey` to the derived handle id.
- `portal-sql:handle:<parentId>:views:order` is a list of view keys, newest first.
- Each write does `LPUSH`, `LTRIM 0 19`, and `HDEL` of evicted keys, then sets both keys' TTL to the parent meta's remaining TTL (`PTTL`).
- An evicted or missing derived handle is rebuilt on its next request. An evicted derived handle is left to expire on its own TTL.

**Building**
- **Reuse:** a mapping whose derived meta still exists is reused.
- **Single-flight:** in process, keyed `${parentId}:${viewKey}`, so concurrent requests for one pair on one instance share a build.
- **Parent with SQL and no transform:** `produce({ stationId, organizationId, userId: parent._userId, sql: parent.sql, portalResultId: parent._portalResultId, view: { view, parentOrder: parent._order ?? null, parentContinuable: isContinuable(parent) } })`, then stamp `_viewOf` and `_viewScope: "result"`.
- **No SQL or a transform:** `produceViewFromSaved`. It reads the saved copy (`getSnapshot` over `savedCount` in 5,000-row reads), applies `applyViewToRows`, and stages through `stage(…)`.
  - The envelope is `rowCount = matchedCount = filtered.length`, `matchedCountExact = true`, `truncated: false`, `sql: null`, `_order: null`.
  - The meta is stamped `_viewScope: "saved"` when the parent was truncated, else `"result"`.
- **No re-run user:** a SQL parent without `_userId` keeps `requireHandleUser`'s existing refusal.

**`getPage`** is unchanged. It's called with the derived id and meta. Its cursors fingerprint the derived SQL, which includes the search literal and order, so a cursor from another view or from the parent fails with `PORTAL_SQL_HANDLE_CURSOR_INVALID`. The response adds `scope: "saved"` when `meta._viewScope === "saved"`.

### API — route `GET /api/portal-sql/handle/:handleId` (`apps/api/src/routes/portal-sql-handle.router.ts`)

1. Parse and authorize **the parent**, exactly as today: org check, pin branch or `authorizeCallerRead`, 404s.
2. `view = viewFromQuery(query)`, then `{handleId, meta} = await resolveView(parentId, parentMeta, view, { beforeBuild: () => handlePageRateLimit(…) })`.
3. If `pageRerunsQuery(meta, page)` holds, apply the bucket as today, then call `getPage(handleId, meta, page)`.

`setDbCancelPolicy("always")` already covers the build. A refused bucket answers 429 `PORTAL_SQL_HANDLE_PAGE_RATE_LIMITED` with `Retry-After`, as today. The `@openapi` block documents `search`, `sortBy`, `sortDir` and `scope`, and `swagger.config.ts` re-registers the schemas. No new `ApiCode`.

### Core UI — `packages/core/src/ui/DataTableBlock.tsx`

`DataTableBlockPaging` gains:

```ts
/** #1305: server-side search over the whole result. Present ⇒ the toolbar
 *  shows the search box beside the pager; rows aren't filtered here. */
search?: { value: string; onChange: (value: string) => void };
/** #1305: server-side sort. Present ⇒ headers are TableSortLabels with
 *  aria-sort; a click cycles asc → desc → off (column null). */
sort?: {
  column: string | null;
  direction: "asc" | "desc";
  onChange: (column: string | null, direction: "asc" | "desc") => void;
};
```

- **Search box:** the same element as client mode (`aria-label="Search <label>"`, `data-testid="table-search"`).
- **No matches:** with a search showing and `total === 0`, the body shows one row, "No rows match your search.", and the pager is hidden.
- **Announcing:** once the first page of a new search or sort arrives, one polite status line says "N rows match" ("1 row matches", "At least N rows match") for a search, "Sorted by <column>, ascending|descending" for a sort alone, and "Showing all N rows" when both are cleared. Paging on doesn't repeat it (amended in slice 4: a sort alone changes no count).
- Styling stays in the theme. No `sx`.

### Core — `packages/core/src/utils/partial-data-note.util.ts`

- `PartialDataNoteInput` gains `scope?: "result" | "saved"`.
- With `scope: "saved"` (and only for `surface: "table" | "data"`), it returns "Search and sort cover the first {shown} rows {total-phrase}; the rest isn't included." The total phrase is the existing of / of at least / of more than wording.

### Web

- **SDK** (`apps/web/src/api/portal-sql.api.ts`): `HandleSnapshotParams` gains `search?`, `sortBy?` and `sortDir?`, and `handleSnapshotUrl` sets each when present. The query key already carries `params` (`keys.ts:253`).
- **Pager hook** (`modules/TableWidget/utils/use-handle-pages.util.ts`): `useHandlePages(handleId, opts?: { serverView?: boolean })`.
  - **State:** `searchInput` (immediate), `search` (debounced 300 ms) and `sort: { column, direction } | null`.
  - **Change:** a search or sort change runs `setCursors({})`, `setPage(0)` and `setShownPage(0)`.
  - **Returned:** `paging.search` and `paging.sort` when `serverView` is true.
  - **Notice:** `HandlePages` gains `scope` from the latest response.
  - **Retry:** a failed build follows the existing classification: a timeout or 5xx offers Retry, and a 400 on the sort column is `refused`.
- **Table widget** (`modules/TableWidget/TableWidget.component.tsx`): passes `serverView` when the table pages, which is the existing rule for using `paging` at all. Its `PartialDataNotice` passes `scope`.
- **Show data** (`components/VisualDataTable.component.tsx`): the container replaces its offset state with `useHandlePages(handleId, { serverView: true })`. `VisualDataTableUI`'s props are unchanged.

### Docs

- **Glossary** (`glossary.util.ts`): "Query Handle" says a table searches and sorts every row.
- **Troubleshooting** (`troubleshooting.util.ts`): "I only see some of my rows" adds that a custom tool's result searches only its saved rows, and says so.
- **ACR:** rows 1.3.1 (`aria-sort` on server-sorted headers) and 4.1.3 (the match count is announced).
- **Release note:** `release-notes/unreleased/1305-paged-table-search-sort.md`, `kind: update`.

## Migration

None. Nothing changes in Postgres; derived handles live in Redis with the existing TTL.

## Seed

None.

## TDD test plan

Run per package: `cd apps/api && npm run test:unit` / `npm run test:integration`; `cd packages/core && npm run test:unit`; `cd apps/web && npm run test:unit`.

### API unit — `apps/api/src/__tests__/services/portal-sql-view.util.test.ts` (new)
1. `viewFromQuery`: empty or whitespace search with no sort gives null; `sortDir` defaults to asc.
2. `viewKey`: stable across key order, and different for different terms or directions.
3. `searchPredicateSql`: one ILIKE per scalar column, skipping `_record_id` and json/geometry OIDs; `FALSE` with none.
4. `searchPredicateSql` escaping: `%`, `_` and `\` are escaped, and a quote is doubled (`O'Brien`, `100%`, `'); DROP TABLE x;--` all stay inside one literal).
5. `buildViewSql`: an unknown sort column throws 400 `PORTAL_SQL_INVALID_QUERY`.
6. `buildViewSql` with a continuable parent and a scalar sort: the order is that key plus `_record_id`, with NULLS per direction.
7. `buildViewSql` with a non-continuable parent: a sorted ORDER BY, but `order` is null.
8. `buildViewSql` with a json-typed sort column: `order` is null.
9. `buildViewSql` with a search and no sort: keeps `orderBySql(parentOrder)`, or has no ORDER BY without one.
10. `applyViewToRows`: matches the client rules (case, numbers as text, nulls placement, stability).

### API unit — `portal-sql-order.util.test.ts`, `portal-sql-handle.service.test.ts`, `routes/portal-sql-handle.router.test.ts`
11. `isScalarKeyType` agrees with `SCALAR_KEY_TYPES`.
12. `resolveView(null)` returns the parent untouched, with no Redis write.
13. `resolveView` builds once and reuses on the second call; `beforeBuild` runs once.
14. Two concurrent `resolveView` calls for one pair build once (single-flight).
15. The mapping keeps 20 entries, evicts the oldest, and a missing derived meta rebuilds.
16. A SQL parent calls `produce` with `userId` = the parent's `_userId` and the parent's `portalResultId`.
17. A no-SQL parent goes through `produceViewFromSaved`, giving `scope: "saved"` when the parent was truncated.
18. Route: authorization runs on the parent; a pin's view reads as its definer; another user's handle is still 404 with a search.
19. Route: an unknown `sortBy` is 400 with no build; `sortDir` without `sortBy` is 400; a 201-character search is 400.
20. Route: a build charges the bucket once; a refused bucket is 429 with no build.
21. Route: a parent cursor sent with a search is `PORTAL_SQL_HANDLE_CURSOR_INVALID`.
22. Route: the response never contains the derived handle id.

### API integration — `apps/api/src/__tests__/__integration__/services/portal-sql-handle.integration.test.ts`
23. A search over a result larger than the cap (cap lowered in test) returns every matching row once, paging across the derived saved copy and cursor pages, with an exact `matchedCount`.
24. A sort by a text column with ties and nulls pages every row once, in order, across the cap boundary.
25. A search term holding `%`, `_` and a quote matches literally and runs no SQL of its own.
26. A reader whose view is detached between the build and the next page gets 404 `READ_HANDLE_EXPIRED` (the access re-check), and the derived rows aren't served.
27. A join result with a search is staged sorted, `continuable: false`, with an exact count over the whole result.

### Core — `packages/core/src/__tests__/…`
28. `contracts/portal-sql.contract.test.ts`: the new params' trim, max and refinement, and the response's `scope`.
29. `ui/DataTableBlock.test.tsx`, paging with `search`: typing calls `onChange` and doesn't filter rows; the search box keeps its name. Axe.
30. `ui/DataTableBlock.test.tsx`, paging with `sort`: header clicks cycle asc → desc → off through `onChange`, and `aria-sort` follows. Axe.
31. `ui/DataTableBlock.test.tsx`: no matches shows "No rows match your search." and hides the pager. Axe.
32. `ui/DataTableBlock.test.tsx`: the match count is announced after a change, once.
33. `utils/partial-data-note.util.test.ts`: `scope: "saved"` wording with of / at least / more than.

### Web — `apps/web/src/modules/TableWidget/__tests__/TableWidget.test.tsx`, `apps/web/src/__tests__/VisualDataTable.test.tsx`
34. Typing debounces into one request with `search`, starting at page one.
35. A sort click asks for `sortBy`/`sortDir`; clearing it returns to the unsorted params.
36. A search clears the kept cursors; Next past the saved rows then uses the new view's cursor.
37. A 400 on the sort column shows the reason without Retry; a 500 during a build offers Retry.
38. `scope: "saved"` shows the saved-copy notice.
39. Show data searches and sorts through the same hook (with cursors past the saved rows), with axe.
40. A table whose rows fit one page keeps in-browser search and sort, with no request.

**Totals ≈ 40 cases** (10 + 12 + 5 + 6 + 7).

## Acceptance criteria

- [ ] On a table with more rows than one page, a search shows every matching row of the whole result, paged, with the true matching total ("at least N" if the count timed out).
- [ ] Clicking a column header sorts the whole result; paging to the last row repeats or skips nothing, including past 100,000 rows when the result could page that far.
- [ ] Clicking it again sorts descending; a third click returns to the query's own order.
- [ ] A search with no matches says "No rows match your search."; clearing it returns to the full result at page one.
- [ ] A result with no query to re-run (a custom tool's rows) is searched and sorted over its saved rows, and says the rest isn't included.
- [ ] Show data, the chat table and the pin page all search and sort the same way; a pin reads as its definer.
- [ ] Lost access drops the rows and gives the server's reason; an expired table runs again and keeps the search and sort.
- [ ] Search text is only ever data: a term with quotes or `%` matches literally.
- [ ] A small table (one page) still searches and sorts in the browser.

## Risks & rollback

- **Scan cost.** Every new search or sort is one full scan and sort of the result, bounded by the statement timeout and the 120-a-minute bucket, and cancelled when the request closes. A timeout shows Retry. Watch `PORTAL_SQL_TIMEOUT` and 429 rates after deploy.
- **Redis growth.** At most 20 derived copies per parent, each capped at 100,000 rows, with the 24-hour TTL. The worst case is bounded by the bucket × the cap per user.
- **Fail-closed access.** Authorization runs on the parent for every request, so a derived handle never outlives the parent's access check (#1038).
- **Rollback.** The parameters are optional. Reverting the web hides the controls, and older clients never send them. No data migration.

## Files touched

- Edit: `packages/core/src/contracts/portal-sql.contract.ts`, `packages/core/src/ui/DataTableBlock.tsx`, `packages/core/src/utils/partial-data-note.util.ts`, `packages/core/src/content/glossary.util.ts`, `packages/core/src/content/troubleshooting.util.ts`.
- New: `apps/api/src/services/portal-sql-view.util.ts`, `apps/api/src/__tests__/services/portal-sql-view.util.test.ts`.
- Edit: `apps/api/src/services/portal-sql-order.util.ts`, `apps/api/src/services/portal-sql.service.ts`, `apps/api/src/services/portal-sql-handle.service.ts`, `apps/api/src/routes/portal-sql-handle.router.ts`, `apps/api/src/config/swagger.config.ts`, and their tests.
- Edit: `apps/web/src/api/portal-sql.api.ts`, `apps/web/src/modules/TableWidget/utils/use-handle-pages.util.ts`, `apps/web/src/modules/TableWidget/TableWidget.component.tsx`, `apps/web/src/components/VisualDataTable.component.tsx`, and their tests.
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`.
- New: `release-notes/unreleased/1305-paged-table-search-sort.md`.

## Next step

`docs/PAGED_TABLE_SEARCH_SORT.plan.md` sequences this in about six TDD slices, each one commit on `feat/1305-paged-table-search-sort`:
1. The view util and the contract (cases 1–11, 28).
2. `runSqlQuery`'s `view` and derived production (16, 17, integration 23–25, 27).
3. `resolveView` and the route (12–15, 18–22, 26).
4. `DataTableBlock` and the notice (29–33).
5. The web hook, the table widget and Show data (34–40).
6. Docs and the release note.
