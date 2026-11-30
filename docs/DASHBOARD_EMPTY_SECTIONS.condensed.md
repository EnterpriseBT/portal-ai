# Dashboard empty sections — Condensed design (#1148)

**Issue:** [EnterpriseBT/portal-ai#1148](https://github.com/EnterpriseBT/portal-ai/issues/1148) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The dashboard's empty sections are uneven. Browse by tag explains itself with a sentence and a Help chip (`emptyListHelp`, #1059). Favorite stations and Favorite pins show only a title, Recent portals has text but no chip, and Needs attention's "All clear" has no chip. The Needs attention section also wears a suitcase icon. Touches `apps/web` only.

## Current shape

| Piece | Location | Note |
|---|---|---|
| The explainer map | `apps/web/src/utils/empty-list-help.util.ts:34` (`EMPTY_LIST_HELP`), `:123` (`emptyListHelp`) | One sentence + FAQ question per list; builds `{description, helpLink, linkComponent}` for `EmptyState` |
| Its guard | `apps/web/src/__tests__/empty-list-help.util.test.ts:15` | Pins the key list; each FAQ must exist; one sentence ≤110 chars; no role words |
| Its test helper | `apps/web/src/__tests__/empty-list-help.assert.ts` (`expectEmptyListHelp`) | Asserts the sentence and the link's href |
| The reference use | `apps/web/src/components/BrowseByTag.component.tsx:101` | `<EmptyState … {...emptyListHelp("tags")} />` |
| Favorite stations, empty | `apps/web/src/components/FavoriteStations.component.tsx:43` | Title only |
| Favorite pins, empty | `apps/web/src/components/FavoritePins.component.tsx:50` | Title only, by #1081's choice (comment says why) |
| Recent portals, empty | `apps/web/src/components/DashboardRecentPortals.component.tsx:51` | Inline two-sentence description, no chip |
| Needs attention, All clear | `apps/web/src/components/NeedsAttention.component.tsx:41` | Inline description, no chip |
| Section icon | `apps/web/src/components/DashboardWorkbench.component.tsx:122` | `IconName.Work`; `IconName.Warning` exists in core's `Icon` |

## Decision — four dashboard entries in `EMPTY_LIST_HELP`

Writing the props inline in each component would skip the guard (a renamed FAQ becomes a dead chip). The existing `favorites` entry reads the same on both sections and says nothing about how to fill them. Each chip asks about its section's object (a station, a pinned result), not about favorites. So: add four keys to `EmptyList`, named for the section, and have each placeholder spread `emptyListHelp(<key>)`.

| Key | Sentence | FAQ |
|---|---|---|
| `favoriteStations` | the Stations page's sentence, then "Your starred stations show here." | "What is a Station and why do I need one?" |
| `favoritePins` | the Pinned results page's sentence, then "Your starred pinned results show here, live." | "How do I save results from a portal session?" |
| `recentPortals` | "A portal is a conversation with a station's data; your most recent ones show here." | "What's the difference between a portal and a portal result?" |
| `needsAttention` | "None of your jobs are running, failed or waiting on you." (unchanged) | "What are jobs?" |

The favorites entries reuse their list page's sentence (one shared constant each) and add a `hint` sentence; the guard holds each sentence to one, ≤110 chars, and the two together to ≤220. The hints describe the section ("Your starred … show here") rather than promise every star lands there, since each section shows at most six. Recent portals' text was two sentences, so it's reworded as one with the same meaning. #1081's comment in `FavoritePins` is replaced by one naming #1148. The icon becomes `IconName.Warning`.

## Plan — 1 slice

**Files**
- Edit: `apps/web/src/utils/empty-list-help.util.ts` (four keys + entries, a `#1148` comment).
- Edit: `FavoriteStations.component.tsx`, `FavoritePins.component.tsx`, `DashboardRecentPortals.component.tsx`, `NeedsAttention.component.tsx` (spread `emptyListHelp`).
- Edit: `DashboardWorkbench.component.tsx` (`IconName.Warning`).
- Stories: the dashboard stories pick the copy up through the components; no story change unless a snapshot pins text.

**Tests** (`npm run test:unit -- --testPathPattern …` in `apps/web`)
- `empty-list-help.util.test.ts`: the key list gains the four; the per-key checks run over them.
- `FavoriteStations.test.tsx`, `FavoritePins.test.tsx`, `DashboardRecentPortals.test.tsx`, `NeedsAttention.test.tsx`: the empty state calls `expectEmptyListHelp(<key>)`; axe still runs on it.
- `DashboardWorkbench.test.tsx`: the Needs attention section renders the warning icon, asserted through MUI's own `data-testid="WarningIcon"` inside that section (core's `Icon` adds no test id).

## Smoke (manual, against your dev stack)

1. As a user with no favorites, portals or jobs, open the dashboard. Expected: Favorite stations reads "A station bundles the views, connectors and tool packs a portal session works with. Your starred stations show here." with a "What is a Station and why do I need one?" chip; Favorite pins reads "A pinned result is a chart, table, map or answer kept from a portal session. Your starred pinned results show here, live." with a "How do I save results from a portal session?" chip.
2. Recent portals reads "A portal is a conversation with a station's data; your most recent ones show here." with a chip "What's the difference between a portal and a portal result?".
3. Needs attention reads "All clear", "None of your jobs are running, failed or waiting on you." and a "What are jobs?" chip; its header shows a warning icon, not a suitcase.
4. Click each chip. Expected: Help opens on the FAQ tab with that entry expanded and scrolled to, without a full reload.
5. Favorite a station, pin and open a portal. Expected: those sections show their content; no chip appears among it.

## Out of scope

- The sections' data, behaviour and layout; new FAQ entries; the empty states on the Stations, Pinned results and Jobs pages.
- The ACR: a Help link and an icon swap change no criterion's conformance (#1083's 1.3.1 / 4.1.2 note still holds).
