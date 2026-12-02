# Deleting a station or pin removes its share grants — Condensed design (#1171)

**Issue:** [EnterpriseBT/portal-ai#1171](https://github.com/EnterpriseBT/portal-ai/issues/1171) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A share writes `permission_grants` rows on its object. Deleting a curated view hard-deletes them in its delete transaction. Deleting a station or a pin soft-deletes the object, but its grant rows stay, pointing at a deleted object, until the whole org is deleted.

They authorize nothing today, because every read skips deleted objects. But anything that reads grants without joining the object (an access report, an export, a future undelete) would see shares on objects that no longer exist, and the rows accumulate for the life of the org.

This change is `apps/api` only: two routes, one data migration and a guard test.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Shareable types | `packages/core/src/contracts/grant.contract.ts:17` | `station`, `pin`, `curated_view` |
| View delete (correct) | `apps/api/src/services/curated-view-delete.service.ts:83` | `permissionGrants.hardDeleteByResources(org, "curated_view", ids, tx)` in the delete transaction |
| Station delete | `apps/api/src/routes/station.router.ts:1152` | One transaction: portals, attachments, tool packs, tags (#1070) and favorites (#1072) go, under the station row lock. Grants don't. |
| Pin delete | `apps/api/src/routes/portal-results.router.ts:875` | One transaction: pin row, tags and favorites. Grants don't. |
| Batched grant delete | `apps/api/src/db/repositories/permission-grants.repository.ts:92` | `hardDeleteByResources(org, type, ids, client)` |
| Org delete | `apps/api/src/services/organization-delete.service.ts:283` | Deletes every grant in the org: the only path that clears them today |
| Earlier "outlived its station" fix | `apps/api/drizzle/0135_retire-deleted-station-toolpacks.sql` | #1064's pattern: route fix plus a migration for rows already left behind |

## Decision — hard-delete in the delete transaction, and clear the backlog by migration

1. **Hard-delete each station's or pin's grants inside its existing delete transaction**, with `hardDeleteByResources(organizationId, "<type>", [id], tx)`.
   - This matches the curated-view delete and the share path, which already hard-deletes on replace and revoke. There's no undelete, so soft-deleting the grants would only keep them around for nothing.
   - **A share racing a delete (code review).** A share now locks the object's row inside its own transaction (`GrantService.lockLiveObject`, `findByIdForUpdate`) and refuses with the object's 404 if the row is gone. Each delete writes that row before or with its grant sweep: the station delete locks it first, and the pin and view deletes update it. So a share either commits first, and the sweep removes its rows, or waits and finds the object deleted. Before this, a share that read the object before the delete committed could insert grants naming a deleted object.
   - **The org reset (code review, pre-existing).** It hard-deletes every station and pin but swept only curated-view grants. Its sweep now takes every `ShareResourceTypeSchema` type.
2. **Migration 0146 hard-deletes every live station or pin grant whose object isn't a live row of its org.**
   - It uses `NOT EXISTS` against `stations` / `portal_results`, so it also catches objects a reset removed outright, not only soft-deleted ones.
   - Like the routes' sweep, it skips grant rows that are already soft-deleted, and class-level grants (no `resource_id`).
   - A second run is a no-op. `lint:migrations` doesn't treat DML as destructive.
3. **A guard test**, `share-delete-grants.guard.test.ts`.
   - It names each delete path and the types whose grants it removes, with `hardDeleteByResource(s)`: the station route, the pin route and the curated-view delete. Every `ShareResourceTypeSchema` value must have a path.
   - It also checks that the reset sweeps every share type, and that the org delete removes every grant in the org.
   - A new shareable type, or a new path that deletes one, joins its table.

## Plan — 1 slice

**Files**

- Edit: `apps/api/src/routes/station.router.ts`: the grant delete in the transaction, and the `@openapi` description ("…its attachments and shares").
- Edit: `apps/api/src/routes/portal-results.router.ts`: likewise.
- Edit: `apps/api/src/services/grant.service.ts`: `lockLiveObject` in the share's transaction.
- Edit: `apps/api/src/services/reset.service.ts`: the grant sweep takes every share type.
- New: `apps/api/drizzle/0146_delete-orphaned-share-grants.sql`, plus `meta/_journal.json` and the snapshot via `npm run db:generate -- --name delete-orphaned-share-grants --custom`. The journal and snapshot are committed together with the SQL.
- New: `apps/api/src/__tests__/share-delete-grants.guard.test.ts`.
- New: `release-notes/unreleased/1171-delete-share-grants.md`, `kind: none`. No user sees the rows.

**Tests** (`cd apps/api && npm run test:integration -- --testPathPattern '<file>'` / `npm run test:unit -- --testPathPattern '<file>'`)

- `apps/api/src/__tests__/__integration__/routes/station.router.integration.test.ts`:
  - share a station with a member and with the team, delete it, and assert no `permission_grants` row remains for it;
  - a second station's grants are untouched;
  - another org's grants on the same id are untouched.
- `apps/api/src/__tests__/__integration__/routes/portal-results.router.integration.test.ts`: the same for a pin.
- The guard test: green now, red if a `ShareResourceTypeSchema` value has no `hardDeleteByResources` call. Prove it by checking the rule against a source string missing one type.
- `grant.router.integration.test.ts`: a share started while a station delete holds its row waits, then answers 404 and writes nothing.
- `reset.service.integration.test.ts`: the org's station and pin grants are gone after a reset, and the control org's remain.
- The migration: an integration case that inserts grants on a deleted and a live station, runs the 0146 SQL, and asserts only the deleted station's grants are gone.

## Smoke (manual, against your dev stack)

1. `npm run db:migrate` (from `apps/api`). In `db:studio` → `permission_grants`, the rows left on the station deleted in the #1161 walk (`resource_id` fa995505-…) are gone, and the live "Sales" station's member share is still there.
2. Create a station "Delete 1171", share it with the member at Read & write, and delete it from Stations → More actions → Delete. `permission_grants` has no row for its id.
3. Pin a portal result, share the pin with the team (pin → Share), and delete the pin. `permission_grants` has no row for its id.
4. Delete a curated view with a share: still no rows left (regression check on the path that was already right).
5. Share a live station after the steps above: the share dialog lists it as normal (the delete change didn't touch the share path).

## Out of scope

- **Soft-deleted rows elsewhere that outlive their object** (tags, favorites, attachments are already handled by #1064, #1070 and #1072). This ticket is grants only.
- **An undelete feature.** None exists. If one ships, it decides whether shares come back.
