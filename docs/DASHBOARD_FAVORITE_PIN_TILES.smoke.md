# dashboard-favorite-pin-tiles — Smoke Suite

Manual smoke test for [#1081](https://github.com/EnterpriseBT/portal-ai/issues/1081): the dashboard's **Favorite pins** section. Each tile renders its pin as the pin's detail page does, in a 320px body that scrolls, loads lazily, and contains its own failures. **Branch under test:** `feat/1081-dashboard-favorite-pin-tiles` (PR [#1143](https://github.com/EnterpriseBT/portal-ai/pull/1143), into `epic/dashboard-redesign`).

Steps are agent-walkable unless tagged `— manual` (needs a human) or `— backend`. The dashboard is at `/`.

## Preflight

### Environment

- [ ] `git checkout feat/1081-dashboard-favorite-pin-tiles && git pull --ff-only`
- [ ] `npm install && npm run build --workspace @portalai/core`: no migration.
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).

### Fixtures

- [ ] Signed in as the e2e owner in **e2e-fixture**.
- [ ] Three pins from a Playground portal over a "Regional sales" entity (region, revenue: North 120, South 95, East 140, West 80):
  - **Revenue by region chart** (a bar chart; the visualize pack needs a tier that includes it, such as enterprise);
  - **Regional sales table** (a data table);
  - **Regional sales summary** (the assistant's text answer).

  Create them with the agent if missing (`npx portalai org set-tier <org> enterprise --env local --yes` for the chart, then set it back to `standard`).
- [ ] Star all three on `/portal-results`.

### Reset between runs

- [ ] Re-star any pin a step unstarred. Delete any throwaway pin a step created.

## §1 — The section

- [ ] Open `/`. A **Favorite pins** `h2` sits under Favorite stations, with one tile per starred pin, newest pinned first.
- [ ] Each tile's title is an `h3` link to `/portal-results/<id>`. Clicking **Regional sales table**'s title opens that pin's page.
- [ ] The section's **All pinned results** link opens `/portal-results` with the Favorites toggle off.
- [ ] There's no "Pinned Results" list on the dashboard any more.
- [ ] Star 7 pins (pin more results if needed). The section shows exactly 6, the 6 most recently created.

## §2 — A tile behaves like its pin's page

- [ ] **Chart:** the tile shows the chart named "Revenue by Region", its summary line, **Show data** and the refresh button. Pressing **Show data** in the tile shows the rows (East 140, North 120, South 95, West 80), as on the pin's page.
- [ ] **Table:** the tile shows the same table as the pin's page, with its search field. Typing "North" filters it to one row.
- [ ] **Text:** the tile shows the summary's text, formatted as on its page.
- [ ] Open each pin's page and compare it with its tile: the same content, controls and data.
- [ ] A map pin's tile renders the map at the pin's saved view, pans and zooms as on its page, and offers Show data and its feature list. — manual (needs geo data and a map pin)

## §3 — The capped body

- [ ] The chart tile's body is 320px tall, and the chart (taller than that) scrolls inside it. The text and table tiles, when shorter, aren't padded out. Tiles in one row share the row's height.
- [ ] Tab through the section. Each tile's body takes focus (a visible ring), and its accessible name is "<pin name> content". Arrow keys scroll it.
- [ ] A screen reader announces each tile's body as a region named "<pin name> content". — manual

## §4 — Lazy loading

- [ ] Narrow the window to about 240px tall and reload `/` (devtools → Network, filter `/data`). The tiles below show "Loading <name>…", and no `/api/portal-results/<id>/data` request is made.
- [ ] Scroll the section into view. One `/data` request is made each for the chart and the table, none for the text pin, and the tiles render.
- [ ] With a map pin starred, no `/api/portal-map/tiles/…` request is made until its tile is in view. — manual (needs a map pin)

## §5 — Failure states

- [ ] Block `GET /api/portal-results/<chart id>/data` with a response of `403 {"code":"PORTAL_RESULT_DATA_UNAVAILABLE","message":"x"}` (devtools → request override, or a Playwright route) and reload. The chart tile shows "This pin's data isn't available.", the same notice as the pin's page, and the other tiles render.
- [ ] Block `GET /api/portal-results?…favorite=true…` and reload. The section shows an inline error with **Retry**. Unblock and press Retry: the tiles load.
- [ ] A tile whose content throws shows "Couldn't load this result." with Retry, and the other tiles keep rendering. — manual (needs a renderer forced to throw; held by `FavoritePinTile.test.tsx`)

## §6 — Live updates and lifecycle

- [ ] Unstar **Regional sales summary** on `/portal-results`, then return to `/` through the sidebar (no reload). Its tile is gone.
- [ ] Re-star it and return. Its tile is back.
- [ ] Delete (unpin) a starred throwaway pin from its page, then return to `/`. Its tile is gone without a reload.

## §7 — Empty state

- [ ] Unstar every pin. The section shows only the pin icon and "No favorite pins yet": no description, help link or button.

## §8 — Docs and the pin page

- [ ] Each pin's page (`/portal-results/<id>`) looks and works as before this branch: header, actions, content.
- [ ] Help → FAQ → "How do favorites work?" mentions the Favorite pins section ("six most recently created favorite pins as live tiles"). "How do I save results from a portal session?" says starred pins show on the dashboard.
- [ ] Help → Glossary → **Pinned Result** says pins are on the Pinned Results page, and on the dashboard when starred.
- [ ] Help → Getting started → the dashboard step says to star the pins you want as live tiles on your dashboard.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/pin ids):
