# Station views in a stable order — Condensed design (#1215)

**Issue:** [EnterpriseBT/portal-ai#1215](https://github.com/EnterpriseBT/portal-ai/issues/1215) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A station's attached views have no defined order. `StationViewsRepository.findByStationId` and `findByStationIds` call `findMany(…, {}, client)`, and `base.repository.findMany` adds an `ORDER BY` only when given `orderBy`. Postgres may therefore return them in any order, and the order can change between reads. That reaches the station page's view list, the station list (#1036), and the entities a portal session is scoped to. #1211 (PR #1214) fixed the same shape for toolpacks. This changes `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Single-station read | `apps/api/src/db/repositories/station-views.repository.ts:27-32` | `findMany(eq(stationId), {}, client)`, unordered |
| Multi-station read | `station-views.repository.ts:35-44` | the same with `inArray`, unordered |
| No default order | `apps/api/src/db/repositories/base.repository.ts:188` | `orderBy` applied only when passed |
| Order-sensitive callers | `services/station-attachment.service.ts:501` (the list's grouped views), `:632` (the station's views include); `utils/resolve-capabilities.util.ts:182` (the session's entity scope) | these show or derive from the list |
| Set-only callers | `station-attachment.service.ts:208, 407`; `services/curated-view.service.ts:465` | build a `Set` or a filter; order doesn't matter |
| Table | `apps/api/src/db/schema/station-views.table.ts:14-35` | `baseColumns` (`id`, `created`, …), `station_id`, `curated_view_id`; unique live `(station_id, curated_view_id)` |
| The toolpack precedent | `station-toolpacks.repository.ts` `PACK_ORDER` (#1211) | `created`, a kind key, the ref, `id` |

## Decision — one total order for both reads

The same approach as #1211:
- order by `created` (oldest attachment first), then `curated_view_id`, then `id`;
- `findByStationIds` orders by `station_id` first.

A live `(station_id, curated_view_id)` is unique, so `created, curated_view_id` is already total for one station; `id` keeps it total if a soft-deleted row is ever read. There's no migration, and attaching is unchanged. Request order would need a position column, which is out of proportion here, as it was for #1211.

## Plan — 1 slice

**Files**
- Edit: `apps/api/src/db/repositories/station-views.repository.ts`: a module-level `VIEW_ORDER` below the imports; both reads pass it (`findMany`'s `orderBy`, or a direct `select … orderBy`, whichever keeps `findMany`'s soft-delete filter).
- New: `release-notes/unreleased/1215-station-view-order.md` (`kind: fix`: "A station's views are always listed in the same order.").

**Tests** (`cd apps/api && npm run test:integration -- --testPathPattern='station-attachments.router'`):
- `apps/api/src/__tests__/__integration__/routes/station-attachments.router.integration.test.ts`, a new describe "station view order (#1215)", using the file's `insertStation`/`insertView` helpers:
  - three attachments sharing one `created`, inserted scrambled: `findByStationId` returns them by `curated_view_id`, the same on 3 reads;
  - two stations interleaved: `findByStationIds` gives each station's rows in that order, as one unbroken run per station (no JS sort; Postgres collation);
  - an earlier attachment comes before a later one (oldest first).

## Smoke (manual, against your dev stack)

1. On a station, attach three curated views in one save (Station → Edit → Views). Reload the station page 5 times. Expected: the Views list keeps one order.
2. Open Stations: that station's views appear in the same order as on its page.
3. **CI.** The merge's Integration Tests are green. — backend

## Out of scope

- `station_instances` (`station-instances.repository.ts:28`): a station's direct connectors, with the same kind of read. It isn't part of this issue; a ticket of its own if a flake shows up.
- Request order (the order the user picked views in): it would need a position column.
