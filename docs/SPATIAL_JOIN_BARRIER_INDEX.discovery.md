# Spatial joins and indexes under view barriers — Discovery

**Issue:** [EnterpriseBT/portal-ai#1470](https://github.com/EnterpriseBT/portal-ai/issues/1470) · Bug · sized `full`

**Why this exists.** #1419 made a filtered curated view a `security_barrier` view wherever a caller's SQL runs, so the view's filter runs before any of the caller's conditions. #1469 extends that to every curated session view and to the `__src_<n>` source view under a SQL filter, so the org and soft-delete guard always runs first too. Both protections stay.

Their price is index use. Postgres only moves a caller's condition into a barrier view's scan when the condition is marked leakproof. `ST_Intersects`, `ST_DWithin`, `&&` and `ILIKE` aren't, so a spatial join between two views becomes a nested loop that tests every pair. A point lookup or a trigram search becomes a full scan.

#1469 widened this from filtered views to *every* view. Its code review found three more paths that lose an index, and they're in scope here too:
- agent SQL over unfiltered views (`ILIKE`, `&&`, `ST_DWithin`);
- map tiles over a SQL-filtered view whose filter isn't row-safe;
- map tiles over unfiltered views whose SQL isn't row-safe.

#1469 merges first and #1470 ships in the same prod release. So this is the fix that gives spatial joins, searches and tiles their indexes back without running any caller condition on a row the reader can't see.

## The current shape

### Where barriers are set and lifted (`apps/api/src/services/`)

| Piece | Location | Note |
|---|---|---|
| `pushTempView` | `portal-sql.service.ts:346` | DROP + CREATE; `barrier` adds `WITH (security_barrier = true)`. Its comment names the index cost. |
| Unfiltered / FilterGroup views | `portal-sql.service.ts:2091-2117` | Guard `organization_id = … AND deleted IS NULL`, plus a rendered FilterGroup. Barrier always since #1469 (`:2113`). |
| `buildGuardedViewStatements` | `portal-sql.service.ts:685-777` | SQL filters. `__src_<n>` holds `orgGuardSql` (`:672`) and is a barrier unless `sourceBarrier === false` (`:731-735`). The curated view over it is `security_invoker, security_barrier` (`:753-754`). |
| `sourceBarrier` decision | `portal-sql.service.ts:2571`, `:2677` | Off only when `isRowSafeFilterSql` accepts the stored filter. |
| `barrierViewColumns` | `portal-sql.service.ts:532`, filled at `:2032`, `:2053`, `:2115` | The views a lift may name, with their column types. |
| `viewSafeWithoutBarrier` | `portal-sql.service.ts:545-558` | The one view a SQL reads, when `rowSafeSelect` accepts the SQL and `geom` is a real geometry column. |
| `openSqlSession` | `portal-sql.service.ts:839-891` | `liftBarrierOf` resets **one** view's barrier (`:864-869`). It never touches `__src_<n>`. |
| `rowSafeSelect` | `portal-sql-parse.util.ts:455-498` | Allow-list: one view or one sub-select, bare columns, WHERE of column-vs-constant comparisons, `IS NULL`, well-formed `LIKE`. No joins, functions, aggregates or `LIMIT`. |
| `buildSingleViewSession` | `portal-sql.service.ts:2428-2466` | Records page, identity lookup and previews. No barrier on the curated view; server-written conditions only. |

### Who opens a session over caller SQL

| Caller | Location | Lifts a barrier? |
|---|---|---|
| Map tiles | `portal-map-tile.service.ts:1276-1282` | Yes, one view, when `viewSafeWithoutBarrier` allows. |
| `runSqlQuery` (sql_query, display handles, visualize, analytics pushdowns, pins) | `portal-sql.service.ts:2766`; callers `portal-sql-handle.service.ts:267`, `analytics.service.ts:408`, `pin-definer-change.service.ts:587` | No. |
| `explainSqlQuery` (job-tier cost probe) | `portal-sql.service.ts:2990`; caller `sql-query.tool.ts:235` | No. Its plan must match the run's. |
| Dissolve precompute | `dissolve-precompute.processor.ts:284`, `:308` | No. |

### Where the hidden rows live

| Piece | Location | Note |
|---|---|---|
| Wide table DDL | `wide-table-reconciler.service.ts:239-300` | One `er__<entity>` per connector entity, so one organization per table. `deleted` mirrors `entity_records.deleted`; `__source_id_unique` is partial on `deleted IS NULL` (0173, #1442). |
| GiST / trigram indexes | `wide-table-reconciler.service.ts:519`, `:669-680`; `drizzle/0123` | Full (not partial) indexes. |
| Tombstoning (#450) | `wide-table.repository.ts:933`, `:974`, `:1006`, `:1041`, `:425` | `UPDATE … SET "deleted"`; resurrection clears it in the upsert (`:529-534`). |
| Tombstone callers | `entity-record-delete.tool.ts:126`, `record-batch-write.service.ts:135`, `entity-record-clear.processor.ts:53`, the three adapters (`google-sheets.adapter.ts:166`, `microsoft-excel.adapter.ts:169`, `rest-api.adapter.ts:737`, `:774`), `layout-plan-draft.service.ts:628` | |
| Purge | `entity-record-retention-purge.processor.ts:50-58` | Hard-deleting `entity_records` cascades to the wide tombstone. |
| Geometry on write | `wide-table.repository.ts:84-85`, `wide-table-statement.cache.ts:149` | Every stored shape is `ST_MakeValid(ST_SetSRID(…, 4326))`, column type `geometry(Geometry, 4326)`. |

No reader of a wide table selects tombstoned rows' data. The only `deleted IS NOT NULL` reads are the reap and purge joins (`wide-table.repository.ts:277`, `:443`, `:985`, `:1018`; `wide-table-reconciler.service.ts:321`).

## Measurements (scratch schema, Postgres 17.10, PostGIS 3.5.4, GEOS 3.14.1)

100K points × 1K zones, 1% soft-deleted, filtered views hide about half. Median of 5, `EXPLAIN ANALYZE`, no parallel workers. "D" is a view with no `WHERE` over a relation holding only live rows (Decision 1).

| Query | Pre-#1469 | #1469 | Options tried |
|---|---|---|---|
| `ST_Intersects` join, unfiltered | 101 ms | 9,080 ms | D: 118 ms · partial GiST `WHERE deleted IS NULL`: 9,822 ms · barrier view with **no** `WHERE`: 10,066 ms · copy zones only + GiST: 1,346 ms · copy both + GiST: 140 ms join + 307 ms copy |
| `ST_Intersects` join, filtered | — | 2,231 ms | D alone: 2,652 ms · lift curated barriers, `__src` kept: 2,666 ms · D + lift: 50 ms · copy both + GiST: 45 ms join + 307 ms copy |
| `ILIKE '%abc1%'`, unfiltered | 0.12 ms | 49 ms | D: 0.16 ms |
| `ST_DWithin` around one point, unfiltered | 0.19 ms | 89 ms | D: 0.24 ms |
| Tile, non-row-safe SQL, unfiltered | 0.19 ms | 15 ms | D: 0.18 ms |
| Tile over SQL-filtered view, non-row-safe filter, outer lifted | 0.16 ms | 16 ms | D: 0.21 ms |

At 1M points × 1K zones, the unfiltered join takes 1,491 ms pre-#1469 and 1,705 ms under D. #1469's own run projects about 90 s with the barrier, past the 30 s limit. The filtered join under D + lift takes 697 ms. Copying the 500K filtered rows, building GiST and running `ANALYZE` (2-A) takes 1,068 ms before the join even starts.

What the numbers show:
- **Any condition the view owns blocks the index**, however it's indexed. A partial index whose predicate is the guard, or a barrier view with no `WHERE` at all, plans the same nested loop. There is no guard-first shape the planner can still index while the barrier stands.
- **Lifting the outer barrier isn't enough** while `__src_<n>` keeps its own: the join stays at 2.7 s.
- **Materializing one side** helps only when it's the big one: indexing the 1K zones still means 99K index lookups.

Spatial predicates on odd shapes, on GEOS 3.14: `ST_Intersects`, `ST_Contains`, `ST_Within` and `ST_DWithin` returned without error on an invalid self-intersecting polygon, a `GEOMETRYCOLLECTION`, `ST_MakeValid` output and empty geometries. Two inputs did fail, on every row they reached: a constant with SRID 0 against a 4326 column ("mixed SRID"), and a negative `ST_DWithin` distance. `&&` didn't fail with mixed SRIDs. Older GEOS releases are known to throw topology errors on invalid input, and prod's GEOS version isn't recorded anywhere in the repo.

## The design space

### Decision 1 — Views that hide only deleted rows

Unfiltered views carry #1469's barrier only because their `WHERE` hides soft-deleted rows (and, defensively, other organizations' rows in a one-organization table).

**A. Copy each view a query reads into a per-query temp table with its own GiST index** (the issue's first option).
- Correct by construction: the copy holds exactly the rows the reader sees, made as the reader role before `transaction_read_only`.
- O(rows) per query, every query: 307 ms at ~50K rows, 1,068 ms at 500K, plus temp-file spill and an index build per call. A noisy neighbour on a shared database.
- `explainSqlQuery` can't see the copy cost, so the job-tier escalation misjudges.

**B. Lift the barrier for a vetted statement shape** (the issue's second option, Decision 2).
- Needs every barrier in the chain gone; `__src_<n>` isn't liftable for a non-row-safe filter.
- Covers only the shapes the allow-list names. A search, a cast or a function in a tile stays slow.

**C. Leakproof marking.** Needs a superuser; RDS doesn't grant one. Out.

**D. Keep deleted rows out of the relation the view reads.** A view with no `WHERE` hides nothing and needs no barrier.
- **D1. Delete the wide row on soft delete.** The `entity_records` row keeps the record for retention and audit; resurrection re-upserts the whole row.
- **D2. A live partition** (`PARTITION BY LIST ((deleted IS NULL))`), with the view reading the live partition. Soft delete moves the row. But `CREATE INDEX CONCURRENTLY` doesn't run on a partitioned parent, which breaks the trigram sweep, and every reconciler DDL path changes.
- **D3. A sibling `er__<id>__deleted` table.** Like D1, with a second table to reconcile and nothing that reads it.
- The org guard becomes a table `CHECK (organization_id = '<org>')`, so it's structural rather than a qual.

| | A | B | C | D1 | D2 |
|---|---|---|---|---|---|
| Restores joins, search, tiles, `DWithin` | joins only | vetted shapes only | — | **all** | all |
| Per-query cost | O(rows) | none | — | none | none |
| Barrier contract | kept | narrowed by allow-list | — | kept (nothing hidden) | kept |
| Rollout | none | none | impossible | one migration deletes tombstones; delete paths change | rewrite every table |

**Lean: D1.** It's the only option that restores every path #1469 slowed, at no per-query cost, and it doesn't trust an allow-list. The tombstone exists only so the view could filter locally (#450, `wide-table.repository.ts:919-922`). Nothing reads a tombstone's data.

### Decision 2 — Spatial joins between *filtered* views (the issue's original case)

A filter hides live rows, so D doesn't remove that barrier. Measured: 2.2 s at 100K × 1K; it grows with the product of both views' rows.

**A. Per-query copies with GiST** — 45 ms join plus 307 ms copy at ~50K rows. Same cost and noisy-neighbour profile as in Decision 1.

**B. Extend the row-safe lift to a vetted spatial join.** `rowSafeSelect` grows a join form:
- two views (or one view twice), `JOIN` / `LEFT JOIN … ON` a vetted predicate;
- `WHERE` of today's row-safe comparisons;
- targets of bare columns and `count(*)`, `GROUP BY` bare columns.

Vetted predicates: `ST_Intersects`, `ST_Contains`, `ST_Within`, `ST_DWithin`, `&&`. Every geometry argument is either a session column whose type is `geometry(…, 4326)`, or a constant whose SRID the validator reads as 4326. A distance must be a non-negative numeric literal. Aggregates and projections run only on rows that passed the scan's quals, the view filter included, so `count(*)` sees nothing hidden.

D + B measured 50 ms. It needs `__src_<n>` without a barrier: true for a row-safe filter today, and for every filter under D1 (there's no guard left to protect).

**C. Accept the cost for filtered views.** It is #1419's accepted trade, bounded by the 30 s limit.

| | A | B | C |
|---|---|---|---|
| Join time (100K × 1K) | 45 ms + copy | 50 ms | 2,231 ms |
| Security surface | none new | allow-list grows by one join form and five predicates | none |
| Depends on | reader TEMP privilege | D1, prod GEOS, an SRID check | — |

**Lean: B.** It's the same mechanism tiles already trust, applied to the one statement shape the issue names, with no per-query copy. The allow-list stays an allow-list: a shape it doesn't name keeps its barrier (C).

### Decision 3 — Which sessions may lift, and how many views

Today only tiles lift, and only one view (`liftBarrierOf: string`).

- **A. Tiles only** (today). Agent SQL over filtered views never benefits.
- **B. Every caller-SQL session.** `runSqlQuery`, `explainSqlQuery`, tiles and dissolve. `liftBarrierOf` becomes a list (a join reads two views), computed once from the validated SQL by one function, `barriersSafeToLift(build, sql)`, which replaces `viewSafeWithoutBarrier`.

**Lean: B.** The safety argument is the statement's, not the surface's. `explainSqlQuery` must lift the same views as the run, or the cost probe escalates jobs that would run fast.

### Decision 4 — Proving "can't fail on a stored shape"

- **A. A pinned integration test** runs every vetted predicate over a corpus of shapes on CI's PostGIS: invalid, collections, empty, NULL, `ST_MakeValid` output, extreme coordinates. That's the method #1469 used for `LIKE`.
- **B. A + recorded prod/app-dev versions.** Run `postgis_full_version()` on app-dev and prod, and record the result in the PR. A boot or health check refuses the lift when GEOS is older than the tested floor.

**Lean: B.** The guarantee belongs to the GEOS version, and nothing pins prod's.

## Tradeoff comparison

| | D1 (live-only rows) | 2-B (vetted join lift) | 3-B (all caller sessions) | 4-B (GEOS floor) |
|---|---|---|---|---|
| Fixes unfiltered joins / search / tiles | yes | — | — | — |
| Fixes filtered spatial joins | needed by | yes | needed by | needed by |
| New security surface | none | allow-list grows | none (same check) | none |
| Spread to spec | yes | yes | yes | yes |

## Recommendation

1. **Soft delete deletes the wide row.** Every path that marks `er__<entity>."deleted"` deletes the row instead, and the reconciler's reap deletes rather than marks. Resurrection inserts the row afresh. A migration deletes existing tombstones.
2. **Session views read the wide table with no row guard.** The org guard becomes a `CHECK (organization_id = …)` on each wide table (migration plus `ensureTable`). An unfiltered curated view and every `__src_<n>` then hide nothing and get no barrier. The `_meta_*` views read shared catalog tables and keep theirs.
3. **Filtered views keep their barrier** (#1419). A FilterGroup view or SQL-filtered view is still `security_barrier`.
4. **`rowSafeSelect` accepts one join form**: two session views, `[LEFT] JOIN … ON` one vetted predicate (`ST_Intersects`, `ST_Contains`, `ST_Within`, `ST_DWithin`, `&&`). Geometry arguments are 4326-typed columns or SRID-4326 constants; distances are non-negative literals. Targets are bare columns and `count(*)`, grouped by bare columns.
5. **`barriersSafeToLift(build, sql)` returns every view a row-safe statement reads**, and `openSqlSession` resets each. `runSqlQuery`, `explainSqlQuery`, tiles and dissolve all pass it.
6. **A pinned integration test** runs each vetted predicate over the shape corpus, and one more checks a filtered-view join returns only visible rows. The PR records `postgis_full_version()` on app-dev and prod.
7. **Measure at 1M × 1K and a realistic parcel × zone set** before and after, with the numbers in the PR. Don't assert plans or timings in suites.

## Confirmed decisions (2026-12-29)

1. **Nothing needs a deleted record's wide row.** Undo, export of deleted records and audit views all read `entity_records`, so D1 drops the row outright.
2. **The `deleted` column leaves wide tables in this ticket**, with every `deleted IS NULL` predicate over `er__` tables. No compat leftovers.
3. **D1 lives in #1470, with #1469 unchanged.** Both ship in the same release. #1469's barriers on unfiltered views become unnecessary but stay harmless until D1 removes them.
4. **2-B accepts four constant geometry forms**: `'SRID=4326;…'::geometry`, `ST_GeomFromText(literal, 4326)`, `ST_SetSRID(ST_MakePoint(n, n), 4326)` and `ST_MakeEnvelope(n, n, n, n, 4326)`, with numeric literals only. Any other constant keeps the barrier.

## Open questions

1. **Prod's and app-dev's GEOS versions.** The check couldn't run from this container because it has no AWS credentials. GEOS releases before RelateNG (3.13) may throw on invalid shapes. Run `postgis_full_version()` on app-dev and prod **before the spec fixes the join form's function list**. Lean: if either is older than 3.13, 2-B covers only `&&` and `ST_DWithin`, which don't run GEOS relate.

## Enterprise-scale considerations

- **Concurrency & correctness.** D1 changes write paths that run in bounded transactions (`markDeletedByEntityRecordIds`, `markDeletedByConnectorEntity`) and the chunked best-effort reap. A DELETE has the same atomicity as today's UPDATE. Lean: same transaction boundaries, `withEntityLock` where the reconciler already holds it.
- **Accuracy & auditability.** `entity_records` stays the record of truth for deleted records and retention. Lean: no loss, since the wide row is a projection of it.
- **Failure modes.** Lifting fails closed: any shape the allow-list doesn't name keeps every barrier. A degraded (broken-filter) view is created empty and never lifted. Lean: fail closed.
- **Scale & unbounded growth.** D1 also shrinks tables and indexes by the tombstone share. 2-A was rejected for O(rows) work per query. Lean: no per-query cost.
- **Multi-tenancy.** Wide tables are per entity, one org each. The `CHECK` makes that structural instead of a per-query qual. Lean: CHECK added by migration and `ensureTable`.
- **Contract stability.** The allow-list grows in one function shared by every caller session. Lean: one entry point.
- **Data lifecycle.** Retention purge still keys off `entity_records`; the cascade simply finds no wide row. Lean: unchanged windows.

## What this doesn't decide

- **Non-spatial conditions on filtered views** (`ILIKE`, casts, functions). They keep #1419's cost; only the vetted join form and today's row-safe shapes lift.
- **A partition-based layout (D2).** Rejected here for its index-build constraints. It's revisitable if tombstones are ever needed again.
- **0173 (#1442).** Its partial `__source_id_unique` stays; after D1 its predicate is always true.
- **Public wording.** Until #1469 ships, docs, comments, tests and commits describe barriers in behaviour terms only.

## Next step

`docs/SPATIAL_JOIN_BARRIER_INDEX.spec.md` fixes the D1 delete contract, the join allow-list grammar and `barriersSafeToLift`. The plan slices it as:
1. delete-not-tombstone write paths, the migration and the CHECK;
2. barrier-free unfiltered and `__src` views;
3. the join allow-list with the shape-corpus test;
4. lifting in every caller session, with the 1M-scale measurements recorded in the PR.
