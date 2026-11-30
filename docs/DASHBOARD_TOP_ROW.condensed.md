# Dashboard top row — Condensed design (#1150)

**Issue:** [EnterpriseBT/portal-ai#1150](https://github.com/EnterpriseBT/portal-ai/issues/1150) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** Recent portals, the dashboard's most-used section, sits below two full-width sections and far from Favorite stations, which it belongs with. This moves it beside stations, right under the Start box, and turns the station cards into compact rows. It also fixes the empty-state heading level #1149's review found. Touches `apps/web` and two small additions in `packages/core` (one more package than the ticket's sizing assumed; still no contract change).

## Current shape

| Piece | Location | Note |
|---|---|---|
| Layout | `apps/web/src/components/DashboardWorkbench.component.tsx:40` | 5-column `PageGrid`: start, stations, pins full width; then Recent portals + Browse by tag stacked in the left 3, Needs attention in the right 2 |
| Station card | `apps/web/src/components/FavoriteStationCard.component.tsx` | `DetailCard` (`h3` title link), description, "Last portal …", Launch gated by `launchGate`, `pendingGate(launching, "Launching…")` |
| Station list | `apps/web/src/components/FavoriteStations.component.tsx` | `CardList` of cards, 3 columns; `FAVORITE_STATIONS_DASHBOARD_MAX` = 6 |
| Compact rows | `packages/core/src/ui/LinkList.tsx` | One line per row: name, trailing detail, row action beside the link; Recent portals uses it |
| Empty state | `packages/core/src/ui/EmptyState.tsx:75` | Title always an `h2`: a sibling of the dashboard section's own `h2` |
| Stories | `apps/web/src/stories/DashboardWorkbench.component.stories.tsx`, `FavoriteStations.component.stories.tsx`, `FavoriteStationCard.component.stories.tsx`, `dashboard-fixtures.ts` | #1123's pure-UI stories |

## Decisions

**Station rows: extend `LinkList`, drop the card.** A new web row component would need the description clamp in an `sx`, which `apps/web` may not write (styling lives in core/theme). So `LinkList` gains an optional `description` on each item: a second line under the name, cut to one line with an ellipsis (MUI `noWrap`), its full text as the line's `title`. When any row has a description, a row without one holds an empty (`aria-hidden`) line, so rows stay even without a fixed height. The full text is mouse-only; keyboard and touch users read it on the station's page, one link away (recorded in the ACR). A station row is then name + description, trailing "Last portal …", and Launch as the row action. Launch is a `GatedButton` labelled "Launch" with `aria-label` "Launch <name>" (row actions name their row, #794; the visible word stays in the name). The gate, Launching… and a refused launch's reason behave as on the card. `FavoriteStationCard` (component, test, story) is deleted, since nothing else uses it. Rows aren't headings, as in Recent portals; the ACR's #1080 note changes to match.

**Layout.** Row 1 under the start box: Favorite stations in the left 3 columns, Recent portals in the right 2. Then Favorite pins full width. Then Browse by tag in the left 3 and Needs attention in the right 2. Reading order is the visual order (left, then right, row by row), so at phone width the stack is start, stations, portals, pins, tags, attention. Putting portals first on a phone would need them first in the DOM, so on the left on desktop too; the Storybook review settles which (a story shows each), never a CSS `order` that splits visual and reading order.

**Empty-state headings.** `EmptyState` gains `headingLevel?: 2 | 3 | 4` (default 2, as `DetailCard` has one). Every dashboard section's empty state passes 3: Favorite stations, Favorite pins, Recent portals, Browse by tag, Needs attention.

## Review outcome (Storybook, slice 2)

- Stations stay first: left on desktop, first at phone width. The temporary `portalsFirst` variant is removed.
- At phone width a `LinkList` row's trailing detail drops under the name, so names aren't cut.
- Rows stay even without a fixed height: when any row has a description, a row without one holds an empty line.
- Launch is outlined.
- Browse by tag holds its list's place with an empty-state block until a tag is pressed, like the other sections' empty states.
- Sections side by side share one height: `PageSection` gains `fillHeight`, which `WorkbenchSectionUI` always passes, so in both shared rows the shorter section stretches to match (its content stays at the top).

## Plan — 3 slices

1. **Core.** `LinkList` item `description` (clamped, `title`), `EmptyState` `headingLevel`. Tests: `packages/core/src/__tests__/ui/LinkList.test.tsx` (second line, title, clamp style present, axe), the `EmptyState` test (level 2 default, 3 when passed). Rebuild core.
2. **Web UI + stories (the Storybook checkpoint).** `FavoriteStationsUI` renders a `LinkList`; `DashboardWorkbenchUI` takes the new rows; the five empty states pass `headingLevel={3}`; delete `FavoriteStationCard*`; stories: the workbench (filled, empty, long descriptions, phone width, and a portals-first variant), Favorite stations (rows, gated, launching, long description). Tests: `FavoriteStations.test.tsx` (row link, description, Last portal, Launch name and gates, axe), `DashboardWorkbench.test.tsx` (row 1 holds stations then portals; tags and attention at the bottom; reading order), each section's empty-state test asserts an `h3`. **Stop here for your review in Storybook (`npm run storybook`, web :7007).**
3. **Review follow-ups + docs.** Whatever the review changes (phone order, widths, clamp). ACR evaluated-build note: #1080's row (rows, not `h3` cards; Launch named by its station) and 1.3.1 for the empty-state headings.

## Smoke (manual, against your dev stack)

1. At desktop width, open the dashboard with a few favorite stations and portals. Expected: under the Start box, Favorite stations (left) and Recent portals (right) are both visible without scrolling.
2. Each station row shows its name (a link to the station), a one-line description, "Last portal …" and an outlined Launch. A station with a long description, or none, has the same row height; a long one ends in "…" and shows the full text on hover. The two sections in each shared row end at the same height.
3. Launch from a row. Expected: it reads "Launching…" and opens a portal in that station. With launching refused, the button stays focusable and gives the reason.
4. Below: Favorite pins full width, then Browse by tag (left) and Needs attention (right). With tags but none pressed, Browse by tag shows a placeholder under its chips ("No tag picked", "Press a tag to list everything you can see that has it.", and a "How do tags work?" chip); pressing a tag replaces it with the matches, pressing it again brings it back.
5. Delete a portal from Recent portals and unfavorite a station. Expected: both sections update without a reload.
6. With no favorites, portals, tags or jobs, a screen reader's headings list shows each section's `h2` with its empty title as an `h3` under it.
7. At 390px wide: one column (start, stations, portals, pins, tags, attention); station and portal names aren't cut, with the trailing detail under the name; no horizontal scroll.

## Out of scope

- Needs attention as a strip shown only when non-empty; linking "Last portal" to its portal (a story may try it; not required).
- What each section fetches; the Stations and Pinned results pages.
