# Dashboard favorite stations — Plan

**TDD-sequenced implementation of #1080: the `lastPortal` include on `GET /api/stations` (core field, repository read, index, attach service, route, Swagger), then the dashboard's `FavoriteStations` container with Launch, the portal-open refresh and the doc copy.**

Spec: `docs/DASHBOARD_FAVORITE_STATIONS.spec.md`. Discovery: `docs/DASHBOARD_FAVORITE_STATIONS.discovery.md`. Issue: #1080 (epic #1085). It builds on #1123's `FavoriteStationsUI` / `FavoriteStationCardUI` and the `DashboardWorkbenchUI` `stations` slot, #1078's workbench dashboard, #1079's shell launcher, and `FavoriteService.attach` on the station list, all on `epic/dashboard-redesign`.

Three slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1080-dashboard-favorite-stations`** (draft PR #1141 into the epic): one feature, one PR (per `CLAUDE.md` → "Phase = commit, not PR").

Run only the touched tests, through the npm scripts (never invoke jest directly):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice: (1) write failing tests; (2) make the smallest change that turns them green; (3) run the focused tests; (4) run `npm run lint && npm run type-check` and `npm run format` at the slice boundary; (5) move to the next slice.

Sequencing rationale:
- **Slice 1** is the data primitive: the core field, the grouped repository read and its index. It's leaf logic, and nothing calls it yet.
- **Slice 2** exposes it on the route, with the attach service and OpenAPI. It needs slice 1's read and field.
- **Slice 3** is the web: it consumes `lastPortalAt` from slice 2. The doc copy describing the section lands in the same commit, so the copy never describes a section that isn't there yet.

---

## Slice 1 — `lastPortalAt` field, the activity read and its index

This slice adds the contract field, `PortalsRepository.lastActivityByStation` and the `portals_org_creator_station_idx` migration. No route uses them yet.

**Files**

- Edit: `packages/core/src/contracts/station.contract.ts`: `lastPortalAt: z.number().nullable().optional()` on `StationWithToolpacksSchema`.
- Edit: `apps/api/src/db/repositories/portals.repository.ts`: `lastActivityByStation(organizationId, userId, stationIds, client)`.
- Edit: `apps/api/src/db/schema/portals.table.ts`: the partial index.
- New: `apps/api/drizzle/0144_portals-org-creator-station-index.sql`, plus `meta/_journal.json` and `meta/0144_snapshot.json`, from `npm run db:generate -- --name portals-org-creator-station-index`.
- Tests: `packages/core/src/__tests__/contracts/station.contract.test.ts`, `apps/api/src/__tests__/__integration__/db/portals.repository.integration.test.ts`.

**Steps**

1. **Tests first.** Write the spec's core cases (3): a number or null parses, an absent value parses, a string fails. Write its repository cases (7): latest per station, a never-opened portal counted by `created`, another user's portals ignored, another org's ignored, soft-deleted ignored, a station with none absent, empty ids return an empty map. Run them and see them fail.
2. **Implement.**
   - Add the field.
   - Write the grouped `MAX(COALESCE(last_opened, created))` read with `inArray`. Return early on empty ids, and convert the result to epoch-ms numbers.
   - Add the index to the table and generate the migration.
   - Run `npm run db:migrate` locally, then confirm the file is a single `CREATE INDEX … WHERE deleted IS NULL` and that `npm run lint:migrations` passes.
   - Run the tests again; they should pass.
3. **Rebuild core** (`npm run build --workspace @portalai/core`), then run lint and type-check.

**Done when:** the 10 cases pass, `lint:migrations` is clean, and the journal and snapshot are committed with the `.sql`.

**Risk:** `created` and `last_opened` are both epoch-ms `bigint` columns, but a raw `MAX(...)` aggregate comes back from `pg` as a string. Type it with `sql<number>` and wrap it in `Number(...)` (or use `.mapWith(Number)`), and have the repository test assert `typeof === "number"`.

---

## Slice 2 — `include=lastPortal` on the station list, with Swagger

This slice adds `PortalActivityService.attachLastPortal` and the route include, and documents both in OpenAPI.

**Files**

- New: `apps/api/src/services/portal-activity.service.ts`.
- Edit: `apps/api/src/routes/station.router.ts`: after `FavoriteService.attach`, when `includes.has("lastPortal")`, attach `lastPortalAt`. Also update the `include` parameter's `@openapi` description.
- Edit: `apps/api/src/config/swagger.config.ts`: add `tags`, `isFavorite` and `lastPortalAt` to `Station`.
- Tests: `apps/api/src/__tests__/__integration__/routes/favorite-lists.integration.test.ts` (station block), `apps/api/src/__tests__/config/swagger.config.test.ts`.

**Steps**

1. **Tests first.** Write the spec's route cases (5):
   - each row carries the caller's latest activity or null;
   - the key is absent without the include;
   - a member sees their own activity on a shared station, not the owner's;
   - a starred station the caller can no longer read isn't listed;
   - `StationQueryService.listForCaller` rows carry no `lastPortalAt`.

   Write its Swagger cases (2). Run them and see them fail.
2. **Implement.** Write the service: one repository call keyed on `ctx.organizationId` and `ctx.userId`, with rows kept in order and `null` for a station that has no activity. Wire it into the route, then update the OpenAPI description and the Swagger component. Run the tests again; they should pass.
3. Lint and type-check, then restart the local API.

**Done when:** the 7 cases pass, and `GET /api/stations?favorite=true&include=lastPortal` returns `lastPortalAt` in Swagger UI and in a live call.

**Risk:** the "can no longer read" case needs a share that's revoked after starring. Reuse the existing station-share fixture in `favorite-lists`, not a new one.

---

## Slice 3 — the dashboard's Favorite stations section

This slice adds the `FavoriteStations` container in the dashboard's `stations` slot, with Launch through the shell launcher and the empty state's "Go to Stations" action. It also refreshes the station lists when a portal opens, and syncs Getting Started, the FAQ and the ACR.

**Files**

- Edit: `apps/web/src/components/FavoriteStations.component.tsx`: the `FavoriteStations` container (the second, allowed component in the file), `FAVORITE_STATIONS_DASHBOARD_MAX = 6`, and the empty state's `action`.
- Edit: `apps/web/src/stories/FavoriteStations.component.stories.tsx`: the empty story shows the action.
- Edit: `apps/web/src/views/Dashboard.view.tsx`: the `favoriteStations` prop, passed as the workbench's `stations`. The container renders `<FavoriteStations />`.
- Edit: `apps/web/src/views/Portal.view.tsx`: invalidate `[...queryKeys.stations.root, "list"]` after the `lastOpened` PATCH.
- Edit: `apps/web/src/utils/getting-started.util.ts`, `packages/core/src/content/faq.util.ts`, `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`.
- `DashboardWorkbench.component.tsx` doesn't change: its see-all stays "All stations" → `/stations`.
- Tests: `apps/web/src/__tests__/FavoriteStations.test.tsx`, `DashboardView.test.tsx`, `DashboardWorkbench.test.tsx`, `PortalView.gates.test.tsx`, plus the existing pinning tests `getting-started.util.test.ts`, `GettingStarted.test.tsx` and `packages/core/src/__tests__/content/faq.util.test.ts`.

**Steps**

1. **Tests first.**
   - **Section (7).** UI: "Go to Stations" links to `/stations`, and axe on the empty state. Container, with the SDK and launcher mocked:
     - the list params (`favorite=true`, `include=lastPortal`, name asc, limit 6);
     - `lastPortalAt` renders "Last portal …", and null renders "No portals yet";
     - Launch calls `launch(id)`, and only that card shows "Launching…";
     - a `disable` gate shows on every card;
     - the loading and error states come from `DataResult`.
   - **Dashboard (3).** The slot renders under the "Favorite stations" `h2` with `h3` cards, see-all stays "All stations" → `/stations`, and axe passes.
   - **Portal open (1).** `[stations, "list"]` is invalidated after the PATCH.

   Run them and see them fail.
2. **Implement** the container, the empty-state action, the dashboard prop, the invalidation and the story. Run the tests again; they should pass.
3. **Docs sync.** Update the Getting Started dashboard step, the FAQ's "How do favorites work?" answer, and the ACR's date and evaluation note. Rerun the pinning tests and the core content tests, then rebuild core.
4. Lint, type-check and format.

**Done when:**
- the 11 new cases and the pinning tests pass;
- on the dev stack, the dashboard lists the e2e fixture's starred stations with "Last portal";
- Launch opens a portal;
- going back to the dashboard shows that station's "Last portal" moved.

**Risks:**
- The launcher's `pending` is shared across every launch path, so `launchingId` must not show "Launching…" for a launch started from the header. Keep the `launcher.pending && launchingId === id` check, and clear `launchingId` when `pending` goes false.
- `DashboardView.test.tsx` may need the stations list mocked now that the container fetches.

---

## Sequence summary

| Slice | Lands | Gating check |
|---|---|---|
| 1 | Core `lastPortalAt`, `lastActivityByStation`, migration `0144` | 3 core and 7 repository cases; `lint:migrations` |
| 2 | `PortalActivityService`, `include=lastPortal`, Swagger | 5 route and 2 Swagger cases |
| 3 | `FavoriteStations` container in the dashboard, Launch, empty-state action, portal-open refresh, doc copy and ACR | 11 web cases plus the pinning tests; dev-stack check |

Totals: 28 cases, matching the spec.

## Cross-slice notes

- **Core rebuild.** After slice 1's contract change, run `npm run build --workspace @portalai/core` and restart the API, since nodemon doesn't see core changes. Slice 3 edits core's FAQ, so rebuild there too. Before pushing slice 1, run the full root `npm run build`: a new core field can break typed fixtures in web or site.
- **Migration number.** `0144` assumes nothing lands a migration on `main` or the epic first. Check `ls apps/api/drizzle` before generating, and renumber by regenerating if needed. Commit the `.sql`, journal and snapshot together.
- **Agent output stays unchanged.** The attach happens only in the router. Slice 2's `listForCaller` case is what holds that.
- **Cache keys.** Starring and unstarring already invalidate `stations.root`, which covers the section's list. Slice 3 adds only the portal-open refresh.
- **Docs sync (CLAUDE.md "Keeping Documentation in Sync").** Getting Started, the FAQ and the ACR, all in slice 3. No glossary, troubleshooting or tool surface changes: the agent's `station_list` is untouched.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on this branch: slice 1 first, tests first, one commit per slice.
