# Entities reached through an attached view load with the station — Condensed design (#1436)

**Issue:** [EnterpriseBT/portal-ai#1436](https://github.com/EnterpriseBT/portal-ai/issues/1436) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A station attaches curated views and connector instances independently (#674), and the SQL session resolves a station's data from its views, so a view attached without its connector is a supported setup. `AnalyticsService.loadStation` loads entities only through attached connector instances, so the entity behind such a view is missing from the station's data. `station_context` then answers the view's entity with `columns: []`, `connectorInstanceId: ""` and `hasRecords: false`, and the agent says the entity has no columns (the e2e Playground station: the `ledger` view is attached, its `ledger` connector isn't). The write scope already counts the entities behind views (#827); `loadStation` is the one place that doesn't. Package: `apps/api` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| `loadStation` | `apps/api/src/services/analytics.service.ts:230` | `station_instances` → each instance's entities → field mappings; returns no entities when no instance is attached |
| `findReachByStationId` | `apps/api/src/db/repositories/station-views.repository.ts:69` | #827: the live entities behind a station's live views |
| Write scope | `apps/api/src/utils/resolve-capabilities.util.ts:219` | already unions view-reached entities |
| `station_context` entities | `apps/api/src/tools/station-context.tool.ts:344` | granted views ∩ `stationData.entities`; a miss gives `columns: []`, `connectorInstanceId: ""` |
| Record presence | `apps/api/src/services/station-diagnostics.service.ts:100` | `hasRecords` over `loadStation`'s entities |
| Other callers | `apps/api/src/services/portal.service.ts:2243` (system prompt), `apps/api/src/services/tools.service.ts:633` (tool build) | the same data |

## Decision — where the entities are added

- **A. In `station_context` only.** Fixes the columns but leaves `hasRecords`, the prompt and the tool build reading a different entity set from the SQL session and the write scope.
- **B. In `loadStation` (chosen).** It loads the union of the attached instances' entities and the entities behind the attached views (`findReachByStationId`), deduplicated, org-scoped and live, with their field mappings as before. Every caller then sees the entities the SQL session and the write scope already do. Nothing new is exposed: `station_context` still lists only the caller's granted views, and an entity name isn't sensitive. A station with neither attachment still returns nothing. `loadConnectorInstanceContexts` (`apps/api/src/services/portal.service.ts`) lists the connectors behind the attached views too, so such an entity names its connector in `station_context` and in the prompt (from code review).

## Plan — 1 slice

**Files**
- Edit `apps/api/src/services/analytics.service.ts` (`loadStation`): read `station_instances` and `findReachByStationId` together; load the instances' entities, then the view-reached entities not already loaded (org-scoped, live), then field mappings over the union.
- New `release-notes/unreleased/1436-station-context-view-entities.md` (`kind: fix`).

**Tests**
- `apps/api/src/__tests__/services/analytics.service.test.ts` (`loadStation()`): a view-only entity is loaded with its columns; an entity reached both ways appears once; a view whose entity is in another org isn't loaded; no attachments still returns none.
- `apps/api/src/__tests__/__integration__/...`: a station with only a view attached: `station_context` lists the view's entity with its columns and connector instance, and `hasRecords` is true when it has records (fails today).
- `npm run test:unit -- --testPathPattern 'analytics.service|station-context|station-diagnostics'`, `npm run test:integration -- --testPathPattern '<the new test>'`.

## Smoke (manual, against your dev stack)

1. In a new portal on the Playground station (ledger view attached, ledger connector not), ask *"What columns does ledger have?"*. The `station_context` result lists the ledger with its columns, its connector instance `ledger`, and `status.hasRecords: true`; the agent names the columns.
2. Ask *"Set run4 to amount * 4 on every ledger record, using a transform."* The agent finds the columns and starts the job without being given ids.
3. A station with the ledger's connector attached still lists the ledger once.

## Out of scope

- Whether a station should attach a view without its connector at all (#674 allows it).
- The system prompt's entity wording; it gets the same entities and is otherwise unchanged.
