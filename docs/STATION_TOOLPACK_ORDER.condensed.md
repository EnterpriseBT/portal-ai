# Station toolpacks in a stable order — Condensed design (#1211)

**Issue:** [EnterpriseBT/portal-ai#1211](https://github.com/EnterpriseBT/portal-ai/issues/1211) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A station's packs come back in an order that can change between reads. `findByStationId` orders by `created, id`. Packs attached in one request are inserted in one loop, so they can share `created`, and the tie falls to a random UUID. `findByStationIds`, which feeds the station list, has no `ORDER BY` at all. The integration test `station-attachments.router.integration.test.ts` › "a member who can read the station gets its custom pack's name" therefore flakes (it failed once on PR #1210). #1045 gave the single-station read an order precisely so the system prompt lists packs the same way every turn. This changes `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Single-station read | `apps/api/src/db/repositories/station-toolpacks.repository.ts:53-74` | `orderBy(created, id)`: ties on `created` fall to a random `id` |
| Multi-station read | `station-toolpacks.repository.ts:293-306` | no `ORDER BY` |
| Its caller | `apps/api/src/services/station-query.service.ts:111-125` | groups rows into refs per station for the list; `StationToolpackNamesService.forStations` keeps that order |
| Attach (writes) | `station-toolpacks.repository.ts:86` (`replaceForStation`), `:178` (`applyChanges`) | one loop inserts built-ins, then custom packs, each row stamped with `created` at creation |
| Single-station readers | `routes/station.router.ts:592, 1012, 1065`; `services/entitlement.service.ts:212` | the station GET, its pack edits, entitlement checks |
| Existing order test | `apps/api/src/__tests__/__integration__/db/repositories/station-toolpacks.repository.integration.test.ts:167` | "returns rows oldest first, whatever order they were inserted in": distinct `created` only |

## Decision — one total order for both reads

- **A. Store a position column.** This would preserve request order exactly, but it needs a migration and a backfill, and changes the write path. That's out of proportion for a stable-order bug.
- **B. A deterministic tiebreak in SQL.** Order by `created`, then built-ins before custom packs (`builtin_slug IS NULL`), then the ref (`coalesce(builtin_slug, organization_toolpack_id)`), then `id`.

**Chosen: B.** One order expression is shared by both queries, and `findByStationIds` orders by `station_id` first. Oldest-first (#1045) is unchanged. Within one attach, built-ins come first (as the attach writes them) and then sort by slug and id, so the order no longer depends on a random UUID. No migration.

## Plan — 1 slice

**Files**
- Edit: `apps/api/src/db/repositories/station-toolpacks.repository.ts`: a module-level `PACK_ORDER` constant used by both queries; `findByStationIds` gains `orderBy(stationId, …ORDER)`.
- New: `release-notes/unreleased/1211-station-toolpack-order.md` (`kind: fix`: "A station's tool packs are always listed in the same order.").

**Tests** (`cd apps/api && npm run test:integration -- --testPathPattern='station-toolpacks.repository|station-attachments.router'`):
- `station-toolpacks.repository.integration.test.ts`:
  - rows sharing a `created` come back built-ins first, then by ref, for `findByStationId` (insert a custom pack and two built-ins with one `created`, in a scrambled order);
  - the same order per station from `findByStationIds`, with two stations interleaved.
- `station-attachments.router.integration.test.ts`: the #1063 cases stay as written; they're now deterministic.

## Smoke (manual, against your dev stack)

1. **The station read.** On a station with a custom toolpack, edit it to attach two built-in packs and the custom pack in one save. Reload the station page 5 times. Expected: the Tool Packs list reads in the same order each time, built-ins first.
2. **The station list.** Open Stations: that station's pack names appear in the same order as on its page, across reloads.
3. **CI.** The merge's Integration Tests are green on the first run. — backend

## Out of scope

- Request order (the order the user picked packs in): that needs a position column.
- `station_views` and `station_instances`. `station-views.repository.ts:35` has the same unordered shape, but no flake is reported there; it's a separate ticket if wanted.
