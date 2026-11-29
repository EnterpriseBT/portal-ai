# Dashboard favorite pin tiles — Discovery

**Issue:** [EnterpriseBT/portal-ai#1081](https://github.com/EnterpriseBT/portal-ai/issues/1081) (epic #1085)

**Why this exists.** The dashboard's Pinned Results section lists the five newest pins by name, with an Unpin on each. It doesn't show the outputs themselves, and it covers every pin, not the ones the user cares about. #1081 replaces it with a **Favorite pins** section: up to six of the caller's starred pins, each a tile that renders the chart, table, map or text itself.

#1123 built the tile frame (`PinTileUI`, `FavoritePinsUI`), and #1078's workbench already has a `pins` slot with "All pinned results" as its see-all. What's missing is the data wiring, lazy loading, and per-tile failure isolation. The content itself renders exactly as on the pin's detail page (user decision, below). This is the ticket that makes the dashboard show results rather than names.

PRD answers (recorded on the issue):
- the see-all stays "All pinned results" → `/portal-results`, unfiltered (as #1080);
- the section's own load and error use the workbench default (shared loading state, inline error with Retry);
- personal only, with no org-curated variant.

## The current shape

### The tile frame (#1123) and the slot

| Piece | Location | Note |
|---|---|---|
| `PinTileUI` | `apps/web/src/components/PinTile.component.tsx:14-62` | `status: loading \| error \| ready`, `pin {id,title}`, optional `onRetry`, `children` rendered only when ready. A `DetailCard` whose `h3` title links `/portal-results/<id>`. Error reads "Couldn't load this result." with Retry when `onRetry` is passed. |
| `FavoritePinsUI` | `apps/web/src/components/FavoritePins.component.tsx:9-57` | `FavoritePinItem {pin, status, content?}`, `FAVORITE_PINS_MAX = 6`, a `CardList` "Favorite pins" grid (1/2/3 columns), and an empty state built from `emptyListHelp("favorites")`. |
| Stories and tests | `stories/PinTile…`, `stories/FavoritePins…`, `stories/dashboard-tile-fixtures.tsx`, `__tests__/PinTile.test.tsx`, `FavoritePins.test.tsx` | Static stand-ins for content; the fixtures say real tiles come from "the compact block renderer (#1081)". |
| Workbench slot | `apps/web/src/components/DashboardWorkbench.component.tsx:23,78-88` | Optional `pins`, a full row with see-all `/portal-results` "All pinned results". |
| Container precedent | `apps/web/src/components/FavoriteStations.component.tsx` | `sdk.<x>.list({favorite:"true", …, limit: MAX})` in `DataResult`, mapped onto the `…UI`. |

### What the dashboard renders today

- `apps/web/src/views/Dashboard.view.tsx:29-30,48-56,128`: no `pins` slot. A separate `PageSection "Pinned Results"` holds `PinnedResultsListConnected`.
- That container (`components/PinnedResultsList.component.tsx:179-194`) lists `sdk.portalResults.list({limit:5, offset:0, include:"portal"})`, not filtered to favorites. Each card has Unpin (`handleUnpin`, `removeMutation`, `Dashboard.view.tsx:65,101-117`).
- `PinnedResultsListView.view.tsx:14` uses only `PinnedResultCardUI` from that file, so `PinnedResultsListUI` and `PinnedResultsListConnected` become unused once the dashboard stops rendering them.

### Pin data: a stored recipe, rows on read

- **Model.** `portal-result.model.ts:15-49` has types `text | data-table | d3 | geo`, plus `name`, `content` (jsonb), `stationId`, `portalId`, and the definer fields. Content contracts are in `pinned-result.contract.ts:12-55`: data pins store a `pipeline`, geo pins add `tiled?`, and text is inline.
- **List.** `GET /api/portal-results` (`portal-results.router.ts:464-580`) filters by org, then `visibilityPredicate("pin")`, then `favorite=true` through `FavoriteService.onlyFavorites`. Each row carries its full stored `content` (the recipe, never rows), `isFavorite`, tags and capabilities. Its query only sorts by `created` (`portal.contract.ts:252-258`).
- **Rows.** `GET /api/portal-results/:id/data` (`:367-401`) re-runs the pipeline as the pin's definer (`PortalVizRefreshService.executePin`, `portal-viz-refresh.service.ts:179`). Each call spends the org's `viz-refresh` budget, `VIZ_REFRESH_RATE_PER_MIN = 120` (`large-data-ops.constants.ts:84`; refusal `VIZ_REFRESH_RATE_LIMITED`).
- **Detail page.** `PinnedResultDetail.view.tsx:48-55,254-258,380-390`:
  - it renders `{...content, rows: []}` through `ContentBlockRenderer` with `blockRef {kind:"pin", portalResultId}`;
  - the widget fetches its own rows through `useWidgetRefresh` → `sdk.portalResults.data(id)`. That's one cached query per pin, `staleTime` 3 minutes (`portal-results.api.ts:66-77`), and refusals are not retried;
  - the page also reads `data` to show refusal notices (`REFUSAL_NOTICES`, `:66-86`: not re-executable, access lost, unavailable).

### ContentBlockRenderer and the widgets

- **Renderer.** `packages/core/src/ui/ContentBlockRenderer.tsx` is an open registry (`registerBlockRenderer`).
  - Built-in kinds are `text`, `data-table` and `mutation-result`.
  - Its props are `block`, `blockRef` and `dataUpdatedAt`, and `BlockRenderContext` carries `{blockRef?, dataUpdatedAt?}` (`:42-49,102-118`).
  - There's **no size or density option**.
- **Registered widgets.** Web registers its widgets at startup (`main.tsx`). Each gate mounts its heavy widget only once in view (`useInView`), with a fixed seed height:
  - `d3` → `D3WidgetGate`, 360px (`modules/D3Widget/…:16`);
  - `geo` → `MapWidgetGate`, 400px, which also lazy-loads maplibre;
  - `data-table` → `TableWidgetGate`, 240px.
- **Accessibility.** `VisualFigureUI` (`components/VisualFigure.component.tsx:6-80`) is web-only. D3 and Map wrap themselves in it, with Show/Hide data opening `VisualDataTable` above the visual.
- **Lazy loading.** `useInView` (`utils/use-in-view.util.ts:26`, 100% root margin, true without IntersectionObserver) and `ScrollRootContext` exist.

### Map tiles

`GET /api/portal-map/tiles/pin/:portalResultId/:z/:x/:y` (`portal-map.router.ts:282`) sits behind three limits:
- the per-user tile bucket (`AUTH_TILE_RATE_LIMIT_PER_MIN`, default 1200, `MAP_TILE_RATE_LIMITED`);
- `tileAdmissionGate` (`portal-map-tile.service.ts:140-160`, `503 MAP_TILE_BUSY`);
- six concurrent fetches per tab on the client.

MapWidget fetches through a `portalmap://` protocol (`MapWidget.component.tsx:286-290`).

### Favorites and cache

- `favoriteKeys({type:"pin"})` (`utils/favorite-invalidation.util.ts:18-22`) invalidates `["portalResults","list"]` and `get(id)`, so a `favorite=true` list refreshes on any star or unstar.
- Unpin and delete invalidate `portalResults.root` (`pinDeleteKeys()`), which covers lists and `data`.

### Help copy that goes stale

- `faq.util.ts:316` says "Pinned results show up on your dashboard", and `:236` ("How do favorites work?") names the Favorite stations section only.
- `glossary.util.ts:397,412-415` says pins are "one click away from the dashboard".
- `getting-started.util.ts:47` says "Pin any results… one click away on your dashboard".
- `empty-list-help.util.ts:77`.
- The ACR and `A11Y_AUDIT.md` mention pinned results.

### No error boundary exists

There's no `ErrorBoundary` anywhere in `apps/web` or `packages/core`. "A tile that fails to render shows its own error without breaking the others" currently has nothing to catch a renderer that throws.

## The design space

**User decision at discovery review:** a pin on the dashboard behaves exactly as it does on its detail page. That means the same widgets, controls, data, refusal notices and accessibility. There is **no compact rendering mode**. The PRD's "compact mode" deliverable is superseded and the issue is amended to match.

### Decision 1 — How the tile gets the detail page's behaviour

- **A. Extract the detail page's content area into one shared component.** `PinnedResultContentUI` renders the refusal `Alert`, or `ContentBlockRenderer` with `toContentBlock(result)`, `blockRef {kind:"pin", portalResultId}` and `dataUpdatedAt={result.created}`. It's lifted from `PinnedResultDetail.view.tsx:244-260`, together with `toContentBlock` and `REFUSAL_NOTICES` (`:48-86`). The detail page and the tile both render it.
- **B. Copy the renderer call into the tile.**
- **C. Embed the detail view** (or an iframe of it) in the tile.

| | A shared component | B copy | C embed |
|---|---|---|---|
| "Exactly the same" holds over time | yes: one source | drifts | yes, but with the page's header and actions |
| Fits a tile | yes: content only | yes | no |
| Work | small refactor | smallest | awkward |

**Lean: A.** One component means one behaviour. A later change to how a pin renders reaches the dashboard automatically.

### Decision 2 — Size in the grid

The widgets keep their own heights, exactly as on the detail page (d3 360, geo 400, table 240 seed heights, growing to fit). Tiles sit in `FavoritePinsUI`'s 1/2/3-column `CardList`, whose cards share a row's height, and the content area scrolls horizontally if a widget is wider than the tile (the detail page's `overflow: auto`).

- **A. As above.**
- **B. Cap the tile body and scroll vertically inside it.**

**Decided: B** (user, at spec review). Tiles stay compact, and the title link opens the full-size pin. The body is capped at 320px as a named, focusable scroll region. Clipping instead would leave focusable controls (a table's paging) out of view, which fails WCAG 2.4.11. The content component is unchanged, so behaviour stays identical.

### Decision 3 — Lazy loading, and per-tile failure

- **Lazy loading.** A `FavoritePinTile` container gates on its own `useInView`. Until the tile is in view it renders `PinTileUI` in `loading`. Once in view it mounts the shared content, and the content's refusal read (`sdk.portalResults.data(id, {enabled})`, the same query the widget reads) starts only then. The widgets' own gates already defer maplibre and the heavy mounts.
- **Failure.** A refusal shows exactly as on the detail page: the same `Alert` in the tile body. A renderer that throws is caught by a new `TileErrorBoundary` around the content, which puts `PinTileUI` in `error` with Retry (remount), so the other tiles keep rendering.
- **Alternative.** Widgets only, no tile container: below-the-fold refusal reads would still fetch, and a crash would break the whole section.

**Lean: as above.** It meets the PRD's lazy and isolation criteria without touching how a pin renders.

### Decision 4 — What the section lists, and in what order

The section calls `sdk.portalResults.list({ favorite: "true", sortBy: "created", sortOrder: "desc", limit: FAVORITE_PINS_MAX, offset: 0 })`, newest first.

- Sorting by name would need `name` added to the list's allowed `sortBy`: a contract change.
- A star time isn't on the row.

**Lean: created desc.**

### Decision 5 — The old section and Unpin

- **A. Remove the dashboard's Pinned Results section** together with:
  - `PinnedResultsListUI` and `PinnedResultsListConnected`;
  - the view's `handleUnpin` and `removeMutation`.

  `PinnedResultCardUI` stays, since `PinnedResultsListView` uses it, and moves to its own file to satisfy the component-file policy. Unpin stays on the pin's page and the Pinned results list.
- **B.** Keep an Unpin (or unstar) action on each tile.

**Lean: A.** A tile is the pin's content with a link to its page, like a favorite station card.

## Tradeoff comparison

|  | D1 shared content | D2 capped body, scrolls | D3 tile-owned lazy + boundary | D4 created desc | D5 remove list |
|---|---|---|---|---|---|
| Contract change | none | none | none | none | none |
| New pattern | no (a refactor) | no | error boundary | no | no |
| Spread to spec | yes | yes | yes | yes | yes |

## Recommendation

1. Tiles render a pin exactly as its detail page does. There's no compact mode, and `ContentBlockRenderer` is unchanged. The tile body is capped at 320px, and taller content scrolls inside it.
2. Extract `PinnedResultContentUI` (`components/PinnedResultContent.component.tsx`), with `toContentBlock` and `REFUSAL_NOTICES` in a util both use. `PinnedResultDetailUI` renders it in place of its inline block, with no visible change.
3. A new `FavoritePinTile` container (beside `PinTileUI`) renders `PinTileUI`:
   - in `loading` until in view;
   - then `ready`, with the shared content (its refusal read enabled only once in view);
   - in `error`, with Retry, when a new `TileErrorBoundary` catches a throw.
4. A new `FavoritePins` container lists `favorite=true`, created desc, limit 6, inside `DataResult`, and renders tiles through `FavoritePinsUI`. The dashboard puts it in the workbench's `pins` slot.
5. The Pinned Results section, `PinnedResultsListUI`/`PinnedResultsListConnected` and the dashboard's unpin wiring are removed. `PinnedResultCardUI` moves to its own file.
6. The empty state keeps #1123's teaching copy (how to pin and how to star).
7. Docs: the FAQ (`:316`, `:236`), the glossary (`:397`, `:412-415`), getting-started `:47`, `empty-list-help` `:77` if needed, and the ACR.

## Open questions

1. **Map tiles on a dashboard.** Each geo tile fetches vector tiles once in view. Six maps on first paint could ask for dozens of tiles. Lean: rely on the existing limits (client concurrency 6, the per-user bucket of 1200/min, the admission gate) plus lazy mounting. Each map opens at the pin's saved view, exactly as on its page, so it asks for what opening the pin would.
2. **The org viz-refresh budget (120/min, per org).** Six data tiles per dashboard load, times many members, could exhaust it, and tiles would show `VIZ_REFRESH_RATE_LIMITED`. Lean: the 3-minute shared cache plus lazy loading keep it to the visible tiles. A refused tile shows "busy, try again" with Retry. No new budget.
3. **A pin whose source data changed** (an entity deleted, a column removed). Lean: the pipeline's refusal ("not re-executable" or "unavailable") shows on that tile with the detail page's copy. Nothing new.
4. **Starred pins beyond six.** Lean: show six, newest first. "All pinned results" reaches the rest (the user turns on Favorites there).

## Enterprise-scale considerations

- **Concurrency & correctness.** N/A for writes: the section only reads. One request per pin serves the tile and its widget (a shared query key).
- **Accuracy & auditability.** N/A: there's no new state. Tiles run as the pin's definer through the same `/data` path as the detail page, so a tile never shows more than that page would.
- **Failure modes.** Lean: per tile, fail closed. A refusal or a crash shows that tile's error with Retry, and the others are unaffected. The section's list failure shows the workbench error with Retry. No partial data is invented.
- **Scale & unbounded growth.** Lean: capped at 6 tiles. Below-the-fold tiles don't fetch. The map and viz budgets stay server-enforced (see Open questions 1–2).
- **Multi-tenancy.** Lean: the list is org-scoped, visibility-filtered and favorite-filtered server-side, and `/data` runs as the definer under the org's own budget. One org's dashboards can't spend another's.
- **Contract stability.** Lean: no API or renderer change. The shared content component is the one place a pin's rendering is defined, so the page and the dashboard can't drift.
- **Data lifecycle.** N/A: there's no retention or windowing. The freshness window is the existing 3-minute `VIZ_REFRESH_FRESHNESS_MS`.

## What this doesn't decide

- Rearranging or resizing tiles, and timed auto-refresh (out of scope in the PRD).
- A per-user or dashboard-specific viz budget. The org budget stands unless it proves too tight in practice.
- Sorting pins by name or star time (a list-contract change).
- Pins in the command palette or sidebar beyond today's Favorites group.

## Next step

`docs/DASHBOARD_FAVORITE_PIN_TILES.spec.md` pins the shared content component, the tile container's states and the boundary. `docs/DASHBOARD_FAVORITE_PIN_TILES.plan.md` slices it into about three commits:
1. extract `PinnedResultContentUI` from the detail page (no visible change);
2. the tile container, error boundary and section container in the dashboard, with the old section removed;
3. docs and the ACR.
