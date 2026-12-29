# Run a curated view's filter before the caller's conditions — Condensed design (#1419)

**Issue:** [EnterpriseBT/portal-ai#1419](https://github.com/EnterpriseBT/portal-ai/issues/1419) · Bug (security) · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Postgres may run a cheap condition from the caller's SQL before a curated view's own filter. If that condition can fail (`1/n`, a cast), an error reveals something about a row the view hides, one yes/no at a time. The fix is `security_barrier` on filtered session views, so the view's filter always runs first. `apps/api` only, no migration.

## Current shape

| Piece | Location (`apps/api/src/`) | Note |
|---|---|---|
| `pushTempView` | `services/portal-sql.service.ts:335`, used for views at `:1999` | **Not in the ticket.** Builds every view with a form-built filter, or no filter, in agent SQL sessions |
| `buildGuardedViewStatements` | same file `:630` | Views with a SQL filter, and composed views (#1389) |
| `buildTableViewStatements` | same file `:594` | Single-view reads with a form-built filter; also the empty fallback |
| `buildSingleViewSession` | same file `:2309` | Records page, identity lookup, authoring previews |
| `runSessionViewTile` | `services/portal-map-tile.service.ts` | Map tiles: the server adds `src.geom && box` around the pipeline's SQL |
| Dissolve precompute | `queues/processors/dissolve-precompute.processor.ts:308` | Reads every row whatever we do |
| `resolveScopeHash` | `services/portal-sql.service.ts:700` | Hashes the view DDL, and addresses stored dissolves |

## Measured

Throwaway Postgres 17 database, synthetic rows, median time. "Barrier" is the ticket's fix applied everywhere.

| Read of a filtered view | Now | Barrier |
|---|---|---|
| Aggregate or number filter, 1M rows | 38–56 ms | 35–57 ms |
| Records page: search, 1M rows | 0.5 ms | 40–97 ms |
| Records page: by creation time, 1M rows | 0.1–0.8 ms | 66–137 ms |
| One map tile, 400K rows, no parallel workers | 0–17 ms | 101–128 ms |
| **Ten map tiles at once, 400K rows** | **1 ms** | **975 ms** |

Postgres runs only "leakproof" conditions ahead of a barrier. `&&`, `ILIKE` and `numeric` comparisons aren't leakproof, so the spatial and text-search indexes go unused. Marking them leakproof needs a superuser, which RDS doesn't give.

## Decision 1 — which views get the barrier

**Every filtered view in a session that runs a caller's SQL**: agent SQL, pins, map tiles and dissolves. That covers `pushTempView` and `buildGuardedViewStatements`.

- **The `_meta_*` views do too** (added in slice 1). They read tables that hold every organization's rows. Postgres checks the organization first today, but only because of how it orders conditions by cost.
- **Unfiltered views don't.** Their only guard is the organization and soft-delete check. All of the table's rows belong to that organization. A soft-deleted row can still be reached: the text index includes deleted rows, so a search ending in `\` can fail on one. A view's own SQL filter can too, because the soft-delete check under it has no barrier. A barrier would cost these views their text and spatial indexes, so that is #1469.
- **Single-view reads don't.** The caller supplies values there, never SQL. The server writes the conditions from a fixed set (comparisons, `IN`, escaped `ILIKE`, `@>`, keyset) that can't fail on a row. A test pins that for every operator.
- **Two filters get two barriers** (added after code review). When a pinned view is layered over the reader's own view, the reader's filter runs first in its own view. Inside one `WHERE`, the pinned view's filter could fail on a row the reader's view hides. This applies only when the pinned filter is SQL and the reader's view has a filter; otherwise nothing can leak, and a second barrier would cost an index for nothing.
- **Accepted cost: spatial joins.** `ST_Intersects` between two filtered views can't use the spatial index: 100,000 points against 1,000 zones went from 10 ms to 1,985 ms, and a radius search from 0.6 ms to 8 ms. #1470 covers it.

## Decision 2 — map tiles

- **A. Barrier on every tile.** Simplest, but filtered maps slow down in proportion to their rows.
- **B. No barrier on tiles.** Leaves the leak open: a person can have the assistant write any map query.
- **C. Barrier by default, lifted when the map's SQL can't fail on a row.**

**Decision: C.** Most maps should be a plain column list, which is safe. A new `rowSafeSelect` reads the parsed SQL and passes only this shape: one `SELECT` from one view, or from a subquery of this same shape (the map tool wraps its SQL in one); bare columns or `*`, optionally renamed; and an optional `WHERE` of `=`, `<>`, `<`, `<=`, `>`, `>=`, `IN`, `BETWEEN` and `IS NULL` on bare columns and constants, joined by `AND`, `OR` and `NOT`. Anything else keeps the barrier: functions, casts, arithmetic, joins, other subqueries, and `LIKE` (a pattern ending in `\` fails only on some rows; checked).

Two rules were added while building it, because PostGIS turns text into a shape without being asked, and that fails on text that isn't one. A column may be compared only with constants, never with another column. And `geom` must be a real geometry column: with a text column, the server's own box check failed on a hidden row and quoted the start of its value. Latitude/longitude maps keep the barrier, since their point is computed.

The view is always created with the barrier. For a passing tile, `openSqlSession` then runs `ALTER VIEW … RESET (security_barrier)` before switching role; checked, the spatial index is used again. If the check is skipped or unsure, the barrier stays.

## Plan — 2 slices

**Slice 1: the barrier**
- Edit `services/portal-sql.service.ts`: `security_barrier = true` for filtered views in `buildViewsForSession`, and in `buildGuardedViewStatements` unless a single-view read turns it off.
- Tests, `portal-sql-view-session.integration.test.ts`: for a form-built, a SQL and a composed filter, `1/n` and a cast that fail only on a hidden row return the visible rows. Single-view reads: no operator errors on a hidden row.

**Slice 2: map tiles and docs**
- Edit `services/portal-sql-parse.util.ts` (`rowSafeSelect`), `openSqlSession` (an option to lift the barrier) and `portal-map-tile.service.ts` (pass it).
- Tests: a unit table of passing and refused SQL; map-tile integration tests that a plain map lifts the barrier, a map with `1/n` doesn't, and neither shows a hidden row.
- Docs: the "Agent SQL boundary" rows in `docs/DEPLOYMENT_SECURITY_REVIEW.md`, and `release-notes/unreleased/1419-view-filter-barrier.md` (`kind: fix`).
- Repeat the measurements on the real code and record them in the PR. No timings in the suites.

**Measured on the finished code** (300K points, half hidden, zoom 10, medians of two runs): one tile 28–34 ms with the barrier lifted, 58–62 ms with it kept; ten tiles at once 140–163 ms and 216–262 ms. The gap grows with the number of rows.

## Smoke (against your dev stack)

Use a view whose filter hides a row where a number column is 0, on a station that has only that view.

1. [ ] Ask the assistant to run `SELECT count(*) FROM <view> WHERE 1/<number> > 0`. It returns a count, not a "division by zero" refusal.
2. [ ] Do the same with an advanced (SQL) filter on the view. Same result.
3. [ ] Open the view's records page: search, sort by created, and go to the last page. Rows and totals match what they were before.
4. [ ] Open a pinned map over a filtered view, pan and zoom. Tiles load, and no hidden shape appears.
5. [ ] Open a pinned map with merged areas (dissolve) over a filtered view. It draws.

## Out of scope

- Timing: a caller can still learn a little from how long a query takes. Postgres documents this limit of barriers.
- Making more map queries eligible for Decision 2. The list can grow if a real map proves slow.
- After the deploy, stored dissolves for filtered maps are rebuilt once, because the view DDL is part of their address. Until then those maps draw unmerged shapes.
