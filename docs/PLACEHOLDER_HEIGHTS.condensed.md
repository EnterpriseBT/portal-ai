# Chart and map placeholders keep the widget's height — Condensed design (#1212)

**Issue:** [EnterpriseBT/portal-ai#1212](https://github.com/EnterpriseBT/portal-ai/issues/1212) · Bug · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** A chart or map that scrolls far out of view is swapped for a placeholder meant to keep its height (#271), so a long portal session doesn't jump. The placeholder is seeded from the widget's `onHeight`, which reports only the drawing: the D3 sandbox iframe's rendered height, or the map canvas's fixed `MAP_HEIGHT`. Neither includes the figure around it: the title, summary, freshness bar, "Show data", the map's attribution, key hint and "Features in view" list. Measured on 2026-12-04: chart 475 px live vs 364 px placeholder, map 657 px vs 380 px. This changes `apps/web` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| D3 height report | `apps/web/src/modules/D3Widget/D3Widget.component.tsx:191` | `onRendered={(event) => onHeight?.(event.height)}`: the iframe's height only |
| D3 prop plumbing | `D3Widget.component.tsx:75, 114, 232, 238, 447` | `onHeight` on `D3WidgetProps` and `D3WidgetUIProps`, passed down |
| Map height report | `apps/web/src/modules/MapWidget/MapWidget.component.tsx:531` | `onHeight?.(MAP_HEIGHT)`: the canvas constant |
| Gates | `D3WidgetGate.component.tsx:26, 90, 134, 144, 150`; `MapWidgetGate.component.tsx:26, 88, 119, 143` | `lastHeight` state seeded at 360 / 400, set from `onHeight`, given to the placeholder and the Suspense fallback |
| Existing observer pattern | `apps/web/src/utils/use-scroll-overflow.util.ts` | `useLayoutEffect` + `ResizeObserver`, no-op where it's undefined |
| Test RO stub | `apps/web/src/__tests__/setup.ts:63-72` | a no-op global `ResizeObserver` for jsdom |

## Decision — where the height comes from

- **A. Widgets report their outer height.** Each widget measures its own figure and calls `onHeight`. That's two measurement sites, and every future widget has to remember to do the same.
- **B. The gate measures what it renders.** One hook observes the gate's own element while the live widget is mounted and records its height. Whatever the widget renders, including chrome added later, is counted.

**Chosen: B.** New `useLiveHeight(ref, active, seed)` in `apps/web/src/utils/use-live-height.util.ts`:
- a `ResizeObserver` on `ref` while `active` (in view);
- it records the element's `offsetHeight` when it's above 0, and returns the last value (the seed until measured);
- it records nothing while inactive, so the placeholder's own height never overwrites the measurement.

> **Changed in code review (#1213).** The gate measures only while the widget is in view **and ready**: `D3Widget`/`D3WidgetUI` and `MapWidget`/`MapWidgetUI` gain `onReady`. D3 fires it on the sandbox's `onRendered` or an error; the map fires it once its status isn't `loading`. Readiness resets when the widget leaves view. Without this, a remount's short loading state overwrote the drawn height. The hook reads the unrounded `getBoundingClientRect` height and measures from the observer's first callback, with no forced layout.

Both gates use it on their existing `frameRef`, and the `onHeight` prop is removed from `D3Widget`/`D3WidgetUI`/`MapWidget` (no compatibility alias). The seeds stay for the first view, before anything is measured. The Suspense fallback (#1131) uses the same value.

## Plan — 1 slice

**Files**
- New: `apps/web/src/utils/use-live-height.util.ts`.
- Edit: `D3WidgetGate.component.tsx`, `MapWidgetGate.component.tsx` (use the hook; drop `setLastHeight`/`onHeight`).
- Edit: `D3Widget.component.tsx`, `MapWidget.component.tsx` (remove `onHeight`).
- New: `release-notes/unreleased/1212-placeholder-heights.md` (`kind: fix`: "Charts and maps no longer make a portal conversation jump as you scroll past them.").

**Tests** (`cd apps/web && npm run test:unit -- --testPathPattern='use-live-height|D3WidgetGate|MapWidgetGate|D3Widget|MapWidget'`):
- `apps/web/src/__tests__/use-live-height.util.test.tsx` (new, a controllable fake `ResizeObserver`):
  - returns the seed before any measurement;
  - records a measured height while active;
  - ignores resizes while inactive;
  - ignores a 0 height;
  - disconnects on unmount.
- `modules/D3Widget/__tests__/D3WidgetGate.test.tsx`: after the live widget measures 475, scrolling out renders the placeholder at `475px`.
- `modules/MapWidget/__tests__/MapWidgetGate.test.tsx` (new): the same for the map (657), plus `expectNoAxeViolations` on the placeholder.
- Existing D3/Map widget tests pass with `onHeight` removed.

## Smoke (manual, against your dev stack)

1. In a portal, ask: "Draw a bar chart of these values, no data lookup needed: North 12, South 7, East 15, West 9." Then ask: "Show these sites on a map, no data lookup needed: Seattle 47.61,-122.33; Portland 45.52,-122.68; Boise 43.62,-116.20."
2. Read each live widget's height: `document.querySelector('[data-testid="d3-widget"]').getBoundingClientRect().height`, and the same for `map-widget`.
3. Scroll the conversation until each is swapped for its placeholder (`d3-widget-placeholder` / `map-widget-placeholder`). Expected: the placeholder's height equals the live height from step 2 (±1 px), and the content below doesn't move.
4. Scroll back. Expected: the live widget returns at the same height, with no jump.
5. Resize the window narrower while a chart is live, then scroll it out. Expected: the placeholder takes the new height.

## Out of scope

- **The table widget's gate:** a fixed 240 px seed, never measured (`TableWidgetGate.component.tsx:12, 56`). It's the same pattern but not part of this issue, so it can be a follow-up.
- **The first view's jump**, from the seed to the real height. Nothing has been measured yet at that point; remembering heights across mounts per block is a separate change.
