# Dashboard favorite pin tiles — Plan

**TDD-sequenced implementation of #1081:**
1. one pin content component shared by the detail page and the dashboard;
2. the capped, lazy, error-isolated tile;
3. the Favorite pins section in the dashboard, replacing the Pinned Results list.

Spec: `docs/DASHBOARD_FAVORITE_PIN_TILES.spec.md`. Discovery: `docs/DASHBOARD_FAVORITE_PIN_TILES.discovery.md`. Issue: #1081 (epic #1085). It builds on:
- #1123's `PinTileUI` and `FavoritePinsUI`;
- #1078's workbench `pins` slot (see-all already "All pinned results");
- #1072's pin favorites;
- #640's pin data path (`sdk.portalResults.data`, run as the definer).

All of these are on `epic/dashboard-redesign`.

Three slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1081-dashboard-favorite-pin-tiles`** (draft PR #1143 into the epic): one feature, one PR.

Run only the touched tests, through the npm scripts:

```bash
cd apps/web && npm run test:unit -- --testPathPattern <file>
cd packages/core && npm run test:unit -- --testPathPattern content/
```

Each slice: (1) write failing tests; (2) the smallest change to green them; (3) a focused run; (4) `npm run lint && npm run type-check` and `npm run format` at the boundary; (5) the next slice.

Sequencing rationale:
- **Slice 1** is a pure refactor: the detail page's content area becomes a shared component, with no visible change. Everything after it renders that component.
- **Slice 2** builds the tile pieces as leaves: the capped frame, the error boundary, the tile container and `renderTile`. Nothing on the dashboard uses them yet.
- **Slice 3** wires the section into the dashboard, removes the old list, moves the pin card, and updates the help copy and ACR in the same commit, so the copy never describes a section that isn't there.

---

## Slice 1 — The shared pin content

`PinnedResultContentUI` and its container render exactly what the detail page's content area renders today, and the detail page renders them.

**Files**

- New: `apps/web/src/utils/pin-content.util.ts`: `toContentBlock` and `REFUSAL_NOTICES`, moved from `PinnedResultDetail.view.tsx`.
- New: `apps/web/src/components/PinnedResultContent.component.tsx`: `PinnedResultContentUI` and `PinnedResultContent` (its container, reading the refusal from `sdk.portalResults.data(id, { enabled: type !== "text" })`).
- Edit: `apps/web/src/views/PinnedResultDetail.view.tsx`: renders `PinnedResultContentUI` inside its `PageSection data-testid="result-content"` and imports the moved helpers.
- Tests: new `apps/web/src/__tests__/PinnedResultContent.test.tsx`; edit `PinnedResultDetail.test.tsx`.

**Steps**

1. **Tests first.**
   - The spec's shared-content cases (5): a text pin renders its markdown; a data pin renders with `blockRef {kind:"pin"}` (registry stubbed); each refusal's notice and `data-testid`, with `access-lost` preferring the server message; a refusal replaces the block; axe on a block and on a notice.
   - The detail-page case (1): its content area shows the shared notice for a refusal.

   Run them and see them fail.
2. **Implement.** Move the helpers, write the UI component (the same JSX as `PinnedResultDetail.view.tsx:244-260`) and the container, and swap the detail page's inline block for the UI component. Run the tests again, plus the existing `PinnedResultDetail.test.tsx` and `PinnedResultDetail.container.test.tsx`; they should pass.
3. Lint, type-check and format.

**Done when:** the 6 new cases and every existing detail-page test pass, and the detail page renders the same DOM (the same test ids and notice text).

**Risk:** the detail tests may query the content by structure. Keep `data-testid="result-content"` on the page's section, and keep the refusal test ids.

---

## Slice 2 — The tile: capped body, lazy content, error boundary

The leaf pieces of a live tile. Nothing on the dashboard renders them yet.

**Files**

- Edit: `apps/web/src/components/PinTile.component.tsx`: `PIN_TILE_BODY_MAX_HEIGHT = 320`. Ready `children` render in a named, focusable region capped at that height (`overflow: auto`).
- Edit: `apps/web/src/stories/PinTile.component.stories.tsx`: a tall chart scrolling within the cap.
- New: `apps/web/src/components/TileErrorBoundary.component.tsx`: `onError`, `resetKey`. It renders nothing once failed and logs the error without props.
- New: `apps/web/src/components/FavoritePinTile.component.tsx`: `useInView` with `seen` latched. It renders `PinTileUI` in `loading` until seen, `ready` with `<TileErrorBoundary><PinnedResultContent/></TileErrorBoundary>`, or `error` with Retry (clears `failed`, bumps `attempt`).
- Edit: `apps/web/src/components/FavoritePins.component.tsx`: optional `renderTile`, defaulting to `PinTileUI`.
- Tests: `PinTile.test.tsx`, new `TileErrorBoundary.test.tsx`, new `FavoritePinTile.test.tsx`, `FavoritePins.test.tsx` (UI part).

**Steps**

1. **Tests first.** The spec's cases:
   - **Tile frame (3):** the ready region is named "<title> content", has `tabIndex=0` and is capped; loading and error have no region; axe with tall content.
   - **Error boundary (4):** children render; a throwing child calls `onError` once and renders nothing while a sibling still renders; a `resetKey` change re-renders the children; the log omits props.
   - **Tile container (6, with `useInView` and the SDK mocked):**
     - out of view: loading, with data `enabled: false`;
     - in view: the content renders, with data enabled for a data pin but not for text;
     - scrolling away after load keeps the content;
     - a refusal shows the detail page's notice;
     - a throwing content child shows the error with Retry, and Retry remounts it;
     - axe on the ready and error states.
   - **`FavoritePinsUI` (2):** `renderTile` is used when given; the default still renders `PinTileUI`.

   Run them and see them fail.
2. **Implement** the four pieces. Run the tests again; they should pass, along with the existing `PinTile` and `FavoritePins` tests.
3. Lint (the class component's file follows the component-file policy: one pure component), type-check and format.

**Done when:** the 15 cases pass, `component-axe.guard.test.ts` passes for the two new component files, and no view imports them yet.

**Risks:**
- jsdom has no `IntersectionObserver`, and `useInView` returns true there. The tile test mocks `use-in-view.util` to drive both states.
- A boundary test logs React's own error to the console. Silence `console.error` in that test only, and assert the boundary's log separately.

---

## Slice 3 — Favorite pins on the dashboard

The section container in the workbench's `pins` slot. The old Pinned Results list goes, the pin card moves to its own file, and the help copy and ACR are updated.

**Files**

- Edit: `apps/web/src/components/FavoritePins.component.tsx`: the `FavoritePins` container. It lists `favorite=true`, created desc, limit `FAVORITE_PINS_MAX`, in `DataResult` (with an inline error and Retry), with `renderTile` → `FavoritePinTile`.
- Edit: `apps/web/src/views/Dashboard.view.tsx`: `favoritePins` replaces `pinnedResults`, passed as `pins`. The Pinned Results `PageSection`, `handleUnpin`, `removeMutation` and unused imports are removed.
- New: `apps/web/src/components/PinnedResultCard.component.tsx`: `PinnedResultCardUI`, moved unchanged. Edit `views/PinnedResultsListView.view.tsx`'s import.
- Delete: `apps/web/src/components/PinnedResultsList.component.tsx`.
- Edit: `packages/core/src/content/faq.util.ts` (`:316`, `:236`), `glossary.util.ts` (`:397`, `:412-415`), `apps/web/src/utils/getting-started.util.ts` (`:47`), `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (date and build note).
- Tests:
  - edit `FavoritePins.test.tsx` (container), `DashboardView.test.tsx` and `DashboardWorkbench.test.tsx`;
  - move the `PinnedResultCardUI` cases from `PinnedResultsList.test.tsx` to a new `PinnedResultCard.test.tsx`, and delete the old test file;
  - the existing content pinning tests.

