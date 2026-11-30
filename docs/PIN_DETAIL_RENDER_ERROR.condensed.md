# Pin detail render error — Condensed design (#1144)

**Issue:** [EnterpriseBT/portal-ai#1144](https://github.com/EnterpriseBT/portal-ai/issues/1144) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A pinned result whose stored content its renderer can't draw (e.g. a data table whose `columns` isn't an array) throws while rendering. On its detail page nothing catches that, so the error reaches the router's root error page: the header goes too, and with it Unpin, Rename and Tags. The same pin's dashboard tile already contains the failure (#1081). This contains it on the detail page the same way: the header stays, and the content area shows the tile's error with Retry. `apps/web` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The boundary | `apps/web/src/components/TileErrorBoundary.component.tsx` | Class boundary: `onError` once on a render error, renders nothing once failed; a new `resetKey` clears it. Logs "Dashboard tile failed to render" (the error only, never props) |
| Its use on the tile | `apps/web/src/components/FavoritePinTile.component.tsx:45` | `failed` + `attempt` state; `PinTileUI` shows "Couldn't load this result." with a Retry that bumps `attempt` |
| Detail page UI | `apps/web/src/views/PinnedResultDetail.view.tsx:88` (`PinnedResultDetailUI`) | `PageHeader` (name, star, Unpin, More actions, tags), then `PageSection data-testid="result-content"` rendering `PinnedResultContentUI` unguarded (`:207`) |
| Container | same file, `:225` (`PinnedResultDetailView`) | `DataResult` around the UI; the result comes from the pin query |
| Root error page | `apps/web/src/routes/__root.tsx` (`errorComponent`) | Where the render error lands today |

## Decision — wrap the content area, reuse the boundary as is

- **Where:** inside `PinnedResultDetailUI`'s content `PageSection`, around `PinnedResultContentUI` only. The header stays outside, so its actions keep working.
- **What shows:** on a caught error, the section renders `StatusMessage variant="error"` "Couldn't load this result." (the tile's words) and a Retry button. Retry remounts the content (a new `resetKey`), as the tile's does; it doesn't refetch, since the server answered fine and the fault is in rendering.
- **State:** the failure is local UI state in `PinnedResultDetailUI` (the Component File Policy allows the state of its own interaction), tied to the content that threw: another pin, or this one refetched with new content, gets a fresh attempt. A data refusal outranks it (the refusal replaces the content and says why). Retry clears it, which remounts the content.
- **Focus:** Retry unmounts itself, and whether the content then draws isn't known until its data arrives (it renders a loading state first). So Retry moves focus to a named region around the content area (`<pin name> content`, focusable by script only), which never unmounts: focus is never lost to the page's start (WCAG 2.4.3), and the next Tab reaches Retry or the content. Predicting the outcome (a timer, or the boundary's mount) proved wrong in a real browser.
- **Help:** a troubleshooting entry, "A pinned result shows \"Couldn't load this result.\"", with its cause and fix (Retry; else save it again from its portal and unpin the broken one).
- **The boundary:** reused unchanged in behaviour. Its log line and comment stop saying "dashboard tile": "A pinned result failed to render", and the comment names both users. A rename (`PinRenderBoundary`) was considered and dropped: two callers, both pins, and the name still reads right for a tile.

## Plan — 1 slice

**Files**
- Edit: `apps/web/src/views/PinnedResultDetail.view.tsx` (boundary + error/Retry in the content section; failure tied to content; focus after Retry).
- Edit: `packages/core/src/content/troubleshooting.util.ts` (the entry).
- Edit: `apps/web/src/components/TileErrorBoundary.component.tsx` (log line and comment).

**Tests** (`npm run test:unit -- --testPathPattern …` in `apps/web`)
- `PinnedResultDetail.test.tsx`: content that throws (a data table with `columns: 5`) → the header (name, Unpin, More actions) is still there; the section shows "Couldn't load this result." and Retry; no throw escapes. Retry remounts: with content fixed by a rerender, the table shows. Axe on the error state.
- `TileErrorBoundary.test.tsx`: the log line's new wording.
- `FavoritePinTile` / `FavoritePins` tests unchanged (their behaviour doesn't move).

## Smoke (manual, against your dev stack)

1. Pin a data-table result from a portal (or use an existing one) and note its id.
2. Corrupt it: `update portal_results set content = jsonb_set(content, '{columns}', '5'::jsonb) where id = '<pin id>';`
3. Open `/portal-results/<pin id>`. Expected: the page keeps its header (name, star, Unpin, More actions, tags); the content area reads "Couldn't load this result." with Retry; the tab title is the pin's name, not "500 · Portals AI".
4. Press Retry with the keyboard. Expected: the error shows again (the content is still corrupt), still contained; focus is on the "<pin name> content" region, and the next Tab reaches Retry.
5. Unpin from the header. Expected: it works, and the page leaves as it does for any unpin.
6. With a healthy pin, open its page. Expected: unchanged; no error block.

## Out of scope

- Validating or repairing stored content (the server serves what it stored; renderers are where shapes are read).
- Boundaries on other surfaces that render pins (portal session blocks), which the issue doesn't report.
