# Capped results: say so, and page every row — Discovery

**Issue:** [EnterpriseBT/portal-ai#1267](https://github.com/EnterpriseBT/portal-ai/issues/1267)

**Why this exists.** A large result becomes a query handle: the first 100,000 rows (`HANDLE_ROW_CAP`) are saved to Redis, and the true total is counted (`matchedCount`, #340). The widgets mostly don't say when a result was cut:
- The table reads the first 5,000 rows and stops. Its one cap notice is an MUI `Alert`, not announced.
- A chart pages every saved row and stops at the cap. Its only cue, "Rendering X of Y rows…", disappears when the render finishes.
- The map's cap caption isn't announced either.
- On a later turn, the agent sees "N rows", where N is the saved count, not the total.
- Two help entries (FAQ, glossary) tell users "you see every row", which isn't true past the cap.

Analysts need to trust that what they see is the whole answer, or be told plainly that it isn't. This is the change that makes every handle-backed view state when it's partial, lets a table page to the true last row, and makes the agent compute its numbers over the whole result rather than a capped copy.

## The current shape

### Handles (`apps/api/src/services/portal-sql-handle.service.ts`)

| Piece | Location | Note |
|---|---|---|
| Envelope contract | `packages/core/src/contracts/portal-sql.contract.ts:23-64` | `rowCount` (a lower bound when truncated), `matchedCount` / `matchedCountExact`, `sampled` / `sampleSize`, `truncated`, `samplePeek`, `sql` (null when nothing can re-run it) |
| Redis meta | `:79-93`, keys `:49-50` | the envelope plus `_userId` (who the SQL re-runs as: the definer for a pin), `_portalResultId`, `_transform`; 1,000-row batches; 24h TTL (`READ_HANDLE_TTL_MS`, `stage` `:448-499`) |
| `produce` | `:138-243` | runs SQL with `rowCap: HANDLE_ROW_CAP`, `computeExactTotal`. `sampled = total > SAMPLING_THRESHOLD` (`:197`) is **only a flag**: the saved rows are the first ≤100k in the query's own order either way |
| `produceFromRows` / `produceFromStream` | `:253-311`, `:357-438` | webhook-staged and one-shot streams: `sql: null`; the stream path sets no `matchedCount` |
| `getSnapshot` | `:506-541` | offset/limit over batches, limit clamped to 5,000; `total` is the **saved** count |
| `streamHandle` (#129) | `:711-793` | keyset, not a server cursor. It needs a caller `orderBy` plus a unique tiebreaker (`resolveTiebreaker` `:821`: `_record_id`, else `id`, else refused). Past the cap it re-runs `SELECT * FROM (<sql>) WHERE (o,id) > (…) ORDER BY o,id LIMIT 1000`, as `_userId` |
| `aggregateOverHandle` | `:557-578` | `SELECT <projection> FROM (<sql>)`, used throughout `analytics.service.ts` |

So a caller can tell a handle's kind apart: `sql !== null` means it can re-run, `_transform` means it can re-fold, and with neither the saved copy is all there is.

### Reads and access

- **`GET /api/portal-sql/handle/:handleId?offset&limit`** (`portal-sql-handle.router.ts:90-151`) returns `{rows, total, offset, limit}`, **without the envelope flags**.
  - A pin handle is checked on every read by `PinDefinerService.authorizeHandleRead` (`pin-definer.service.ts:119-176`): pin read, the definer still active, an EXPLAIN as the definer.
  - Otherwise the handle's `_userId` must be the caller, plus an EXPLAIN as the caller, cached 30s (`HANDLE_READ_DECISION_TTL_MS`).
  - The route has no rate limit of its own.
- **Where widgets get a handle.** A chat widget gets a fresh one from `POST /api/portal-sql/widget-refresh` (`:214-282`, per-org `viz-refresh` window). A pin page gets one from `GET /api/portal-results/:id/data` → `executePin` (`portal-viz-refresh.service.ts:179-252`). Both go through `use-widget-refresh.util.ts:66-156`.
- **SQL execution.** `PortalSqlService.runSqlQuery` (`portal-sql.service.ts:~1800-1917`) wraps the SQL as a subquery (`fenceSql`), adds `LIMIT rowCap+1`, and runs in a read-only transaction under the reader role with a statement timeout. Entity views expose `_record_id` (`:206`); a column list or an aggregate drops it.
- **Existing keyset helpers.** `buildKeysetPredicate` / `keysetOrdering` (`entity-records.repository.ts:1008,1107`) handle mixed-direction keysets; `encodeCursor` / `decodeCursor` are in `pagination.contract.ts:117`. They're proven by `keyset-cursor-stability.integration.test.ts`.
- **Rate limiting.** There's a per-user bucket middleware (`authenticated-rate-limit.middleware.ts`, tile bucket at `protected.router.ts:52-61`) and the in-route `incrementRateWindow` (`rate-limit.util.ts:48`).

### Web

| Widget | Location | Today |
|---|---|---|
| TableWidget | `modules/TableWidget/TableWidget.component.tsx:22,248-252` | One fetch `{offset 0, limit 5000}`; `Alert` cap notice `:147-170` when `rows < matchedCount`; client search/sort, no pager |
| DataTableBlock `paging` | `packages/core/src/ui/DataTableBlock.tsx:38-56,74-135` | Offset pager (first/last, `total`); search and sort off in this mode |
| VisualDataTable (Show data) | `components/VisualDataTable.component.tsx:117-170` | Pages by offset over the saved `total`; caption from `utils/data-cap-note.util.ts`, plain `Typography` |
| D3Widget | `modules/D3Widget/utils/progressive-rows.util.ts:42-103`, `D3Widget.component.tsx:203-207,351-370` | Pages saved rows until the saved `total`; transient "Rendering X of Y" |
| MapWidget | `MapWidget.component.tsx:265-271,819-826`, `map-config.util.ts:94,129,158` | Caption "Showing the first N of M features.", not announced; the only live region is `:927` |
| StatusMessage | `packages/core/src/ui/StatusMessage.tsx` | `role="status"` (or `alert`), a `visuallyHidden` mode |

There's no `sampled` UI anywhere.

### Agent

- **On the turn it's produced**, a handle envelope reaches the model whole: `toModelView` (`model-output.util.ts:64`) passes anything under 100 KB through. That covers `sql_query`, `display_entity_records`, `visualize_d3` and `visualize_map`.
- **On replay** the flags are lost: `stored-result.util.ts:115-140` keeps `rowCount`, `columns`, `sql` and `queryHandle`, and `describeStoredResult` prints "N rows", the lower bound.
- **Descriptions** cover the 5,000 listing cap only (`sql-query.tool.ts:42-44`, `display-entity-records.tool.ts:33-37`). The visualize tools say "result size is handled automatically", mirrored in `builtin-toolpacks.ts:180,208`. `system.prompt.ts:1035-1045` already says never to compute from your own arithmetic.

### Docs that are now wrong

- `faq.util.ts:439` and `glossary.util.ts:428` say "you see every row".
- `troubleshooting.util.ts` has no entry about missing rows.
- The ACR rows to touch: 1.1.1 (`:49`), 1.3.1 (`:53`) and 4.1.3 (`:109`). `A11Y_AUDIT.md:64` (KB-09) also needs a look.

## The design space

### Decision 1 — What the notice says about `sampled`

The issue asks for sampled and truncated worded differently, but sampling doesn't exist. A result over 50,000 rows is flagged `sampled` and still saved whole up to 100,000.

- **A. Word it as sampled anyway.** This would tell users their data was sampled when it wasn't.
- **B. Drive the notice from `truncated` and `matchedCount` only, and remove `sampled`/`sampleSize` from the envelope** (a clean cut). The agent stops reading a flag that implies sampling.
- **C. Keep the flags, but have the UI ignore them.** That leaves the agent reading a misleading flag.

| | A | B | C |
|---|---|---|---|
| Truthful to users | No | Yes | Yes |
| Truthful to the agent | No | Yes | No |
| Contract change | None | Envelope fields removed (core + API + tests) | None |

**Lean: B.** The notice states only what is true: the rows shown, the true total, and "about" when `matchedCountExact` is false. The flag is removed rather than kept as an alias (no production consumer depends on it).

### Decision 2 — Paging past the cap: the order and the seam

For nothing to repeat or be skipped across the 100,000-row boundary, the saved copy and the continuation must be one total order.

- **A. Offset re-run** (`OFFSET 100000 LIMIT 100`). Every page re-sorts the whole result, and rows shift under concurrent inserts.
- **B. Keyset by tiebreaker only** (`ORDER BY _record_id`) for every page of a truncated result. It's simple and exact, but it discards the order the analyst asked for, and every page, even page 1, is a re-run.
- **C. Make the saved copy a total order, then keyset past it.** When the projection has a tiebreaker, `produce` appends it to the query's own ORDER BY. The pager reads the saved copy by offset (cheap), then continues past the cap by keyset from the last saved row, on (the query's order columns…, tiebreaker), through `streamHandle` / `buildKeysetPredicate`. This needs the top-level ORDER BY items to be output columns. Where they aren't, it falls back to B's order for both the saved copy and the continuation.
- **D. Materialize the full result once** (stream it to object storage, then page by offset). This gives a frozen snapshot for any SQL, key or not, but writes millions of rows per request. It's #912's export file under another name.

| | A | B | C | D |
|---|---|---|---|---|
| No repeat or skip (concurrent inserts) | No | Yes | Yes | Yes |
| Keeps the analyst's order | Yes | No | Yes (when ORDER BY is on output columns) | Yes |
| Cost per page past the cap | Full sort | Full sort | Full sort | Cheap, after one big write |
| Works without a unique key | Unstable | No | No | Yes |
| New infrastructure | None | None | None | Object store + job |

**Lean: C.** It reuses #129's keyset machinery, keeps the analyst's order, and pays a re-run only past row 100,000. A handle with no tiebreaker, no SQL or a stream pages its saved copy and ends with the notice (the issue's stated fallback; export is #912).

### Decision 3 — Where the page route lives and what it returns

- **A. Extend `GET /api/portal-sql/handle/:id`** with `cursor` (past the cap) beside `offset`. The response gains the envelope's `truncated` / `matchedCount` / `matchedCountExact`, the row range and a `nextCursor`.
- **B. Add a new route** `GET …/handle/:id/page`.

**Lean: A.** One read path keeps one access check (the pin definer check on every read; the caller check otherwise), and the notice is fed by the very response that carries the rows, so the two can't disagree.

Pages past the cap get a per-user bucket through `authenticated-rate-limit.middleware.ts`. The re-run executes under the reader's role (or the definer's for a pin), so revoked access fails on the next page even inside the 30s decision cache, as the PRD requires.

### Decision 4 — The shared notice

- **A. A core pure-UI `PartialDataNotice`** fed `{shown: {from, to} | count, matchedCount, matchedCountExact, truncated}`. Its text comes from a core util, which absorbs `data-cap-note.util.ts`. It renders a reserved-height line and announces through `StatusMessage`.
- **B. A per-widget notice** for each widget.

**Lean: A.** It replaces the TableWidget `Alert`, the VisualDataTable caption and the map's inline-cap caption, so every surface reads the same sentence. The map's tile notices (aggregated tiles) stay, since they describe a different reduction.

### Decision 5 — The agent

- **A. Carry the flags into the stored summary.** On replay, `describeStoredResult` would read, for example, "first 100,000 of 1,234,567 rows (capped)". The tool descriptions would say that a figure answering a question comes from SQL (or `aggregateOverHandle`) over the whole result, never from the capped rows. Mirror that in `builtin-toolpacks.ts`.
- **B. Add a prompt rule only.**

**Lean: A.** Make the output unambiguous rather than add prose (root CLAUDE.md), with deterministic tests on the stored summary and the descriptions.

## Tradeoff comparison

|  | D1 drop `sampled` | D2 total-order + keyset | D3 extend handle route | D4 core notice | D5 flags in stored summary |
|---|---|---|---|---|---|
| Contract change | Yes (envelope) | Yes (produce ordering) | Yes (response + `cursor`) | No | Yes (stored summary) |
| Spread to spec | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. Remove `sampled` and `sampleSize` from the handle envelope. The notice says "Showing *n* of *matchedCount* rows", with "about" when `matchedCountExact` is false, and appears whenever the rows a view can show are fewer than `matchedCount`.
2. Add `PartialDataNotice` (pure UI in core, with a Storybook story) and its text util, replacing the TableWidget `Alert`, the VisualDataTable caption and the map's inline-cap caption. It is announced through `StatusMessage` at a reserved height. D3Widget shows it permanently once a chart has drawn fewer rows than the total.
3. `produce` appends the projection's tiebreaker (`_record_id`, else `id`) to the query's ORDER BY when staging, so the saved copy is a total order.
4. `GET /api/portal-sql/handle/:id` takes `offset` within the saved copy and `cursor` past it. It returns the rows, the envelope flags, the row range and `nextCursor`. Past the cap it re-runs through `streamHandle` / `buildKeysetPredicate` as the handle's user (the definer for a pin), under a per-user rate-limit bucket.
5. A handle with no SQL, no tiebreaker, or an ORDER BY on non-output expressions pages its saved copy, and the notice at its end says the rest can't be paged.
6. TableWidget renders `DataTableBlock` in `paging` mode whenever a handle has more rows than one page, with a stated row range. An expired handle is renewed through the widget's existing refresh path, and paging resumes at the cursor.
7. On replay, the stored summary carries `truncated`, `matchedCount` and `matchedCountExact`. The four tools' descriptions, their mirrors and `system.prompt.ts` say that figures come from SQL over the whole result.
8. Docs: fix the FAQ and glossary "every row" claims, add the troubleshooting entry "I only see some of my rows", update the ACR rows 1.1.1, 1.3.1 and 4.1.3 and A11Y_AUDIT KB-09, and add the release note.

## Open questions

1. **Search and sort on a paged table.** `DataTableBlock`'s `paging` mode turns off client search and sort, so a table with more than 5,000 rows loses both. Lean: accept it for handle tables over one page. Sorting is a question for the agent (it re-runs the SQL), and server-side search and sort over a handle is the follow-up #1305. **Confirmed 2026-12-14.**
2. **Page size.** Lean: 100 rows per page in the table, with `getSnapshot`'s 5,000 limit untouched for other readers.
3. **Should a chart page past the cap too?** Lean: no. A chart draws the saved copy and says so; reducing a chart's data properly is #1264's job.
4. **Detecting ORDER BY on output columns.** C needs the top-level ORDER BY items. Lean: read them from the parse tree the API already builds (`libpg-query`, `apps/api/src/services/portal-sql-parse.util.ts`, which the validator and `applyImplicitLimit` use), and treat anything not a plain output column (or its position number) as "no seam", falling back to B's order. The spec should pin the exact AST walk.
5. **Removing `sampled`.** It's a contract cut that touches core, the API and agent-facing output. Lean: cut it (no production data depends on it). If you'd rather keep it for this release, the UI ignores it and the descriptions explain it.

## Enterprise-scale considerations

- **Concurrency & correctness.** Keyset on (order…, unique tiebreaker) gives no repeat or skip under concurrent inserts. Rows inserted ahead of the cursor appear and rows behind it don't, which matches a live query. Test it at the cap boundary with inserts between pages.
- **Accuracy & auditability.** The notice reads `matchedCount` and the shown range from the same response, so it can't disagree with the data. The agent's figures come from SQL over the whole result, not the copy.
- **Failure modes.** Fail closed on access: a re-run as the reader or definer fails on revoked access, and the rows shown stay (PRD). A failed page keeps its rows and offers Retry. An expired handle renews through refresh. The rate limit fails open, like the existing windows, and the statement timeout bounds each page.
- **Scale & unbounded growth.** Each page is bounded (`LIMIT` page size). Past the cap, each page is a sort of the whole result, held by the statement timeout, the per-user bucket and the shared pool's admission gate (#698). Nothing new is materialized.
- **Multi-tenancy.** Every re-run happens under the reader's (or definer's) role in its own org, and the handle's org is checked before anything else. The per-user bucket keeps one reader from starving an org's share of the pool.
- **Contract stability.** `cursor` and `nextCursor` are opaque (`encodeCursor`), so the seam's internals can change. #1262 and #1264 reuse the notice and the route as they are.
- **Data lifecycle.** No new storage. Handles keep their 24h TTL, and renewal goes through the same refresh path.

## What this doesn't decide

- **Exporting every row (#912).** That's a job and a file, and it's the answer for keyless results.
- **The editable-pins page (#1262, #1264).** It consumes these pieces.
- **Server-side search and sort over a handle:** #1305.
- **Chart data reduction past the cap (#1264).**

## Next step

`docs/CAPPED_RESULTS.spec.md` pins the envelope change, the handle route's `cursor` contract, `PartialDataNotice`'s props and wording, and the stored-summary shape. `docs/CAPPED_RESULTS.plan.md` then slices it, roughly:
1. Core notice and its text util.
2. The envelope cut (`sampled`).
3. Total-order staging.
4. The cursor on the handle route, with the boundary and concurrent-insert integration tests.
5. The TableWidget pager.
6. The notice on the chart, map and Show data.
7. The agent's stored summary and descriptions.
8. Docs and the release note.