**Steps**

1. **Tests first.**
   - **Section container (5):** the list params; one tile per row titled by `name`; loading and error from `DataResult`, with Retry; the empty state; axe on the populated section.
   - **Dashboard (3):** the `favoritePins` slot under the "Favorite pins" `h2` with `h3` tiles; no "Pinned Results" section; see-all "All pinned results" → `/portal-results`, plus axe.
   - **Card move:** the `PinnedResultCard.test.tsx` cases, unchanged.

   Run them and see them fail.
2. **Implement** the container, the dashboard wiring, the removal and the move. Run the tests again, plus `PinnedResultsListView.test.tsx`; they should pass.
3. **Docs sync.** Update the FAQ, glossary and getting-started copy, and the ACR note. Rerun the core content tests and the getting-started tests, then rebuild core (`npm run build --workspace @portalai/core`).
4. Lint, type-check and format.
5. **Dev-stack check.** In the e2e fixture:
   - create a chart, a table and a text pin from a portal, and star them;
   - the dashboard shows each tile like its pin page, with tall content scrolling inside the 320px body;
   - below-the-fold tiles make no `/data` request until scrolled to;
   - unstarring elsewhere removes a tile without a reload.

**Done when:**
- the 8 new cases, the moved card tests and the content pinning tests pass;
- the dev-stack check holds;
- no file imports `PinnedResultsList.component`.

**Risk:** `DashboardView.test.tsx` passes `pinnedResults` today, so its default props change to `favoritePins`.

---

## Sequence summary

| Slice | Lands | Gating check |
|---|---|---|
| 1 | `pin-content.util`, `PinnedResultContentUI` and its container, rendered on the detail page | 6 new cases; existing detail-page tests unchanged |
| 2 | Capped `PinTileUI` body, `TileErrorBoundary`, `FavoritePinTile`, `renderTile` | 15 cases; axe guard |
| 3 | `FavoritePins` container in the dashboard, old list removed, card moved, help copy and ACR | 8 cases, moved card tests, content pinning tests; dev-stack check |

Totals: 29 cases, matching the spec.

## Cross-slice notes

- **No API, contract or database change.** Core changes only in slice 3's content copy, so rebuild core after it.
- **One request per pin.** The tile's refusal read and the widget's live read share `queryKeys.portalResults.data(id)`. Don't add another fetch.
- **Cache.** Starring and unstarring (`favoriteKeys({type:"pin"})`) and unpinning (`pinDeleteKeys()`) already invalidate the lists the section reads. No new invalidation.
- **Component-file policy.** `FavoritePinTile` and `TileErrorBoundary` each hold one component. `FavoritePins.component.tsx` holds the UI and its container. `PinnedResultContent.component.tsx` holds the UI and its container.
- **Docs sync (CLAUDE.md "Keeping Documentation in Sync").** The FAQ, glossary, getting-started and ACR, all in slice 3. No tool or prompt surface changes.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on this branch: slice 1 first, tests first, one commit per slice.
