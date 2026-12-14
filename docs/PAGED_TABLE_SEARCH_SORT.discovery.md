# Search and sort every row of a paged table — Discovery

**Issue:** [EnterpriseBT/portal-ai#1305](https://github.com/EnterpriseBT/portal-ai/issues/1305)

**Why this exists.** #1267 made a large table page through every row of its result: the first 100,000 rows come from the saved copy, and pages past it re-run the query by cursor. That pager needs `DataTableBlock`'s `paging` mode, which turns the in-browser search box and the column sort off, because the browser holds one page. So every table with more rows than one page lost search and sort, which readers had on smaller results. #1267 accepted that, with this ticket as the follow-up (its discovery's open question 1, confirmed 2026-12-14).

This is the server-side search and sort that gives a paged table both back: it searches and sorts the whole result, not just the page on screen, and the pager, the total and the partial-data notice follow the searched and sorted result.

## The current shape

### The handle read path (API)

| Piece | Location | What it does today |
|---|---|---|
| Route | `apps/api/src/routes/portal-sql-handle.router.ts:125-194` | `GET /api/portal-sql/handle/:handleId`. Parses `QueryHandleSnapshotQuerySchema` (400 `PORTAL_SQL_INVALID_QUERY`), sets `setDbCancelPolicy("always")`, refuses another org's handle (404 `READ_HANDLE_EXPIRED`), then authorizes through one of three branches: a pin (`PinDefinerService.authorizeHandleRead`), another user's handle (404), or the caller (`authorizeCallerRead`). The `handle-pages` bucket (120 a minute, `:43-46`) counts only pages that re-run the query (`pageRerunsQuery`, `:179`). |
| Saved copy | `apps/api/src/services/portal-sql-handle.service.ts:58-59,447-501` | One meta JSON at `portal-sql:handle:<id>:meta`, with rows in 1,000-row JSON batches at `…:batches:<n>`, all with a 24-hour TTL. `getSnapshot` (`:508-543`) reads batches by offset. |
| Meta | `portal-sql-handle.service.ts:88-109` | `_stationId`, `_organizationId`, `_userId` (whose access the query re-runs with: the reader, or a pin's definer), `_portalResultId`, `_transform`, `_order`, `_savedCount`. `isContinuable` (`:556-563`) requires `truncated`, `sql`, no `_transform` and an `_order`. |
| Pages | `getPage` `:586-697`, `continueAfter` `:701-729` | Within the saved rows: read by offset. Past them: `SELECT * FROM (<sql>) "_cur" WHERE <keyset> ORDER BY … LIMIT n+1`, run through `runSqlQuery` as `_userId`. `matchedCount` comes from the meta and is never recounted. |
| Existing wrappers | `aggregateOverHandle` `:745-766`, `streamHandle` `:899-981` | `aggregateOverHandle` already re-runs `SELECT … FROM (<sql>) "_src" WHERE …`, a server-side filter over a re-run. `streamHandle` sorts a result of 100,000 rows or fewer in memory with `compareByKey` (`:915-931`), the only sort over saved rows today. |
| Access re-check | `authorizeCallerRead` `:795-842` | Runs `EXPLAIN` on `rootSql(meta)` as the caller, caching a pass for 30 s (`HANDLE_READ_DECISION_TTL_MS`, `:139`). |

### Order, cursors and running SQL

| Piece | Location | Note |
|---|---|---|
| Order resolution | `apps/api/src/services/portal-sql-order.util.ts:94-135, 214-232` | `resolveOrderKeys` reads the top-level ORDER BY from the parse tree. `resolveHandleOrder` also requires one plain relation (`readsOneRelation`, `:184`), `_record_id` exactly once and not renamed, and scalar key types (`SCALAR_KEY_TYPES`, `:160`). The tiebreaker is always `_record_id`. |
| Keyset + cursor | same file, `:237`, `:265-297`, `:302`, `:327-382` | `orderBySql` and `keysetAfterSql` handle NULLS. A cursor is `{v,f,p,after}` in base64url. The fingerprint `f` is sha256 over the SQL and the order. |
| Quoting | same file, `sqlLiteral` `:57`, `quoteIdent` `:69` | Values enter SQL only as quoted literals. |
| Running a query | `apps/api/src/services/portal-sql.service.ts:1805-1960` | `runSqlQuery` validates the SQL, builds the reader's per-user views, and runs read-only under the statement timeout in a transaction that always rolls back. With `stableOrder` it reads column names and type OIDs from a zero-row probe, then stages `ORDER BY … LIMIT cap+1`. `computeExactTotal` (`:1906-1918`) counts the whole result, and a timeout falls back to a lower bound (`matchedCountExact: false`). |
| Wrapper validation | `apps/api/src/services/portal-sql-validation.util.ts:405-417`, `portal-sql-parse.util.ts:355-423, 643` | Server-built wrappers pass through `runSqlQuery` and are validated again. Subqueries are allowed. Functions must be on `PORTAL_SQL_ALLOWED_FUNCTIONS`; `ILIKE` and `::text` aren't function calls. `fenceSql` puts the inner query on its own lines. |
| Search precedent | `apps/api/src/utils/filter-sql.util.ts:392-412`; `portal-sql.service.ts:985-1005` | `escapeLike` and `ilikeContains` (`ILIKE '%…%' ESCAPE '\'`), required for list search by `like-search.guard.test.ts`. `queryCuratedViewRecords` searches by an OR of `ILIKE` over text columns, sorting by a validated column plus a unique tiebreaker. |

### Contract and UI

| Piece | Location | Note |
|---|---|---|
| Read query | `packages/core/src/contracts/portal-sql.contract.ts:78-92` | `offset`, `limit` (1–5,000) and `cursor` (at most 4,096 characters), with a refinement against sending both. Not `.strict()`, so unknown keys are dropped silently today. |
| Read response | same file, `:98-121` | `rows`, `total` (saved count), `range`, `truncated`, `matchedCount`, `matchedCountExact`, `continuable`, `nextCursor`. |
| Table | `packages/core/src/ui/DataTableBlock.tsx:38-57, 81-106, 202-262` | Without `paging`: a search box (`String(v).includes`, lower-cased) and column sort (`localeCompare`, numeric) with `aria-sort`. With `paging`: both are off, the toolbar shows only the pager, and the headers are plain. |
| Pager hook | `apps/web/src/modules/TableWidget/utils/use-handle-pages.util.ts` | Tracks the page, the cursors map, the rows on screen and their page, and how a failure is classified. Clears the cursors and returns to page one on a cursor-invalid error and on a page-size change. |
| Table widget | `apps/web/src/modules/TableWidget/TableWidget.component.tsx` (~`:264-322`) | `useHandlePages`, renew-on-expiry (`renewedFor`), and `PartialDataNotice` from `partialDataNote`. |
| Show data | `apps/web/src/components/VisualDataTable.component.tsx:120-183` | Pages by offset with its own state: no cursors, no `useHandlePages`. |
| SDK and query key | `apps/web/src/api/portal-sql.api.ts:27-66`, `apps/web/src/api/keys.ts:253-264` | `handleSnapshotUrl` builds the request, and the query key holds the whole params object, so new params join the key for free. |
| Notice copy | `packages/core/src/utils/partial-data-note.util.ts:25-49` | "of N", "of at least N" or "of more than N". There is no "about" wording. |

## The design space

### Decision 1 — Where a search or sort runs for a re-runnable result

**A. A derived handle per search and sort.** The first page of a new (search, sort) pair produces a new query handle by running `SELECT * FROM (<sql>) "_q" WHERE <search> ORDER BY <sort>, "_record_id"` through the normal produce path, as the parent handle's `_userId`. Everything #1267 built then applies unchanged to the searched result: a saved copy of up to 100,000 rows read by offset (so any page can be jumped to, including Go to last saved page), cursor pages past it, an exact count with a lower-bound fallback, the 24-hour TTL and renewal.

**B. Re-run on every page.** Each page request carries the search and sort, and the server runs the wrapped query with `OFFSET`/keyset `LIMIT n+1` directly, with nothing staged. A separate `count(*)` per search term would be cached.

**C. Filter and sort the saved copy only.** Load the parent's saved rows from Redis and filter and sort them in the API process.

| | A. Derived handle | B. Re-run every page | C. Saved copy only |
|---|---|---|---|
| Covers the whole result | Yes | Yes | No: at most 100,000 rows |
| Cost per search or sort change | One full sort, a stage of up to 100,000 rows, one count | A full scan and top-N sort **per page** | Load up to 100,000 rows into API memory |
| Cost per later page | A Redis read; a keyset re-run past 100,000 (as in #1267) | A full scan and sort again | In memory again, or cached |
| Jumping to any page | Yes, within the saved rows | `OFFSET` makes it a full scan each time | Yes |
| New machinery | Building the wrapper, the derived handle's order, and caching the derived id | A new pager path beside #1267's | In-process filter and sort |
| Count consistency | Counted once with the staged copy | A separate count can disagree with the pages | Exact over the copy only |

**Lean: A.** A search or sort costs one expensive query, and every page after it is #1267's cheap path. B pays for a full sort on every Next, and C answers the wrong question (the first 100,000 rows of the unsorted result, not the whole result).

### Decision 2 — The derived handle's order and continuation

`resolveHandleOrder` refuses a wrapped query (`readsOneRelation`), so the derived handle can't be given its order by re-reading its own SQL.

**A. Build the order directly.** The sort key is a column the server has already checked against the parent's schema, and the tiebreaker is `_record_id`. The derived handle can continue past 100,000 rows **when its parent could**: a WHERE over a result whose `_record_id` is unique keeps it unique. The sort column must also be a `SCALAR_KEY_TYPES` type (from the zero-row probe's OIDs). Otherwise the derived result is staged without continuation, and the notice says the rest can't be paged.

**B. Teach `resolveHandleOrder` to see through one server-made wrapper.** This is more general, but it widens a parse-tree rule the code review on #1267 tightened on purpose.

**Lean: A.** The server knows the order it built, so recording it as `_order` is exact. Re-deriving it from text the server just wrote adds risk and no information.

### Decision 3 — The search predicate

**A. Per-column `ILIKE`.** `"c"::text ILIKE '%term%' ESCAPE '\'`, OR'd across the searchable columns, with the term passed through `sqlLiteral(escapeLike(term))`.

**B. One `ILIKE` over `concat_ws(' ', …)`.** It also matches text that spans a column boundary ("Smith 42").

**C. `to_jsonb(row)::text ILIKE`.** It matches key names and JSON punctuation.

| | A | B | C |
|---|---|---|---|
| Matches what the client search did | Yes (each cell's text) | Close, but also matches across columns | No |
| Precedent | `queryCuratedViewRecords`, `escapeLike` | None | None |
| Allowlist | No function calls | `concat_ws` is allowed | Allowed, but noisy |

**Lean: A.** It matches the in-browser search a reader already knows, cell by cell and case-insensitive, and reuses the escaping the lint guard requires. Columns whose text would be noise (geometry, bytea, json and arrays, read from the probe's OIDs) aren't searched. The pg_trgm indexes on the wide tables don't reach through a wrapped query, so this is a scan, bounded by the statement timeout.

### Decision 4 — How the read contract carries search and sort

**A. New parameters on the existing GET.** Add `search`, `sortBy` and `sortDir` to `QueryHandleSnapshotQuerySchema`. On a new (search, sort) pair, the server builds or reuses the derived handle and serves its page. The parent's meta maps a hash of the pair to the derived handle's id, with the parent's TTL. Cursors are fingerprinted over the derived SQL, so a cursor from one search can't be replayed under another.

**B. A separate POST that returns a derived handle.** For example, `POST /api/portal-sql/handle/:id/view {search, sort}` returns an envelope, and the web then pages it like any handle.

| | A | B |
|---|---|---|
| Web change | New params join the query key (`keys.ts:253`) | A mutation, then a second query for the new handle |
| Authorization | The parent's branch (pin, caller), as today | Must be repeated for the derived handle id the client now holds |
| Expiry | The server rebuilds the derived handle when its mapping is gone | The client must know to re-POST |
| Heavy work hidden in a GET | Yes, the first page of a new pair | No |

**Lean: A.** Readers authorize against the parent handle exactly as today (the pin branch included), and the client never holds a derived id it could replay elsewhere. The first page of a new pair is expensive, so it counts in the `handle-pages` bucket and is cancelled when the request closes (`setDbCancelPolicy("always")`).

### Decision 5 — A result that can't be re-run

Staged-rows handles (`sql === null`, such as webhook rows) and transform handles have no query to wrap.

**A. Filter and sort the saved copy in process, then stage the result as a derived handle.** At most 100,000 rows, using `streamHandle`'s existing in-memory sort (`compareByKey`). Later pages are Redis reads.

**B. Refuse search and sort there.** The table would keep the controls off.

**Lean: A**, as the issue requires. The notice says the search covers the first 100,000 rows only. Holding up to 100,000 rows in memory for one request is the size `streamHandle` already accepts. It's bounded by `HANDLE_ROW_CAP`, and the bucket limits how often it happens. That's a conscious ceiling, not an unbounded load.

## Tradeoff comparison

|  | D1: derived handle | D2: order built directly | D3: per-column ILIKE | D4: GET params | D5: saved-copy derive |
|---|---|---|---|---|---|
| Reuses #1267's pager unchanged | Yes | Yes | n/a | Yes | Yes |
| New SQL surface | One wrapper | None | One predicate | None | None |
| Spread to spec | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. A search or sort on a handle table runs on the server over the whole result, by producing a **derived handle**: the parent's SQL wrapped as `SELECT * FROM (<sql>) "_q" WHERE <search> ORDER BY <sort> NULLS …, "_record_id"`, run as the parent's `_userId` through `runSqlQuery`, with the cap, the exact count and its lower-bound fallback.
2. The derived handle records its order directly: the sort column, its direction with explicit NULLS, and the `_record_id` tiebreaker. It's continuable only when the parent was and the sort column's type is in `SCALAR_KEY_TYPES`.
3. Search is case-insensitive, per column: `"c"::text ILIKE <sqlLiteral('%' + escapeLike(term) + '%')> ESCAPE '\'`, OR'd over the columns whose probe types are text-castable scalars. The term is trimmed and capped at 200 characters; an empty term means no search.
4. `QueryHandleSnapshotQuerySchema` gains `search`, `sortBy` and `sortDir`. `sortBy` must name a column in the parent's schema (400 `PORTAL_SQL_INVALID_QUERY` otherwise). The parent's meta maps the pair's hash to the derived handle's id, and a missing mapping rebuilds it.
5. Authorization stays on the parent handle's branch (pin definer, or the caller's `authorizeCallerRead`). The derived handle inherits `_userId`, `_stationId` and `_portalResultId`.
6. Building a derived handle counts in the `handle-pages` bucket and is cancelled when the request closes. The web waits about 300 ms after typing stops before searching, and a newer search supersedes an older one (React Query's key change).
7. A handle with no SQL, or a transform, is searched and sorted in process over its saved copy (at most 100,000 rows) and staged as a derived handle, and the notice says the rest isn't included.
8. `DataTableBlock`'s `paging` gains server-side search and sort: a controlled search value and sort, with the same search box, `TableSortLabel` headers and `aria-sort` as client mode. A result whose rows all fit one page keeps in-browser search and sort.
9. `VisualDataTable` (Show data) moves onto `useHandlePages`, so all three surfaces share one pager with cursors, search and sort. A search or sort change clears the cursors and returns to page one.
10. The pager and the notice read the derived handle's `matchedCount`: an exact count, or "at least N" when the count timed out. There's no "about N" (see Open question 1). A search with no matches says "No rows match" with the search still shown, and clearing it returns to the full result.

## Open questions

1. **"About N" for an estimated count.** The issue says the pager says "about" when the count is estimated. Today a count that times out becomes a lower bound ("at least N"), and there's no estimate. `explainSqlQuery`'s `Plan Rows` could provide one, but planner estimates for an `ILIKE '%…%'` filter are often off by orders of magnitude. Lean: keep #1267's exact-or-"at least" and amend the issue; a wrong "about" is worse than an honest lower bound.
2. **Sorting by a column the parent query orders on, or sorting twice.** Should the sort replace the query's own ORDER BY, or add to it (the query's order as a secondary key)? Lean: replace it, with `_record_id` as the only tiebreaker, so a column click means what it means in the browser. Clearing the sort returns to the query's own order (the parent handle).
3. **How searching interacts with a pin's saved state.** Should a reader's search on a pin page be remembered? Lean: no. Search and sort are the reader's view state, kept only in the page, like the page number, and never written to the pin.
4. **Derived handles per parent.** A reader typing letter by letter could build many derived handles. Lean: the debounce plus the bucket bound it. Each derived handle carries the 24-hour TTL, and the mapping keeps only the most recent 20 pairs per parent; older ones are left to expire.

## Enterprise-scale considerations

- **Concurrency & correctness.** Two tabs searching the same term on the same parent may each build a derived handle. Both are correct and the mapping keeps the last; this duplicate work is bounded by the bucket, and an in-process single-flight per pair covers the common case. Keyset over (sort column, `_record_id`) gives no repeat or skip past 100,000 rows, as in #1267. Test it at the cap boundary with a search active. Lean: no cross-instance lock; duplicate builds are idempotent.
- **Accuracy & auditability.** The count and the staged rows come from one transaction, so the matching total can't disagree with the pages. Nothing here is billed or audited. N/A because search and sort are unmetered reads.
- **Failure modes.** Fail closed on access: every request re-checks the parent (30 s cache, as today), and a refusal drops the rows (#1038). A build that times out is a retryable failure (Retry shown). An unknown `sortBy` is a refusal without Retry. A bad cursor or a mapping gone stale starts again at page one. Redis being down fails the read, as it does today.
- **Scale & unbounded growth.** Each search or sort change costs one full scan and sort, capped by the statement timeout. The stage is capped at 100,000 rows, and the in-process path at `HANDLE_ROW_CAP`. Redis use grows with derived handles; Open question 4 bounds it at 20 per parent with the TTL.
- **Multi-tenancy.** Every derived handle runs as the parent's `_userId` under that user's per-session views and the org check, so a search can't reach another tenant's rows. The bucket is per user, so one reader can't take the database from others. Search text enters SQL only through `sqlLiteral(escapeLike(…))`, and `sortBy` only through `quoteIdent` after being checked against the schema.
- **Contract stability.** Optional parameters on an existing route, so old clients are unaffected. Per-column filters (out of scope) can later join the same derived-handle key without re-plumbing.
- **Data lifecycle.** Derived handles inherit the 24-hour TTL of saved copies. Nothing is persisted to Postgres. N/A for billing periods.

## What this doesn't decide

- **Per-column filters** (equals, range, contains): the issue excludes them; they fit the same derived-handle key later.
- **Search and sort on charts and maps themselves:** only their Show data table gets them. Reducing a chart's data is #1264's job.
- **Using pg_trgm through a wrapped query:** it doesn't apply; a faster search over one curated view is a later optimisation if scans prove slow.
- **Export (#912).**

## Next step

`docs/PAGED_TABLE_SEARCH_SORT.spec.md` pins the contract: the three query parameters and their validation, the derived-handle mapping key and meta, the wrapper SQL and the searchable-type list, the `DataTableBlockPaging` additions, and the notice copy. `docs/PAGED_TABLE_SEARCH_SORT.plan.md` then slices it in roughly six steps:
1. The wrapper and predicate builder (pure, in `portal-sql-order.util.ts`).
2. Derived-handle production and the mapping.
3. The route parameters and the contract.
4. The saved-copy path.
5. `DataTableBlock`'s server search and sort.
6. The web hook, wired into the table widget and Show data, with the docs and release note.
