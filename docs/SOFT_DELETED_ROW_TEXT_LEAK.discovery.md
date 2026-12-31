# A text condition can reveal a soft-deleted row — Discovery

**Issue:** [EnterpriseBT/portal-ai#1469](https://github.com/EnterpriseBT/portal-ai/issues/1469) · Bug · sized `full`

**Why this exists.** A soft-deleted record keeps its `er__<entity>` wide row (#450). Every session view hides that row with `w."deleted" IS NULL` in its own `WHERE`.

#1419 (PR #1468) put a `security_barrier` on every *filtered* session view, so a caller's condition can't run before the view's filter. It left two views without one:
- an **unfiltered** curated view;
- the **`__src_<n>` source view** that holds the org and soft-delete guard under a SQL filter.

On those two, Postgres doesn't guarantee that the guard runs before a condition written by the caller or by the filter's author. A condition that can fail on some text can therefore be affected by a deleted record's text. That tells someone something about a record they shouldn't see any more, and a filter that fails this way breaks the view for every reader.

This discovery picks the fix that makes the guard's order structural. It weighs the fix against the rollout of migration 0173 and against the spatial-join cost already open in #1470.

## The current shape

### Where the guard lives

| Piece | Location (`apps/api/src/services/`) | Note |
|---|---|---|
| `pushTempView` | `portal-sql.service.ts:345` | DROP + CREATE. `barrier` adds `WITH (security_barrier = true)`. |
| Unfiltered / form-filtered views | `portal-sql.service.ts:2053-2101` | Guard `organization_id = … AND deleted IS NULL`. Barrier only when the view has a filter (`:2098`). |
| `buildGuardedViewStatements` | `portal-sql.service.ts:677` | SQL filters. `__src_<n>` holds the guard and has **no barrier** (`:719-727`); the curated view over it is `security_invoker, security_barrier` (`:737-744`). Composed pins add a base view with a barrier (`:731`). |
| `orgGuardSql` | `portal-sql.service.ts:664` | The guard text shared by `__src_<n>`. |
| `buildSingleViewSession` | `portal-sql.service.ts:2415` (`barrier: false`, `:2430`) | Records page, identity lookup and previews. Conditions are server-written only; search escapes `\ % _` (`:1657-1663`). |
| `viewSafeWithoutBarrier` / `rowSafeSelect` | `portal-sql.service.ts:544`, `portal-sql-parse.util.ts:434` | Lifts one view's barrier for a map tile whose SQL only compares columns with constants (`ROW_SAFE_OPERATORS` `= <> < <= > >=`, `:398`). Used at `portal-map-tile.service.ts:1281`. Only views in `barrierViewColumns` are candidates (`:549`). |
| `resolveScopeHash` | `portal-sql.service.ts:766` | Hashes the view DDL and addresses stored dissolves, so any DDL change rebuilds them once. |

### Wide-table indexes (for the rollout question)

| Index | Created |
|---|---|
| `__org_idx` btree, PK `entity_record_id` | `ensureTable`, `wide-table-reconciler.service.ts:239` |
| `__source_id_unique` | Same, `:285-292`. Rebuilt partial by migration `0173` (#1442). |
| `_gist` per geometry column | `applyAdds` `:669-680`, `convertGeometryColumnType` `:493`. Backfilled by `drizzle/0123`, which kept legacy truncated names. |
| `_trgm` GIN per text column | `applyAdds` `:683-692`. Existing columns get theirs from `wide-table-search-index-sweep.processor.ts:68`, hourly at :45 (`maintenance.queue.ts:131`). |

- **The sweep converges by name only** (the `existing` map, `:118-127`). A valid index with the right name is left alone.
- **`0173` holds every wide table locked.** It drops and rebuilds every `__source_id_unique` inside the migration's transaction, so "each wide table refuses reads and writes from the moment its index is dropped until the last table's index is built".
- **`0173` is unreleased** (prod is v1.7.0).

## The design space

### Decision 1 — How to keep the guard ahead of other conditions

**A. Partial trigram and GiST indexes** (`WHERE deleted IS NULL`, the issue's lean).
- Keeps both indexes.
- Needs a rebuild of every text and geometry index.
- Scratch tests showed it isn't enough alone: a view without a barrier still let a failing condition be affected by deleted rows with no index involved at all.

**B. A barrier on every session view that runs a caller's SQL, and on `__src_<n>`.**
- The guard then always runs first, whatever the indexes.
- View DDL only, so no migration.
- Cost: a caller's non-leakproof condition on an unfiltered view (`ILIKE`, `&&`, `ST_*`) can't use its index. #1419 measured search going from 0.5 ms to 40–97 ms at 1M rows.
- Cost: spatial joins between *unfiltered* views join #1470's slowdown (10 ms → 1,985 ms at 100K × 1K).
- Cost: a SQL filter's own `ILIKE` or `ST_DWithin` loses its index under the `__src` barrier.

**C. A, plus refusing failing patterns in the validator.** Refuse a `LIKE`/`ILIKE` constant ending in an unescaped `\`; Postgres would fail on any matching value anyway, so no working query is lost.
- This is a deny-list: it covers the failing condition found so far, and anything a later Postgres version or extension adds reopens the gap.

**D. Move deleted rows out of the wide table** (a sibling table or a `live` partition).
- Structural, and keeps full index use.
- Rewrites every soft-delete and resurrection path (`wide-table.repository.ts:933`, `:974`, `:1006`, `:1041`, and the adapters' best-effort marks) and every table.

| | A | B | C | D |
|---|---|---|---|---|
| Guard always first | no | yes | for known failing patterns | yes (rows gone) |
| Allow-list or deny-list | — | allow (Postgres's leakproof list) | deny | structural |
| Caller search on unfiltered view | fast | 40–97 ms / 1M | fast | fast |
| Spatial joins, unfiltered views | fast | slow (#1470) | fast | fast |
| Rollout | index rebuild, every table | none (one dissolve rebuild) | index rebuild | data move, every table |

**Decided: B** (confirmed 2026-12-29). It is the only cheap option that makes the guard's order structural, it is the same mechanism #1419 already trusts for hidden rows, and it needs no index rollout next to 0173. Its costs land on paths #1470 is already open to fix for filtered views; B widens #1470's scope rather than creating a new problem. C is the fallback only if a design partner's workload nears the 30 s limit.

### Decision 2 — Win the trigram index back where a condition provably can't fail

`rowSafeSelect` treats only `= <> < <= > >=` against a constant as row-safe. A `LIKE`/`ILIKE` against a constant pattern that doesn't end in an unescaped `\`, with no `ESCAPE` clause, can't fail on any value. (The validator already refuses `ESCAPE`, which it sees as a `like_escape` call.) Such a condition can join the allow-list.

- **A. Extend `isRowSafeCondition` with well-formed `LIKE`/`ILIKE`, and use it for the `__src` barrier.** A SQL filter whose own conditions are row-safe, parsed once at build, keeps `__src` free of a barrier and keeps its trigram index. Other filters get the barrier.
- **B. Also lift barriers for row-safe agent SQL** (`liftBarrierOf`, today tiles only, `:851`).
- **C. Neither:** accept the measured costs.

**Decided: A.** One allow-list ("can't fail on a row") shared by tiles and filters, decided at build time from text the server already parses. B changes what #1419 reviewed for every agent query, so it is left to #1470, which faces the same question for spatial functions.

### Decision 3 — Map tiles over unfiltered views

Under Decision 1 B an unfiltered view gets a barrier. It must enter `barrierViewColumns`, or every tile over it loses the GiST index (#1419: ten tiles went from 1 ms to 975 ms).

**Decided: register every curated view that has a barrier in `barrierViewColumns`**, so `viewSafeWithoutBarrier` lifts it for row-safe tile SQL exactly as it does for filtered views today.

### Decision 4 — If indexes ever change: the rollout

- **A migration in the 0173 style** (DO loop, in one transaction). GIN trigram builds are far slower than 0173's btree, and every lock is held until commit, so every wide table would refuse reads for the whole run. Folding the work into 0173 gives the same window.
- **`CREATE INDEX CONCURRENTLY` through the sweep.**
  - Extend the sweep to converge by catalog (`pg_index.indpred IS NULL`), matching by column and access method as `dropGistIndexesOnColumn` does (`:436`), so legacy truncated GiST names are found. Cover GiST too.
  - Swap per column: build under a temporary name, `DROP INDEX CONCURRENTLY` the old one, then `ALTER INDEX … RENAME`, which takes only a `SHARE UPDATE EXCLUSIVE` lock.
  - `maxBuilds` spreads the work over hourly runs, and the reconciler creates new indexes partial.

**Decided: no index change in this ticket** (confirmed decision 3 below). Recorded for any later index work: use the sweep, never a migration beside 0173.

## Tradeoff comparison

| | D1: barrier everywhere | D2: well-formed LIKE row-safe | D3: tiles lift unfiltered | D4: sweep, not migration |
|---|---|---|---|---|
| Closes the leak | yes | n/a (perf) | n/a (perf) | n/a |
| New migration | no | no | no | no |
| Spread to spec | Yes | Yes | Yes | No (no index change) |

## Recommendation

1. Every curated session view built for caller SQL is created `WITH (security_barrier = true)`, filtered or not (`portal-sql.service.ts:2098`).
2. The `__src_<n>` source view of a SQL filter is created with a barrier unless every condition in the stored filter is row-safe.
3. `isRowSafeCondition` accepts `LIKE`/`ILIKE`/`NOT LIKE`/`NOT ILIKE` of a row-safe text column against a constant pattern that doesn't end in an unescaped `\`.
4. Every curated view with a barrier enters `barrierViewColumns`, so a row-safe map tile lifts its barrier as today.
5. `buildSingleViewSession` stays without a barrier: its conditions are server-written and escaped. A test pins that its search returns no error when a deleted record's text matches the term.
6. No index or migration change in this ticket.
7. Integration tests, each failing before the fix:
   - a caller's text condition that can fail on a value returns the live rows on an unfiltered view that holds deleted records;
   - the same through a SQL filter;
   - a row-safe SQL filter still runs where its text index can serve it;
   - a map tile over an unfiltered view lifts its barrier.
8. Measure on a production-sized entity before and after: unfiltered search, an unfiltered spatial join, a SQL filter with `ILIKE` and one with `ST_DWithin`, and tiles. Record the numbers in the PR; no timing assertions in the suites.
9. `docs/DEPLOYMENT_SECURITY_REVIEW.md:158` drops the soft-deleted row (#1469) from "Not covered" and states that the barrier covers unfiltered views. Release note: `kind: fix`.

## Decisions confirmed (2026-12-29)

1. **Spatial joins between unfiltered views may be slower until #1470 lands.** Ship B. The fallback (partial indexes plus a `LIKE` deny-list) is taken only if a design partner's workload nears the 30 s limit.
2. **This fix ships alone; #1470 follows next.**
3. **No partial indexes as a backstop.** No index work in this ticket; Decision 4 stands only as guidance for later index work.
4. **Public wording stays behaviour-only until the fix ships.** The issue, docs, comments and commit messages describe what changes, not how the gap worked; no comment on #1469.

## Enterprise-scale considerations

- **Concurrency & correctness:** view DDL is per session and nothing shared changes. N/A beyond the one dissolve-hash rebuild #1468 already exercised.
- **Accuracy & auditability:** N/A because no record of truth changes. The security review doc is the audit surface (Recommendation 9).
- **Failure modes:** fail-closed. A barrier can only remove index use, never widen rows. A stored SQL filter that failed for every reader because of a deleted record stops failing.
- **Scale & unbounded growth:** the cost scales with table size for non-leakproof caller conditions on unfiltered views, bounded by the 30 s statement limit. Measured per Recommendation 8, with #1470 as the scale fix.
- **Multi-tenancy:** not cross-tenant (one org per `er__` table). The barrier makes the guard's order structural rather than cost-dependent.
- **Contract stability:** the row-safe allow-list grows by one operator family; `rowSafeSelect`'s shape is unchanged. No API or tool change.
- **Data lifecycle:** soft-deleted rows stay where #450 put them; no retention change.

## What this doesn't decide

- **#1470's spatial-join fix**, which now covers unfiltered views too.
- **Deleted records whose wide row stayed live** because a best-effort mark failed (`markDeletedFromRecordsBestEffort`). That is a different gap, healed by #1442's re-mark paths.
- **Timing and row-estimate side channels** through leakproof operators. Agent SQL can't run `EXPLAIN`: anything but a `SELECT` is refused (`portal-sql-validation.util.ts:443`).
- **Partial indexes and a separate table for deleted rows:** see Decision 1 and confirmed decision 3.

## Next step

`docs/SOFT_DELETED_ROW_TEXT_LEAK.spec.md` fixes which views get a barrier and the row-safe `LIKE` rule. `docs/SOFT_DELETED_ROW_TEXT_LEAK.plan.md` slices the work into four:
1. the row-safe `LIKE` rule;
2. the barrier on unfiltered views, plus tile lifting;
3. the conditional `__src` barrier;
4. measurement and the security-review doc.
