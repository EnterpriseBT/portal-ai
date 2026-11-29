# Dashboard favorite pin tiles — Spec

This spec pins the contract for #1081's **Favorite pins** section:
- one pin content component shared by the detail page and the dashboard tile;
- the tile container (lazy, with an error boundary);
- the section container;
- removal of the old Pinned Results list.

Discovery: `docs/DASHBOARD_FAVORITE_PIN_TILES.discovery.md`. Issue: [#1081](https://github.com/EnterpriseBT/portal-ai/issues/1081) (epic #1085).

## Key decisions (flag for review)

1. **A tile renders its pin exactly as its detail page does** (user decision). Both render one component, `PinnedResultContentUI`. There is no compact mode, and `ContentBlockRenderer` and the widgets are unchanged.
2. **The tile's body is capped** at `PIN_TILE_BODY_MAX_HEIGHT` (320px), and taller content scrolls inside it (user decision at spec review). The title link opens the full-size pin. The body is a named, focusable scroll region, so nothing a keyboard user can focus is clipped out of view (WCAG 2.4.11).
3. **Data is read as on the detail page.** It's `sdk.portalResults.data(id)`, the same cached query the widget reads, re-run as the pin's definer. A tile therefore never shows more than the pin's page would. No API change.
4. **Lazy loading.** A tile shows its loading frame until it's within `useInView`'s band. Only then does it mount the content and enable its data read.
5. **Per-tile failure.** A refusal renders the detail page's notice in the tile body. A render that throws is caught by a new `TileErrorBoundary`, which shows the tile's error state with Retry (a remount). The other tiles are unaffected.
6. **The list.** `favorite=true`, newest first (`sortBy: "created"`, `sortOrder: "desc"`), limit 6, inside `DataResult` (the workbench default for loading and error). The see-all stays "All pinned results" → `/portal-results`.
7. **The dashboard's Pinned Results section, `PinnedResultsListUI`, `PinnedResultsListConnected` and its unpin wiring are removed.** `PinnedResultCardUI` moves to its own file.

## Scope

### In scope

- Web:
  - the shared content component;
  - the tile container and error boundary;
  - the section container;
  - `FavoritePinsUI`'s `renderTile`;
  - the dashboard slot;
  - the old section's removal and the card's move;
  - help copy and the ACR.

### Out of scope

- Any rendering change to the widgets or `ContentBlockRenderer`.
- API, contract or database changes.
- Rearranging or resizing tiles, and timed auto-refresh.
- Sorting pins by name or star time.

## Surface

### Shared pin content: `apps/web/src/utils/pin-content.util.ts` (new)

Moved out of `PinnedResultDetail.view.tsx` unchanged:

```ts
/** #640: a block ContentBlockRenderer can render. A data pin starts from an
 *  empty inline binding; its widget reads the live delivery. */
export function toContentBlock(result: Pick<PortalResult, "type" | "content">): { type: string; content: unknown };

/** #640: why a pin shows no data, in the words its reader may see. */
export const REFUSAL_NOTICES: Record<PinDataRefusal, { severity: "info" | "warning"; testId: string; text: string }>;
```

### `apps/web/src/components/PinnedResultContent.component.tsx` (new)

```ts
export interface PinnedResultContentUIProps {
  result: Pick<PortalResult, "id" | "type" | "content" | "created">;
  /** Why the pin shows no data, or null. Replaces the block when set. */
  dataRefusal?: PinDataRefusal | null;
  /** The server's message, used for "access-lost" (as the page does today). */
  dataRefusalMessage?: string | null;
}
export const PinnedResultContentUI: React.FC<PinnedResultContentUIProps>;

export interface PinnedResultContentProps {
  result: PinnedResultContentUIProps["result"];
}
/** Reads the pin's refusal from `sdk.portalResults.data(id, { enabled: type !== "text" })`. */
export const PinnedResultContent: React.FC<PinnedResultContentProps>;
```

- `PinnedResultContentUI` renders exactly what `PinnedResultDetail.view.tsx:244-260` renders today. That's the refusal `Alert` (severity and `data-testid` from `REFUSAL_NOTICES`, text `dataRefusalMessage` for `access-lost` when given), or:

  ```tsx
  <Box sx={{ overflow: "auto" }}>
    <ContentBlockRenderer
      block={toContentBlock(result)}
      blockRef={{ kind: "pin", portalResultId: result.id }}
      dataUpdatedAt={result.created}
    />
  </Box>
  ```

- `PinnedResultDetailUI` renders `<PinnedResultContentUI result dataRefusal dataRefusalMessage />` inside its existing `PageSection data-testid="result-content"`. The page's container keeps its own `sdk.portalResults.data` read, which it also uses for the header's notices. **No visible change on the detail page.**

### `apps/web/src/components/TileErrorBoundary.component.tsx` (new)

```ts
export interface TileErrorBoundaryProps {
  /** Called once when a child throws while rendering. */
  onError: () => void;
  /** Changing it clears a caught error and remounts `children` (Retry). */
  resetKey: number;
  children: React.ReactNode;
}
export class TileErrorBoundary extends React.Component<TileErrorBoundaryProps, { failed: boolean }>;
```

- `getDerivedStateFromError` → `{ failed: true }`, and it renders nothing while failed: the owner shows the error. `componentDidCatch` calls `onError()` and logs through `console.error` with the error only, never props. `componentDidUpdate` clears `failed` when `resetKey` changes.
- A class component is the only way to catch a render error. It's the file's one component, and pure: it reaches nothing outside itself. It's recorded as the app's first error boundary.

### `apps/web/src/components/FavoritePinTile.component.tsx` (new)

```ts
export interface FavoritePinTileProps {
  result: Pick<PortalResult, "id" | "name" | "type" | "content" | "created">;
}
export const FavoritePinTile: React.FC<FavoritePinTileProps>;
```

- It holds a `ref` on a wrapping `Box` and reads `inView = useInView(ref, { root: useScrollRoot() })`. Once true, it stays true (`seen`), so scrolling away doesn't unmount a loaded tile. The widgets' own gates still manage their live renders.
- It renders `PinTileUI` with `pin={{ id, title: name }}`:
  - `status="loading"` while `!seen`;
  - `status="error"` and `onRetry={() => setAttempt(n => n + 1)}` after `TileErrorBoundary` catches;
  - otherwise `status="ready"`, with `children` = `<TileErrorBoundary resetKey={attempt} onError={() => setFailed(true)}><PinnedResultContent result={result} /></TileErrorBoundary>`.
- `failed` is state in `FavoritePinTile`. While it's true the tile shows `status="error"`. Retry sets it false and bumps `attempt`, which resets the boundary and remounts the content.

### `apps/web/src/components/PinTile.component.tsx` (#1123's frame)

- New `export const PIN_TILE_BODY_MAX_HEIGHT = 320;`
- When `status === "ready"`, `children` render inside a scroll region:

  ```tsx
  <Box
    role="region"
    aria-label={`${pin.title} content`}
    tabIndex={0}
    data-testid={`pin-tile-body-${pin.id}`}
    sx={{ maxHeight: PIN_TILE_BODY_MAX_HEIGHT, overflow: "auto" }}
  >
    {children}
  </Box>
  ```

  This is the layout `sx` the detail page already uses (`overflow: "auto"`), not styling. The theme's focus ring applies to the region. The loading and error states are unchanged. The stories show a tall chart scrolling within the cap.

### `apps/web/src/components/FavoritePins.component.tsx`

- `FavoritePinsUIProps` gains:
  ```ts
  /** #1081: renders one tile; defaults to PinTileUI over the item. */
  renderTile?: (item: FavoritePinItem) => React.ReactNode;
  ```
  The grid, cap and empty state are unchanged. The stories keep the default.
- New container in the same file (the allowed second component):
  ```ts
  export const FavoritePins: React.FC;
  ```
  - It reads `sdk.portalResults.list({ favorite: "true", sortBy: "created", sortOrder: "desc", limit: FAVORITE_PINS_MAX, offset: 0 })` in `DataResult`, with the shared loading state and an inline error with Retry (as `FavoriteStations`).
  - It maps each row to `{ pin: { id, title: name }, status: "ready" }` and passes `renderTile={(item) => <FavoritePinTile key={item.pin.id} result={rowById[item.pin.id]} />}`.

### `apps/web/src/views/Dashboard.view.tsx`

- `DashboardViewUIProps` loses `pinnedResults` and gains `favoritePins: React.ReactNode`, passed as the workbench's `pins`. The `PageSection "Pinned Results"` and its `Stack` wrapper are removed.
- The container renders `<FavoritePins />`, and drops `removeMutation`, `handleUnpin`, `useToast`/`useQueryClient` if unused, and the `PinnedResultsListConnected` import.

### `apps/web/src/components/PinnedResultsList.component.tsx` → `PinnedResultCard.component.tsx`

- `PinnedResultCardUI` (and its props type) moves to `components/PinnedResultCard.component.tsx` unchanged, and `PinnedResultsListView.view.tsx` imports it from there.
- `PinnedResultsListUI`, `PinnedResultsListConnected` and the old file are deleted.

### Help copy

- `packages/core/src/content/faq.util.ts`:
  - `:316`: pinned results are listed on the Pinned results page, and favorite pins show on the dashboard;
  - `:236` "How do favorites work?": add that starred pins show on the dashboard as live tiles.
- `packages/core/src/content/glossary.util.ts` `:397` and `:412-415`: "one click away from the dashboard" becomes "on the dashboard when you star them".
- `apps/web/src/utils/getting-started.util.ts` `:47`: "Pin any results worth keeping, and star the ones you want on your dashboard."
- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`: date, and a build note for the section. Tiles are `h3` cards, and each chart or map keeps its figure, summary and Show data, as on the pin's page.

## Migration

None: no schema change.

## Seed

None.

## TDD test plan

Run the web tests with `cd apps/web && npm run test:unit -- --testPathPattern <file>` and the core content tests with `cd packages/core && npm run test:unit -- --testPathPattern content/`.

### Shared content: `apps/web/src/__tests__/PinnedResultContent.test.tsx` (new)

- A text pin renders its markdown.
- A data pin renders its block with `blockRef {kind:"pin"}` (the registry stubbed).
- Each refusal renders its notice and `data-testid`, and `access-lost` prefers `dataRefusalMessage`.
- A refusal replaces the block.
- Axe on a block and on a notice. (5)

### Tile frame: `apps/web/src/__tests__/PinTile.test.tsx`

- Ready content renders inside a region named "<title> content" with `tabIndex=0`, capped at `PIN_TILE_BODY_MAX_HEIGHT`.
- Loading and error render no region.
- Axe on a ready tile with tall content. (3)

### Detail page: `PinnedResultDetail.test.tsx`, `PinnedResultDetail.container.test.tsx`

- Existing cases stay green, with no visible change.
- One added: the content area renders `PinnedResultContentUI`'s notice for a refusal. (1)

### Error boundary: `apps/web/src/__tests__/TileErrorBoundary.test.tsx` (new)

- It renders `children`.
- A child that throws calls `onError` once and renders nothing in its place, and a sibling outside the boundary still renders.
- Changing `resetKey` re-renders `children`.
- A thrown error is logged without the component's props. (4)

### Tile container: `apps/web/src/__tests__/FavoritePinTile.test.tsx` (new; SDK and `useInView` mocked)

- Out of view: the loading frame shows, and `portalResults.data` is called with `enabled: false`.
- In view: the content renders, and data is enabled for a data pin but not for text.
- Scrolling away after load keeps the content mounted.
- A refusal shows the detail page's notice inside the tile.
- A content child that throws shows "Couldn't load this result." with Retry. Retry remounts it, and it renders when it no longer throws.
- Axe on the ready and error states. (6)

### Section: `apps/web/src/__tests__/FavoritePins.test.tsx`

UI:
- `renderTile` is used for each item when given.
- The default still renders `PinTileUI`. (2)

Container (SDK mocked):
- It asks for `favorite=true`, `sortBy=created`, `sortOrder=desc`, limit 6.
- It renders one tile per row, titled by `name`.
- Loading and error come from `DataResult`, with Retry.
- With no rows, the teaching empty state shows.
- Axe on the populated section. (5)

### Dashboard: `DashboardView.test.tsx`, `DashboardWorkbench.test.tsx`

- The `favoritePins` slot renders under the "Favorite pins" `h2`, with tiles as `h3`s.
- There's no "Pinned Results" section.
- See-all is "All pinned results" → `/portal-results`.
- Axe. (3)

### Card move: `apps/web/src/__tests__/PinnedResultCard.test.tsx` (moved from `PinnedResultsList.test.tsx`)

- The `PinnedResultCardUI` cases move unchanged, and the `PinnedResultsListUI` cases are deleted with it.
- `PinnedResultsListView.test.tsx` stays green. (0 new)

### Content: `faq.util.test.ts`, `glossary.util.test.ts`, the getting-started tests

- The existing pinning tests stay green with the new copy. (0 new)

**Totals ≈ 29 cases.**

## Acceptance criteria

- [ ] The dashboard shows a **Favorite pins** section with up to 6 of the caller's favorite pins they can read, newest first. Each tile's title is an `h3` linking to `/portal-results/<id>`.
- [ ] Each tile renders its pin exactly as the pin's detail page does: the same chart, table, map or text, the same controls (refresh, Show data, map interaction, table paging), and the same data (as the pin's definer sees it).
- [ ] A tile's body is at most 320px tall. Taller content scrolls inside it, the body is reachable by keyboard as a named region, and the title opens the pin at full size.
- [ ] A pin that can't show data shows the same notice in its tile as on its page.
- [ ] Tiles below the fold show their loading frame and make no data or map-tile request until scrolled into view. Map tiles stay within the existing tile admission gate and per-user tile rate limit.
- [ ] A tile whose content throws shows "Couldn't load this result." with Retry, and the other tiles keep rendering.
- [ ] Starring or unstarring a pin elsewhere updates the section without a reload. An unpinned (deleted) pin disappears.
- [ ] With no favorite pins, the section shows only its icon and "No favorite pins yet" (no description or help link: user decision at review, to save vertical space). While its list loads or fails, it shows the shared loading state or an inline error with Retry.
- [ ] The section's "All pinned results" link opens `/portal-results`, unfiltered.
- [ ] The dashboard has no Pinned Results list any more, and the Pinned results page and pin pages are unchanged.
- [ ] The section and a tile of each kind pass `expectNoAxeViolations`.

## Risks & rollback

- **Capped tiles.** Widgets keep their detail-page heights (360–400px) inside a 320px body, so a chart or map scrolls a little within its tile. A map's scroll-zoom can capture the wheel while the pointer is over it, exactly as on the pin's page. The title link opens the full-size view.
- **The org viz-refresh budget (120/min).** Lazy loading and the 3-minute shared cache limit dashboard loads to the visible data tiles. A refused tile shows the budget refusal's text from the widget, exactly as the page would. Fail-closed per tile, with nothing invented.
- **The first error boundary.** It only wraps tile content. A throw outside a tile still reaches the app as today.
- **Rollback:** revert the PR. There's no data or contract change.

## Files touched

- New: `apps/web/src/utils/pin-content.util.ts`, `components/PinnedResultContent.component.tsx`, `components/TileErrorBoundary.component.tsx`, `components/FavoritePinTile.component.tsx`, `components/PinnedResultCard.component.tsx`
- Edit: `components/PinTile.component.tsx`, `stories/PinTile.component.stories.tsx`, `components/FavoritePins.component.tsx`, `views/Dashboard.view.tsx`, `views/PinnedResultDetail.view.tsx`, `views/PinnedResultsListView.view.tsx`, `utils/getting-started.util.ts`
- Delete: `components/PinnedResultsList.component.tsx`
- Edit: `packages/core/src/content/faq.util.ts`, `glossary.util.ts`, `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`
- Tests: as listed (new `PinnedResultContent`, `TileErrorBoundary`, `FavoritePinTile`, `PinnedResultCard`; edits to `FavoritePins`, `DashboardView`, `DashboardWorkbench`, `PinnedResultDetail*`; `PinnedResultsList.test.tsx` deleted). Storybook: a `TileErrorBoundary` story is optional, and `FavoritePins` stories are unchanged.

## Next step

`docs/DASHBOARD_FAVORITE_PIN_TILES.plan.md` slices this into three TDD commits on this branch:
1. extract `pin-content.util` and `PinnedResultContentUI`, and render it on the detail page (no visible change);
2. the capped `PinTileUI` body, `TileErrorBoundary`, `FavoritePinTile` and `FavoritePinsUI`'s `renderTile`;
3. the `FavoritePins` container in the dashboard, with the old section removed, the card moved, and the help copy and ACR updated.
