# Spatial joins and indexes under view barriers — Plan

**This plan implements the spec in TDD order: wide tables hold live rows only, session views carry a barrier only where a filter hides rows, and one checked spatial join form is lifted in every caller-SQL session behind a boot check.**

Spec: `docs/SPATIAL_JOIN_BARRIER_INDEX.spec.md`. Discovery: `docs/SPATIAL_JOIN_BARRIER_INDEX.discovery.md`. Issue: #1470. It builds on #1469 (this branch's base, unmerged), which merges first; both ship in one release.

The work is nine slices. Each sits behind a green test suite, leaves the repo compilable, and lands as **one commit on `fix/1470-spatial-join-barrier-index`**. Everything goes in one PR (`docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run only the touched files; CI shards the rest:

```bash
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
```

Each slice runs the same loop:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. `npm run lint && npm run type-check` at the boundary, and `npm run lint:unused` from the repo root (it needs a build): every slice passes it on its own.
5. Move on to the next slice.

**Sequencing rationale**
- **1–4 make the data structural.** Deleted rows leave wide tables, then the `deleted` column goes, then the org check is added, then the migration brings existing tables along. Views still carry their guards and barriers throughout, so each step is safe alone.
- **5** removes the guards and barriers that now hide nothing. It needs 1–4, because a view with no guard is only correct once the table holds nothing to hide.
- **6–8** build the join lift. First the grammar (pure). Then finite geometries (added 2026-12-29, after slice 6): a spatial condition can raise an error on a shape with a non-finite coordinate, so wide tables must never hold one before any join is lifted. Last, the boot check together with its only consumer, the wiring, so no commit leaves an unused export.
- **9** is docs, the prompt and the measurement.

---

## Slice 1 — Soft delete deletes the wide row

**What it delivers:** every tombstone write becomes a `DELETE`. The column and every predicate stay for now; they just never match.

**Files**
- Edit `apps/api/src/db/repositories/wide-table.repository.ts`: the five renames in the spec's repository table, with the statements as specified.
- Edit the callers: `tools/entity-record-delete.tool.ts:126`, `services/record-batch-write.service.ts:135`, `queues/processors/entity-record-clear.processor.ts:53`, `adapters/google-sheets/google-sheets.adapter.ts:166`, `adapters/microsoft-excel/microsoft-excel.adapter.ts:169`, `adapters/rest-api/rest-api.adapter.ts:737`, `:774`, `services/layout-plan-draft.service.ts:628`, and `services/layout-plan-commit.service.ts` (comment). The `{ deleted }` field replaces `{ marked }`.
- Edit `wide-table-reconciler.service.ts:321`: the reap becomes a `DELETE`.
- New `release-notes/unreleased/1470-spatial-join-barrier-index.md` (`kind: fix`, the spec's sentence).

**Steps**
1. **Tests (spec Unit, renames ≈ 8; Integration repository ≈ 6).** Update these to the new names:
   - `__tests__/record-delete-wide-row.guard.test.ts` (now requires `deleteByEntityRecordIds(`);
   - `db/repositories/wide-table-reap-cascade.test.ts`, `wide-table-id-chunking.test.ts`;
   - `queues/processors/entity-record-clear.processor.test.ts`, `tools/entity-record-delete.tool.test.ts`;
   - the adapter tests.

   In `__integration__/db/repositories/wide-table.repository.integration.test.ts`, add:
   - delete removes the wide row and keeps `entity_records`;
   - resurrection re-inserts;
   - a new record under a deleted record's key writes;
   - the best-effort reap returns `deleted`.

   Run; they fail.
2. **Implement** the renames and `DELETE`s. Green.
3. Lint and type-check.

**Done when:** no source calls a `markDeleted*` method, and the repository and caller suites pass.

**Risk:** a missed caller is a type error, not a silent gap.

---

## Slice 2 — Wide tables lose `deleted`

**What it delivers:** `ensureTable` builds the new shape and heals a legacy table. Every `deleted` predicate over a wide table goes.

**Files**
- Edit `services/wide-table-reconciler.service.ts`:
  - `ensureTable` creates no `deleted` column and builds the full `__source_id_unique`;
  - `healLegacyTombstones` replaces `rebuildFullSourceIdIndex`.
- Edit `db/repositories/wide-table.repository.ts`: the upsert's `, "deleted" = NULL` and the page read's `AND w."deleted" IS NULL` (`:378`).
- Edit `services/portal-sql.service.ts`: `orgGuardSql` drops its `deleted IS NULL` term. The org term and every barrier stay until slice 5.
- Edit `services/bulk-transform.service.ts:69-100`: `sourceWhere`, its doc comment, and the `assertConjunction` shape.
- Edit or delete `__integration__/db/wide-table-source-id-partial.integration.test.ts`. Its ensureTable cases move into the reconciler suite, and the migration cases go in slice 4.

**Steps**
1. **Tests (spec Integration reconciler ≈ 3 of 5; Unit bulk transform ≈ 3).** In `__integration__/services/wide-table-reconciler.service.integration.test.ts`:
   - a new table has no `deleted` and a full unique index;
   - a legacy table (with `deleted`, the partial index and tombstones) is healed: tombstones and rows of deleted records gone, column gone, full index.

   Update the bulk transform source-scope tests to the org, fragment, cursor `WHERE`. Run; they fail.
2. **Implement.** Green.
3. Run `portal-sql-view-session.integration.test.ts` unchanged; it must stay green with the old guards. Then lint and type-check.

**Done when:** a grep of `apps/api/src` (tests aside) finds no `"deleted"` over an `er__` table, outside `healLegacyTombstones` and migrations.

**Risk:** a table created mid-rollout by an old task is healed by the next `ensureTable` (spec, Rolling deploy).

---

## Slice 3 — The org guard becomes a table check

**What it delivers:** `ensureTable` adds `er__<id>__org_check`, reading the entity's `organization_id` from `connector_entities`. Session views still carry the org term.

**Files**
- Edit `services/wide-table-reconciler.service.ts` (`ensureTable`).

**Steps**
1. **Tests (spec Integration reconciler, the remaining ≈ 2).** In the reconciler integration suite:
   - the `CHECK` exists after `ensureTable`, and a second `ensureTable` is a no-op;
   - inserting a row with another org fails `23514`.

   Run; they fail.
2. **Implement**, adding the constraint when `pg_constraint` lacks it. Green.
3. Lint and type-check.

**Done when:** every table `ensureTable` touches carries the check.

**Risk:** a fixture that writes a foreign org into a wide table now fails. Fix the fixture, not the check.

---

## Slice 4 — Migration for existing wide tables

**What it delivers:** the spec's migration, steps 1–4, for every legacy table.

**Before writing it, check main's latest migration number** (`git fetch origin main && git ls-tree origin/main apps/api/drizzle/ | tail`). #1459's branch also adds a `0174`. Whichever branch merges second renumbers its file and regenerates `meta/_journal.json` and the snapshot.

**Files**
- New `apps/api/drizzle/<NNNN>_wide-table-live-rows-only.sql`, created with `npm run db:generate -- --custom --name wide-table-live-rows-only`, plus `meta/_journal.json` and `meta/<NNNN>_snapshot.json`. Commit all three together.
- New `__integration__/db/wide-table-live-rows-only.integration.test.ts`.

**Steps**
1. **Tests (spec Integration migration ≈ 5).** On legacy-shaped fixtures (`deleted`, 0173's partial index, tombstones, a row of a deleted record), check that:
   - after the run: no tombstones, no column, a full unique index, the `CHECK`;
   - a second run is a no-op;
   - two live rows under one key roll every table back;
   - a table with no entity row is skipped with a notice.

   Run; they fail.
2. **Write** the migration, with a header comment on locking (the 0173 style, behaviour-only). Green.
3. Run `npm run lint:migrations` (repo root) and type-check.

**Done when:** a fresh-DB run of all migrations passes, and the suite is green.

**Risk:** the lock window (spec, Migration). Record it in the PR body so the release journal carries it, along with the read-only pre-release org check.

**Release (decided 2026-12-29):** `deleted` is dropped in this release, and wide-table errors from old tasks are accepted while they drain; deploy at a quiet time. Pre-release, on prod: zero wide-table rows whose `organization_id` differs from their entity's (spec, Migration → Release).

---

## Slice 5 — Views that hide nothing drop guard and barrier

**What it delivers:** the session views reach their final shape.
- Unfiltered views and every `__src_<n>` have no `WHERE` and no barrier.
- Filtered views, composed bases and `_meta_*` keep their barriers.
- `barrierViewColumns` holds filtered views only.

**Files**
- Edit `services/portal-sql.service.ts`:
  - remove `orgGuardSql`, `columnTypesByKey`, `sourceBarrier` and its computation in `buildGuardedView` / `buildComposedGuardedView`;
  - `buildTableViewStatements` takes a `where` that is a filter, `TRUE` or `FALSE`;
  - the unfiltered branch sets `barrier: !!(filterWhere || baseWhere)`.
- Edit `services/portal-sql-parse.util.ts`: remove `isRowSafeFilterSql`.

**Steps**
1. **Tests (spec Integration view-session, cases 1 and 3; Unit scope hash).**
   - `portal-sql-view-session.integration.test.ts`: an unfiltered view's DDL has no `WHERE` and no barrier, and a deleted record is absent; #1419's failing-condition test still holds on a filtered view; #1469's tests updated to the new DDL, with names kept behaviour-only.
   - #1469's block ("a soft-deleted row never affects a caller's query") is repointed at the rows a filtered view hides: its filter's hidden rows carry the text a failing condition matches. Once deleted records have no wide row, those are the rows #1469's protection still covers, so it stays tested. The block also asserts that a deleted record stays indistinguishable from one that never existed: the same rows, counts and outcome of a failing condition with or without it.
   - `portal-sql-scope-hash.test.ts`: the hash follows the new DDL.
   - Remove the `isRowSafeFilterSql` unit cases.

   Run; they fail.
2. **Implement.** Green.
3. Run the tile and dissolve suites unchanged. Then lint and type-check.

**Done when:** no session view carries a guard qual, and only filter-bearing views are barriers.

**Risk:** this is the security-relevant slice, so the review chain reads it first. It is correct only because slices 1–4 removed every row it no longer hides.

---

## Slice 6 — `rowSafeStatement` and the join form

**What it delivers:** the pure grammar.
- `rowSafeSelect` and `RowSafeSelect` are renamed to `rowSafeStatement` and `RowSafeStatement`, with the join form, spatial predicates, constants, `count(*)`, `GROUP BY` and `ORDER BY` from the spec table.
- `viewSafeWithoutBarrier` calls it and still lifts single-view statements only.

**Files**
- Edit `services/portal-sql-parse.util.ts`.
- Edit `services/portal-sql.service.ts` (the call site only).

**Steps**
1. **Tests (spec Unit parse ≈ 40).** In `__tests__/services/portal-sql-parse.util.test.ts`, one case per accepted grammar row and one per refusal the spec lists. Today's single-view cases still pass. Run; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the full accept/refuse table passes, and no session lifts a join yet.

**Risk:** none at runtime; nothing lifts a join until slice 8.

---

## Slice 7 — Finite geometries

**What it delivers:** spec Surface → Finite geometries, and migration 0175's step 5. After it, no wide table holds a shape with an infinite or NaN coordinate, and every write path refuses one as a geometry that can't be stored.
- `finiteGeometrySql` in the reconciler, used by the `CHECK`. The geometry audit, the preflight and the API's refusal copy are unchanged: no application write path can store a non-finite shape today (spec Surface → Finite geometries), so the `CHECK` is what holds the table.
- The `_finite` `CHECK`: added in `applyAdds` and `ensureTable` (blanking first), and on both sides of `convertGeometryColumnType`.
- The web field check, the troubleshooting entry, and the release note's added sentence.

**Files**
- Edit `services/wide-table-reconciler.service.ts`.
- Edit `apps/api/drizzle/0175_wide-table-live-rows-only.sql` (unreleased; the journal and snapshot don't change).
- Edit `apps/web/src/utils/record-field-serialization.util.ts`, `packages/core/src/content/troubleshooting.util.ts`, `release-notes/unreleased/1470-spatial-join-barrier-index.md`.
- Tests: the suites in spec TDD → Finite geometries, plus the web and core unit tests.

**Steps**
1. **Tests (spec Unit ≈ 5; Integration finite geometries ≈ 9).** Run; they fail.
2. **Implement**: the helper, then the `CHECK` paths, then migration step 5, then the copy. Green.
3. Lint and type-check in `apps/api`, `apps/web` and `packages/core`. Run `npm run lint:migrations` and `npm run lint:unused` from the root.

**Done when:**
- every geometry column a reconcile or the migration touches carries its `_finite` `CHECK`;
- inserting infinity or NaN fails `23514`;
- a transform writing such a shape writes nothing.

**Risk:**
- A fixture that stores a non-finite shape now fails. Fix the fixture.
- The `ensureTable` blanking `UPDATE` scans a table once, and only when its `CHECK` is missing: after deploy, a table an older task created.

---

## Slice 8 — Boot check and lifting in every caller-SQL session

**What it delivers:** the check and its only consumer land together, so no commit leaves an unused export (each slice passes `lint:unused` alone).
- `SpatialPredicateCheckService` and the shared `SPATIAL_SHAPE_CORPUS`, with `void SpatialPredicateCheckService.checkAtBoot()` in `index.ts` beside the reader-role check.
- `barriersSafeToLift` replaces `viewSafeWithoutBarrier` and allows the join form only while `joinsAllowed()` is true.
- `OpenSqlSessionOptions.liftBarriersOf` replaces `liftBarrierOf`, and `openSqlSession` resets each view's barrier.
- The callers: `runSqlQuery` (lifts nothing when `params.view` is set), `explainSqlQuery` (same lift as the run), tiles (`{ geometryColumn: "geom" }`) and both dissolve sessions.
- `SessionViewBuild.barrierViewColumns` becomes `viewColumns` (every curated view) and `barrierViews`, so a join of a filtered and an unfiltered view parses.
- Both dissolve band queries read the pipeline `WITH src AS MATERIALIZED (…)`, so their own conditions never reach a lifted view. Tile wrappers stay as they are (spec Surface → Session views).

**Files**
- New `services/spatial-predicate-check.service.ts` and `constants/spatial-shape-corpus.constants.ts`.
- Edit `src/index.ts`, `services/portal-sql.service.ts`, `services/portal-map-tile.service.ts:1281`, and `queues/processors/dissolve-precompute.processor.ts:284`, `:308`.
- New tests `__tests__/services/spatial-predicate-check.service.test.ts` and `__integration__/services/spatial-predicate-corpus.integration.test.ts`.

**Steps**
1. **Tests (spec Unit boot check ≈ 6, map tile ≈ 4; Integration corpus ≈ 6, view-session cases 2, 4 and 5, dissolve ≈ 1).**
   - Boot check unit: the version compare; a query error gives `ok: false` and never throws; `joinsAllowed()` is false before the probe.
   - Corpus integration: each predicate × every corpus pair returns without error on CI's GEOS, and the probe passes there. A shape with an infinite or a NaN coordinate can't be inserted into a wide table (`23514`); the corpus holds none.
   - View-session integration:
     - a filtered-view `ST_Intersects` join returns only rows visible on both sides;
     - with `SpatialPredicateCheckService.resetForTests()`, the join lifts nothing;
     - `explainSqlQuery` and `runSqlQuery` lift the same views;
     - a `params.view` re-read lifts nothing.
   - `portal-map-tile.service.test.ts`: `liftBarriersOf` is passed.
   - The dissolve integration suite: a filtered-view dissolve still builds, and its band queries read the pipeline materialized.
   - View-session integration also: a join of a filtered and an unfiltered view lifts the filtered one.

   Run; they fail.
2. **Implement** the check first, then the lift and its four callers. Green.
3. Lint, type-check, and `npm run lint:unused` (needs a build).

**Done when:**
- every `openSqlSession` caller that runs caller SQL passes `liftBarriersOf`;
- `liftBarrierOf` and `viewSafeWithoutBarrier` are gone;
- the boot log shows `portal-sql.spatial-join-lift-ok` locally.

**Risk:**
- A server wrapper that adds a condition on a row would make a lift unsafe. Only the four wrappers the spec names run in a lifted session, and a test pins `params.view`.
- This is the largest slice; the check and its consumer can't be split without an unused export.

---

## Slice 9 — Docs, prompt and measurement

**Files**
- Edit `docs/DEPLOYMENT_SECURITY_REVIEW.md` `:97`, `:158`, behaviour-only:
  - session views read live rows only;
  - a view with a filter is a barrier;
  - the join-form exception, enabled after the boot check;
  - confirm `portal-sql.spatial-join-lift-ok` after deploy.
- Edit `apps/api/README.md:641`: the cascade note now that soft delete deletes the wide row.
- Edit `src/prompts/system.prompt.ts:1390`: the uncast geometry predicates are the index-served shapes, and a `::geography` distance doesn't use the index.

**Steps**
1. **Tests.** Update any `system.prompt` pinning test for the line. The permission-copy and doc-pointer guards must stay green (`npm run lint:doc-pointers` from the repo root). Run.
2. **Edit** the docs and the prompt. Green.
3. **Measure** at 1M × 1K, as in the spec's Acceptance, on a scratch schema: before (#1469's tip) and after. Put the table in the PR body; don't commit it, and assert nothing in the suites.

**Done when:** every Acceptance criterion except the app-dev and prod log lines is checked. Those lines are smoke steps.

**Measured (2026-12-29).** Scratch schema on the slot-1 dev database: Postgres 17.10, PostGIS 3.5.4, GEOS 3.14.1. Points spread uniformly over a 10° square, 1K zones tiling it, 1% of rows deleted, filters hiding about half. Each session shape is rebuilt as views over the same tables: before #1469, with #1469, and this branch (a live-rows table, unfiltered views with no condition, filtered views lifted where the statement allows). One warm-up, then the median of 5 `EXPLAIN ANALYZE` execution times, no parallel workers, a 30 s limit per run. Milliseconds:

| Query | 1M × 1K: before #1469 | with #1469 | branch | 100K × 1K: before #1469 | with #1469 | branch |
|---|---|---|---|---|---|---|
| `ST_Intersects` join, unfiltered | 1,152 | > 30 s (5 of 5 stopped) | 843 | 71 | 10,182 | 58 |
| `ST_Intersects` join, both filtered | 29,260¹ | 25,356¹ | 364 | 2,597 | 2,573 | 21 |
| `ILIKE '%abc1%'`, unfiltered | 1.32 | 357 | 1.37 | 0.08 | 34 | 0.07 |
| `ST_DWithin` around one point, unfiltered | 0.12 | 207 | 0.04 | 0.04 | 55 | 0.02 |
| Tile, SQL that can fail on a row, unfiltered | 0.07 | 150 | 0.04 | 0.03 | 14 | 0.01 |
| Tile over a view whose SQL filter can fail on a row | 0.06 | 148 | 0.04 | 0.03 | 14 | 0.01 |

The unfiltered 1M join is within 1.5× of before #1469 (0.73×), the filtered one is under 1.5 s, and the other four are within 2×, so the three timing criteria hold.

¹ Median of the runs that finished: 2 of these two cells' 10 runs reached the 30 s limit. Before #1469 and with it the filtered join runs the same views, so those two columns differ only by noise on a shared server.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | Delete instead of tombstone; release note | repository + caller suites |
| 2 | No `deleted` column or predicates; legacy heal | reconciler + bulk transform suites |
| 3 | Org `CHECK` in `ensureTable` | reconciler suite |
| 4 | Migration (number from main) | migration suite, `lint:migrations` |
| 5 | Guard-free, barrier-free unfiltered and `__src` views | view-session suite |
| 6 | `rowSafeStatement` join grammar | parse unit suite |
| 7 | Finite geometries: `_finite` `CHECK`, web check, copy, migration step 5 | geometry, reconciler, transform, migration, web and core suites, `lint:migrations`, `lint:unused` |
| 8 | Boot check + corpus + `barriersSafeToLift` in four callers | check unit, corpus, view-session, tile, dissolve suites, `lint:unused` |
| 9 | Security review, README, prompt; measurement in PR | guards, Acceptance table |

## Cross-slice notes

- **Migration numbering:** see slice 4. Re-check before the PR leaves draft if #1459 merges first.
- **Migration renumber at rebase (decided 2026-12-29):** #1458 takes `0174` and #1459 `0175`, and both merge first. At rebase this branch's `0175_wide-table-live-rows-only` takes the next free number (`0176` today), and its journal `when` moves past theirs.
- **#1469 base:** this branch carries #1469's unmerged commits. After #1469 merges to main, rebase onto main before the PR opens; #1469 squashes, so expect to drop its commits.
- **Confidentiality** until #1469 ships: comments, test names, commit messages and the PR describe barriers in behaviour terms only.
- **Dissolves rebuild once:** the DDL change re-hashes every scope (`resolveScopeHash`). Expected; nothing to migrate.
- **Smoke** (`/smoke` after review) carries the app-dev and prod GEOS log steps and a filtered-view spatial join walk on app-dev.

## Next step

Implementation starts on this branch with slice 1, tests first, one commit per slice, now that discovery, spec and plan are confirmed. After slice 9, `/maid` cleans up the branch, then `/code-review`.
