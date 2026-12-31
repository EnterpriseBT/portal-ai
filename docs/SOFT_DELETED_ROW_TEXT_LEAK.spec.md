# A text condition can reveal a soft-deleted row — Spec

**Issue:** [EnterpriseBT/portal-ai#1469](https://github.com/EnterpriseBT/portal-ai/issues/1469) · Bug · **Discovery:** `docs/SOFT_DELETED_ROW_TEXT_LEAK.discovery.md`

This spec pins the session-view DDL that keeps a soft-deleted wide row out of reach of any condition the caller or a filter's author wrote: the org and soft-delete guard always runs first. It touches `apps/api` only (view DDL and the row-safe allow-list). **No migration, no index change.**

## Key decisions (flag for review)

1. **Every curated session view that runs caller SQL is a `security_barrier`**, filtered or not (discovery D1 B, confirmed 2026-12-29). Postgres then runs the guard before any non-leakproof condition.
2. **A SQL filter's `__src_<n>` source view is a barrier unless every condition in the stored filter is row-safe** (D2 A). This applies in every session that builds one, the records page included, because the filter is author-written text whichever session reads it.
3. **Well-formed `LIKE`/`ILIKE` joins the row-safe allow-list:** a row-safe text column against a string constant whose trailing run of backslashes has even length. On Postgres 17.10, none of the 1,332 well-formed patterns of up to four characters over `a A % _ \ é` failed on any of 258 texts, case-sensitive or not. 168 of the 222 patterns with a trailing escape failed on some text case-sensitively, and 188 did with `ILIKE`.
4. **Every barrier'd curated view enters `barrierViewColumns`**, so a row-safe map tile lifts the curated view's barrier as today (D3).
5. **The records page, identity lookup and previews (`buildSingleViewSession`) keep no barrier on the curated view.** Their conditions are server-written and escaped. Only the `__src` rule (2) reaches them.
6. **Accepted cost** (confirmed 2026-12-29). Accepted until #1470 lands:
   - non-leakproof caller conditions on unfiltered views lose their index;
   - spatial joins between unfiltered views slow down (#1470);
   - a non-row-safe SQL filter (`ST_DWithin`, `~`) loses its index, in tiles too, because lifting never touches `__src`.

   The fallback (partial indexes plus a `LIKE` deny-list) is taken only if a design partner nears the 30 s limit.
7. **Public wording stays behaviour-only until the fix ships**: docs, comments, test names and commit messages say what changes, not how the gap worked.

## Scope

### In scope

- `buildViewsForSession`: barrier and `barrierViewColumns` for unfiltered views.
- `buildGuardedViewStatements`: a `sourceBarrier` option. `buildGuardedView` / `buildComposedGuardedView` compute it.
- `portal-sql-parse.util.ts`: `LIKE`/`ILIKE` in `isRowSafeCondition`, and a new `isRowSafeFilterSql`.
- Tests (unit + integration), a measurement step, `docs/DEPLOYMENT_SECURITY_REVIEW.md`, the release note.

### Out of scope

- Partial or rebuilt indexes, and any change to the search-index sweep, the reconciler or the migrations (decided: none).
- #1470's spatial-join fix, and lifting barriers for general agent SQL (`liftBarrierOf` stays tile-only).
- Wide rows left live by a failed best-effort mark (`markDeletedFromRecordsBestEffort`).
- Timing and row-estimate side channels through leakproof operators.

## Surface

### `isRowSafeCondition` — `apps/api/src/services/portal-sql-parse.util.ts:552`

Add one accepted shape. Everything else is unchanged.

| AST | Accepted when |
|---|---|
| `A_Expr` kind `AEXPR_LIKE` / `AEXPR_ILIKE`, or `AEXPR_OP`; `name` one of `~~` `!~~` `~~*` `!~~*` | `lexpr` is a `rowSafeColumn` of type `text`, **and** `rexpr` is an `A_Const` with a string `sval` for which `isWellFormedLikePattern` holds |

```ts
/** #1469: a LIKE pattern that can't fail on any text: its trailing run of
 *  backslashes (LIKE's default escape) has even length. */
export function isWellFormedLikePattern(pattern: string): boolean;
```

The new shape refuses:
- the pattern on the left (`'abc' LIKE col`);
- a non-constant or cast pattern (`TypeCast`, `ColumnRef`, `FuncCall`);
- an `ESCAPE` clause, which parses as `pg_catalog.like_escape`;
- a non-text column;
- `SIMILAR TO` and the regex operators.

`rowSafeSelect`'s signature and its `RowSafeSelect` result are unchanged, so tiles pick the rule up through `viewSafeWithoutBarrier` (`portal-sql.service.ts:544`).

### `isRowSafeFilterSql` — new, same file

```ts
/** #1469: true when a stored SQL filter fragment (column keys, unrendered)
 *  is one condition that can't fail on any row: every leaf passes
 *  isRowSafeCondition over `columns` (key → Postgres type). False for
 *  anything else, including a fragment that doesn't parse. Never throws. */
export function isRowSafeFilterSql(
  fragment: string,
  columns: ViewColumnTypes
): boolean;
```

It parses with `parsePortalSqlExpression(fragment, "where")` and checks the fragment's own conjunct (not the `TRUE` sentinel) against a scope whose unqualified names resolve through `columns`.

### `buildGuardedViewStatements` — `apps/api/src/services/portal-sql.service.ts:677`

New argument:

```ts
  /** #1469: create the source view WITH (security_barrier = true), so the
   *  org + soft-delete guard runs before the filter. Default true; false
   *  only when every filter rendered over the source is row-safe. */
  sourceBarrier?: boolean;
```

The source statement becomes `CREATE TEMP VIEW <source>` + (`sourceBarrier !== false` ? ` WITH (security_barrier = true)` : ``) + ` AS …`. The base view (`base`), the curated view, `fallback` and `sourceGrants` are unchanged. A barrier view that isn't `security_invoker` still runs with its owner's privileges, so the reader's column grants on `__src` behave as today.

### `buildGuardedView` — `portal-sql.service.ts:2525`

It passes `sourceBarrier: !isRowSafeFilterSql(view.filterSql!, typesByKey)`, where `typesByKey` maps `stmt.columns`' `normalizedKey` to its `pgType`. The broken-filter fallback (`renderedWhere: "FALSE"`) passes `sourceBarrier: false`, since nothing can fail. The existing `barrier` option (curated view, false for single-view sessions) is unrelated and unchanged.

### `buildComposedGuardedView` — `portal-sql.service.ts:2582`

`sourceBarrier` is true when either `view.filterSql` or `base.filterSql` is non-null and not `isRowSafeFilterSql`. A form-built `FilterGroup` counts as row-safe (confirmed 2026-12-29), relying on #1468's operator test. The fallback passes false.

### `buildViewsForSession` — `portal-sql.service.ts:2090-2101`

The unfiltered branch calls `pushTempView(…, { barrier: true })` unconditionally. It also sets `barrierViewColumns.set(view.key, columnTypes(columns))` for every view the loop emits. The comment naming #1469 is replaced by one stating why: the guard hides soft-deleted rows, and a barrier keeps a caller's condition off them.

### Unchanged on purpose

- `buildSingleViewSession` (`:2415`) and `buildTableViewStatements` (`:641`).
- `liftBarrierOf` (`:851`): lifts the curated view only, never `__src`.
- `_meta_*`, which are already barrier'd.

`resolveScopeHash` (`:766`) changes for every station, so stored dissolves rebuild once after deploy, as with #1468.

## Migration

None. Every change is per-session temp-view DDL. If implementation finds it needs one, stop and flag it: #1459 holds the next migration slot.

## Seed

None.

## TDD test plan

Run from `apps/api`: `npm run test:unit -- --testPathPattern <file>` and `npm run test:integration -- --testPathPattern <file>`. Run only the touched files, never the full suites locally.

### Unit — `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts`

- `isWellFormedLikePattern`: `''`, `'a'`, `'a\\\\'` (even) → true; `'\\'`, `'a\\'`, `'a\\\\\\'` (odd) → false. (6)
- `rowSafeSelect` accepts `name LIKE 'a%'`, `NOT LIKE`, `ILIKE`, `NOT ILIKE`, `~~*`, and LIKE inside `AND`/`OR`. (6)
- It refuses:
  - a trailing escape;
  - `ESCAPE '!'`;
  - the pattern on the left;
  - a column pattern;
  - a `::text`-cast pattern;
  - LIKE on a `numeric` column;
  - `SIMILAR TO`;
  - `~`.

  (8)
- `isRowSafeFilterSql`: `name = 'x' OR name ILIKE '%a%'` → true. `ST_DWithin(geom, …)`, `amount / 2 > 1`, `name ILIKE 'a\\'`, an unknown key and an unparseable fragment → false. (6)

### Integration — `apps/api/src/__tests__/__integration__/services/portal-sql-parse-like.integration.test.ts` (new)

- **The D2 pin.** Exhaustively generate every pattern of up to four characters over `a A % _ \ é`, and texts of up to three characters plus `''` and a long mixed one. Evaluate `t LIKE p` and `t ILIKE p` per pair through a `pg_temp` plpgsql helper that returns whether it raised. Assert:
  - every pattern that `isWellFormedLikePattern` accepts never raises;
  - every pattern it refuses raises on the text that matches its prefix literally, followed by `x`. To build that text, drop the trailing `\`, then `%` → nothing, `_` → `a`, `\c` → `c` (for example, `a_\` → `aax`).

  So the classifier and Postgres agree in both directions. (2)

### Integration — `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts`

New `describe("a soft-deleted row never affects a caller's query (#1469)")`. Setup: deleted wide rows sharing a text value, the live rows, then `ANALYZE` of the wide table. Every case fails on main unless marked a pin.
- An unfiltered view, with a caller's text condition that fails on that value: no error, only live rows. Once with the table as built, and once with a different table setup (the column's text index dropped). (2)
- The same condition through `runSqlQuery`, so the session as built end to end is covered. (1)
- A SQL filter whose condition fails on that value, read through the agent session and through the records page (`buildSingleViewSession`): no error, no rows. (2)
- A row-safe SQL filter (`name ILIKE '%near%'`): its `__src` DDL has no `security_barrier`, and in `EXPLAIN` of a read its condition sits on the wide table's own scan, where its text index can serve it. This is a structural check, not a choice of index. (1)
- A non-row-safe SQL filter (`amount / 1 > 0`): `__src` DDL has `security_barrier = true`. (1)
- A composed pin over a base whose SQL filter is non-row-safe: `__src` has a barrier. (1)
- Update the existing "puts a barrier on every filtered view …" case (`:690`): the unfiltered `parcels_view` now contains `security_barrier = true`. (edit)
- Map tiles: a row-safe tile over an **unfiltered** view lifts its barrier (`liftedAt >= 0`, before `roleAt`), and so does a tile with a well-formed `ILIKE` in its pipeline. (2)
- The records page search, whose term matches deleted records, returns no error and no deleted rows (pins Key decision 5; passes before the change too). (1)

**Totals ≈ 39 cases** (26 unit, 2 LIKE pin, 11 session; one existing case edited).

## Measurement (before merge; numbers go in the PR, nothing asserted in suites)

Use a scratch Postgres 17 database or local temp tables, with the exact session DDL from `main` and from the branch. Median of 5 runs:

| Read | Size |
|---|---|
| Caller `ILIKE '%term%'` on an unfiltered view | 1M rows, one text column with a trigram index |
| `ST_Intersects` join between two unfiltered views | 100K points × 1K zones |
| `ST_DWithin` around one point on an unfiltered view | 100K points |
| A view with a SQL filter `name ILIKE '%a%'` (row-safe: expect no change) | 1M rows |
| A view with a SQL filter `ST_DWithin(geom, <point>, d)` keeping about half the rows: a plain read, and one tile and ten concurrent tiles at z10 | 300K points |
| One tile and ten concurrent tiles over an unfiltered view | 300K points |

If any read approaches the 30 s statement limit at a design partner's size, stop and raise the fallback (Key decision 6).

## Acceptance criteria

- [ ] A caller's text condition that can fail on a value, over a view whose only hidden rows are soft-deleted, returns the live result with no error.
- [ ] A stored SQL filter whose condition could fail on a soft-deleted row neither errors for readers nor tells its author anything, in the agent session and on the records page.
- [ ] A row-safe SQL filter (comparisons, well-formed `LIKE`/`ILIKE`) still runs where its trigram index can serve it.
- [ ] Map tiles over unfiltered views still lift the barrier and use the spatial index.
- [ ] Measurements recorded in the PR; none near 30 s at the measured sizes.
- [ ] No new migration; `docs/DEPLOYMENT_SECURITY_REVIEW.md` and the release note updated.

## Risks & rollback

- **Fail-closed.** A barrier can only remove index use, never widen rows. A wrong `isRowSafeFilterSql` verdict of *false* costs an index. A wrong *true* would reopen the filter-author path only: the pin test guards `LIKE`, and every other leaf reuses #1468's allow-list.
- **Performance regression** on unfiltered-view spatial joins and on non-row-safe SQL filters. Detected by the measurement step, then by slow-query logs and 30 s timeouts (`PORTAL_SQL_*` timeout refusals). Rollback is reverting the PR: no data or schema to undo. The cost is one more dissolve rebuild.
- **Dissolve rebuild** after deploy: maps over unfiltered views draw unmerged shapes until the precompute re-runs, as after #1468.

## Docs and release note

- `docs/DEPLOYMENT_SECURITY_REVIEW.md:97`: "A filtered view is a `security_barrier`" becomes "Every curated view in a caller's session is a `security_barrier`, so its filter and its soft-delete guard run before the caller's conditions (#1419, #1469)".
- `docs/DEPLOYMENT_SECURITY_REVIEW.md:158`:
  - "A session view with a row filter, and each `_meta_*` view" becomes "Every curated session view, and each `_meta_*` view".
  - Add: the source view under a SQL filter is a barrier unless the filter can't fail on a row.
  - Remove "and a soft-deleted row, which … (#1469)" from "Not covered".
  - The exceptions sentence also names well-formed `LIKE`.
- `release-notes/unreleased/1469-soft-deleted-row-text-leak.md`:

  ```md
  ---
  kind: fix
  ---
  A search or filter on a view no longer fails because of a record that was deleted.
  ```

## Files touched

- Edit: `apps/api/src/services/portal-sql-parse.util.ts`, `apps/api/src/services/portal-sql.service.ts`
- Edit: `apps/api/src/__tests__/services/portal-sql-parse.util.test.ts`, `apps/api/src/__tests__/__integration__/services/portal-sql-view-session.integration.test.ts`
- New: `apps/api/src/__tests__/__integration__/services/portal-sql-parse-like.integration.test.ts`
- Edit: `docs/DEPLOYMENT_SECURITY_REVIEW.md`
- New: `release-notes/unreleased/1469-soft-deleted-row-text-leak.md`

## Next step

`docs/SOFT_DELETED_ROW_TEXT_LEAK.plan.md` sequences four slices on this branch:
1. `isWellFormedLikePattern`, `LIKE` in `isRowSafeCondition`, and the exhaustive pin test.
2. The failing tests for the unfiltered view, then the barrier and `barrierViewColumns` change, with the existing DDL assertion and the tile cases.
3. `isRowSafeFilterSql` and `sourceBarrier` across the guarded builders, with the SQL-filter and records-page tests.
4. The measurement, the security-review doc and the release note.
