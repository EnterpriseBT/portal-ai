# Dashboard favorite stations — Spec

This spec pins the contract for #1080's dashboard **Favorite stations** section:
- the `lastPortal` include on `GET /api/stations`, with its repository read and index;
- the web wiring of #1123's cards.

Discovery: `docs/DASHBOARD_FAVORITE_STATIONS.discovery.md`. Issue: [#1080](https://github.com/EnterpriseBT/portal-ai/issues/1080) (epic #1085).

## Key decisions (flag for review)

1. **`lastPortalAt` is attached in the router, like `isFavorite`.** `StationQueryService.listForCaller` is untouched, so the agent's `station_list` never carries it.
2. **"Last portal" is `MAX(COALESCE(last_opened, created))`** over portals with `created_by` = the caller, in the caller's org, `deleted IS NULL`. It's null when there are none.
3. **New partial index `portals_org_creator_station_idx`** on `(organization_id, created_by, station_id) WHERE deleted IS NULL`. Forward-only and expand-only.
4. **Ownership comes from the request:** the read takes the caller's `organizationId` and `userId` from `req.application.metadata`, never from input. A failing read fails the list (500), with no partial rows.
5. **The see-all link stays "All stations" → `/stations`.** No `?favorite=true` parameter: the caller narrows with the Stations page's own Favorites filter.
6. **Launch uses the shell launcher's `launch(stationId)`.** It shares the one create, its gate and its failure toast. Launch's accessible name stays #1123's: "Launch", described by the card's title.
7. **The section shows at most 6 favorites, by name ascending.** A starred station the caller can't read drops out through the existing `visibilityPredicate`.
8. **Opening a portal also refreshes the station lists,** so a card's "Last portal" moves.

## Scope

### In scope

- Core: `lastPortalAt` on `StationWithToolpacksSchema`.
- API: the include, the repository read, the attach service, OpenAPI, the index migration.
- Web: the `FavoriteStations` container, the dashboard slot, the compact empty state, the portal-open refresh.
- Docs: Getting Started, the FAQ and the ACR.

### Out of scope

- Favorite views, connectors or pins on the dashboard. #1081 owns pins.
- Org-curated favorites (N/A per the PRD).
- `lastPortalAt` on `GET /api/stations/:id` or in the agent's tools.
- `PortalsRepository.findManyWithStation`'s ordering (a separate bug).

## Surface

### Core — `packages/core/src/contracts/station.contract.ts`

`StationWithToolpacksSchema` gains:

```ts
/** #1080: with `include=lastPortal`, when the caller last used a portal here
 *  (epoch ms: their latest portal's lastOpened, or its created if never
 *  opened), or null when they have none. Absent without the include. */
lastPortalAt: z.number().nullable().optional(),
```

`StationListRequestQuerySchema.include` stays a free comma-separated string, so no schema change is needed. The value `lastPortal` is documented in OpenAPI.

### API — repository: `apps/api/src/db/repositories/portals.repository.ts`

```ts
/**
 * #1080: each station's latest activity among one user's live portals in an
 * org: MAX(COALESCE(last_opened, created)), one grouped read for the page.
 * Stations with none are absent from the map.
 */
async lastActivityByStation(
  organizationId: string,
  userId: string,
  stationIds: string[],
  client: DbClient = db
): Promise<Map<string, number>>
```

- It returns an empty map without querying when `stationIds` is empty.
- `WHERE organization_id = $1 AND created_by = $2 AND station_id IN (…) AND deleted IS NULL GROUP BY station_id`.
- It uses drizzle's `inArray`, chunked like the other batch reads only if more than 1000 ids are passed. A list page is at most 100.

### API — service: `apps/api/src/services/portal-activity.service.ts` (new)

```ts
export class PortalActivityService {
  /** #1080: the rows with the caller's `lastPortalAt` on each (null when
   *  they have no portal there), from one read. Rows keep their order. */
  static async attachLastPortal<T extends { id: string }>(
    ctx: PermissionContext,
    rows: T[]
  ): Promise<(T & { lastPortalAt: number | null })[]>;
}
```

It calls `DbService.repository.portals.lastActivityByStation(ctx.organizationId, ctx.userId, rows.map(r => r.id))`.

### API — route: `GET /api/stations` (`apps/api/src/routes/station.router.ts`)

- After `FavoriteService.attach`, when `includes.has("lastPortal")`:
  `rows = await PortalActivityService.attachLastPortal(ctx, starred)`.
  Without the include, the response is unchanged and `lastPortalAt` is absent.
- An unknown include value is still ignored, as today.
- `@openapi`: the `include` parameter's description becomes "Comma-separated relations: `tags` attaches each row's readable tags (#1070); `lastPortal` attaches `lastPortalAt`, the caller's latest portal activity in each station (#1080)."
- No new `ApiCode`, and the route's authorization classification is unchanged (a read, org- and visibility-scoped as before).

### API — Swagger: `apps/api/src/config/swagger.config.ts`

The hand-written `Station` component (`:2063-2105`) gains three properties:
- `tags`: array of `{ id, name }`, the readable tags, with `include=tags`;
- `isFavorite`: boolean, on list rows;
- `lastPortalAt`: `{ type: ["integer", "null"] }`, with `include=lastPortal`.

`required` is unchanged.

### DB — `apps/api/src/db/schema/portals.table.ts`

```ts
export const portals = pgTable("portals", { …unchanged… }, (table) => [
  // #1080: the dashboard's per-station "last portal" read, and `mine=true`.
  index("portals_org_creator_station_idx")
    .on(table.organizationId, table.createdBy, table.stationId)
    .where(sql`deleted IS NULL`),
]);
```

### Web — the section

- `apps/web/src/components/FavoriteStations.component.tsx` gains the container `FavoriteStations` (the file's second, allowed component). It renders:
  - `sdk.stations.list({ favorite: "true", include: "lastPortal", sortBy: "name", sortOrder: "asc", limit: FAVORITE_STATIONS_DASHBOARD_MAX, offset: 0 })`;
  - inside `DataResult` (the shared loading and error states with Retry, as `DashboardRecentPortals`);
  - mapping each row to `FavoriteStationItem`: `{ station: { id, name, description }, lastActivity: row.lastPortalAt ?? null, launchGate: launcher.gate, launching: launcher.pending && launchingId === row.id }`.
- Constant `export const FAVORITE_STATIONS_DASHBOARD_MAX = 6;`, in the same file.
- `onLaunch(id)`: `setLaunchingId(id); launcher.launch(id)`, where `launcher = usePortalLauncherContext()`.
- `FavoriteStationsUI`'s empty state is only the star icon and "No favorite stations yet": no description, help link or action (user decision at review, to save vertical space).
- `apps/web/src/components/DashboardWorkbench.component.tsx` is unchanged: the stations section keeps `seeAll={{ href: "/stations", label: "All stations" }}`.
- `apps/web/src/views/Dashboard.view.tsx`: `DashboardViewUIProps` gains `favoriteStations: React.ReactNode`, passed as the workbench's `stations`. The container renders `<FavoriteStations />`.

### Web — refresh on open: `apps/web/src/views/Portal.view.tsx`

After the `lastOpened` PATCH resolves, it also invalidates `[...queryKeys.stations.root, "list"]`, beside `queryKeys.portals.root`, in the same promise chain (#783 pattern; still runs after the page is left).

### Docs

- `apps/web/src/utils/getting-started.util.ts`: the dashboard step mentions launching a favorite station from its card.
- `packages/core/src/content/faq.util.ts`: "How do favorites work?" adds that starred stations show on the dashboard with Launch.
- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`: date and evaluation note for the new section (cards are `h3` headings and Launch is described by its card).

## Migration

`npm run db:generate -- --name portals-org-creator-station-index` produces `0144_portals-org-creator-station-index.sql` with one `CREATE INDEX "portals_org_creator_station_idx" ON "portals" … WHERE deleted IS NULL`. Commit it with `meta/_journal.json` and the new snapshot. It's expand-only (no `DROP`), so `lint:migrations` passes without a marker. There's no backfill.

## Seed

None.

## TDD test plan

API (`cd apps/api && npm run test:integration -- --testPathPattern …`), core and web (`npm run test:unit -- --testPathPattern …`):

### Core: `packages/core/src/__tests__/contracts/station.contract.test.ts`
- A list row with `lastPortalAt` (a number, and null) parses.
- A row without it parses.
- A string `lastPortalAt` fails. (3)

### API repository: `apps/api/src/__tests__/__integration__/db/portals.repository.integration.test.ts`
- `lastActivityByStation`:
  - latest per station across several portals;
  - a never-opened portal counts by `created`;
  - another user's portals ignored;
  - another org's ignored;
  - soft-deleted ignored;
  - a station with none is absent;
  - empty ids give an empty map. (7)

### API route: `apps/api/src/__tests__/__integration__/routes/favorite-lists.integration.test.ts` (station block)
- `favorite=true&include=lastPortal` gives each row `lastPortalAt`: the caller's latest, or null with none.
- Without the include, the key is absent.
- A member sees their own activity, not the owner's, on a shared station.
- A starred station the caller can no longer read isn't listed.
- `StationQueryService.listForCaller` rows carry no `lastPortalAt` (the agent's tool output is unchanged). (5)

### API swagger: `apps/api/src/__tests__/config/swagger.config.test.ts`
- `Station` documents `lastPortalAt`, `isFavorite` and `tags`.
- The list route's `include` mentions `lastPortal`. (2)

### Web section: `apps/web/src/__tests__/FavoriteStations.test.tsx`
UI:
- The empty state shows only its star and title (no description, link or button).
- Axe on the empty state.

Container (SDK mocked):
- It asks for `favorite=true`, `include=lastPortal`, name asc, limit 6.
- It maps `lastPortalAt` to "Last portal …" and null to "No portals yet".
- Launch calls `launcher.launch(id)`, and only that card shows "Launching…".
- A launcher gate of `disable` renders on every card's Launch.
- Loading and error states come from `DataResult`. (7)

### Web dashboard: `apps/web/src/__tests__/DashboardView.test.tsx`, `DashboardWorkbench.test.tsx`
- The `favoriteStations` slot renders under the "Favorite stations" `h2`, with cards as `h3`.
- See-all stays "All stations" → `/stations`.
- Axe. (3)

### Web portal open: `apps/web/src/__tests__/PortalView.gates.test.tsx` (beside its lastOpened touch tests)
- After the PATCH resolves, `[stations, "list"]` is invalidated as well as `portals`. (1)

### Content: `packages/core/src/__tests__/content/faq.util.test.ts`, the getting-started test
- Existing pinning tests stay green with the new copy. (0 new)

No migration-specific test: the index is exercised by the repository test, and `lint:migrations` checks the file.

**Totals ≈ 28 cases.**

## Acceptance criteria

- [ ] The dashboard shows a **Favorite stations** section listing up to 6 of the caller's favorite stations they can read, by name. Each card's title is an `h3` linking to the station.
- [ ] Each card says "Last portal <relative time>" from the caller's own latest portal in that station (a never-opened portal counts from its creation), or "No portals yet".
- [ ] Launch on a card starts a portal in that station and opens it. While it's starting, that card shows "Launching…" and every other card's Launch is gated with "Starting a portal…" (code review: a second station's create would make a second portal). A caller who can't create portals sees Launch gated with the reason, and a failure raises a toast through `serverErrorMessage`.
- [ ] Starring or unstarring a station elsewhere updates the section without a reload. Opening a portal and returning updates that station's "Last portal", and deleting a portal refreshes it too.
- [ ] With no favorites, the section shows only a star and "No favorite stations yet".
- [ ] While loading or on failure, the section shows the shared loading state and an inline error with Retry.
- [ ] The section's "All stations" link opens `/stations`, unfiltered, as before.
- [ ] `GET /api/stations?include=lastPortal` returns `lastPortalAt` per row. Without it the field is absent. It never reflects another user's or another org's portals, and the agent's `station_list` output is unchanged.
- [ ] Swagger documents `include=lastPortal` and `lastPortalAt` (plus `isFavorite` and `tags` on `Station`).
- [ ] New components' tests pass `expectNoAxeViolations`.

## Risks & rollback

- **Read cost:** one grouped read per list request with the include, on the new partial index; only the dashboard asks for it. If the index is missing (a migration not applied), the read is a sequential scan on `portals`: slower but correct.
- **Failure mode:** fail-closed for the list. A failed activity read is a 500 for that request, and the section shows its error with Retry. There's no partial or "unknown" rendering. It's a display hint, so no cost or safety issue.
- **Privacy:** the read is creator-scoped from the request context, and the integration tests pin that another user's and another org's portals never show.
- **Rollback:** revert the PR. The index migration is expand-only and harmless to leave; a follow-up forward migration can drop it if wanted.

## Files touched

- Edit: `packages/core/src/contracts/station.contract.ts`, `packages/core/src/content/faq.util.ts`
- Edit: `apps/api/src/db/repositories/portals.repository.ts`, `apps/api/src/db/schema/portals.table.ts`, `apps/api/src/routes/station.router.ts`, `apps/api/src/config/swagger.config.ts`
- New: `apps/api/src/services/portal-activity.service.ts`, `apps/api/drizzle/0144_portals-org-creator-station-index.sql` (+ journal, snapshot)
- Edit: `apps/web/src/components/FavoriteStations.component.tsx`, `apps/web/src/views/Dashboard.view.tsx`, `apps/web/src/views/Portal.view.tsx`, `apps/web/src/utils/getting-started.util.ts`, `apps/web/src/stories/FavoriteStations.component.stories.tsx`
- Tests: as listed in the test plan
- Edit: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`

## Next step

`docs/DASHBOARD_FAVORITE_STATIONS.plan.md` slices this into three TDD commits on this branch:
1. The core field, the repository read and the index migration.
2. The attach service, the route include and Swagger.
3. The `FavoriteStations` container in the dashboard, with Launch, the compact empty state, the portal-open refresh, and the docs and ACR.
