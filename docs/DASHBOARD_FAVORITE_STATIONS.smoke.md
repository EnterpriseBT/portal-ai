# dashboard-favorite-stations — Smoke Suite

Manual smoke test for [#1080](https://github.com/EnterpriseBT/portal-ai/issues/1080): the dashboard's **Favorite stations** section, each card's "Last portal" from `GET /api/stations?include=lastPortal`, and Launch through the shell launcher. **Branch under test:** `feat/1080-dashboard-favorite-stations` (PR [#1141](https://github.com/EnterpriseBT/portal-ai/pull/1141), into `epic/dashboard-redesign`).

Steps are agent-walkable unless tagged `— manual` (needs a human) or `— backend` (an API, DB or Swagger check outside the page). The dashboard is at `/`.

## Preflight

### Environment

- [ ] `git checkout feat/1080-dashboard-favorite-stations && git pull --ff-only`
- [ ] `npm install && npm run build --workspace @portalai/core`
- [ ] `cd apps/api && npm run db:migrate`: applies **`0144_portals-org-creator-station-index`** (`npm run dev` seeds but doesn't migrate).
- [ ] `npm run dev` boots cleanly (API :3001, web :3000).

### Fixtures

- [ ] Signed in as the e2e owner in the **e2e-fixture** org (`npm run --workspace @portalai/e2e e2e:auth`, then switch org if needed). Its stations include **Administrate** and **Playground**.
- [ ] The e2e member identity (`e2e:use member`) is available for §5.

### Reset between runs

- [ ] Unstar every station on `/stations` (Favorites toggle on, then unstar each) to get back to the empty state. Portals created by Launch can stay: each walk only moves "Last portal" forward.

## §1 — The section and its cards

- [ ] Star **Playground** and **Administrate** on `/stations`, then open `/`. A **Favorite stations** `h2` sits under the start box, with one card per starred station, **Administrate** before **Playground** (by name).
- [ ] Each card's title is an `h3` link to `/stations/<id>`. Clicking **Playground**'s title opens that station's page.
- [ ] Each card reads "Last portal <relative time>" where you have a portal in that station, or "No portals yet" where you have none.
- [ ] With 7 or more stations starred (create throwaway stations if needed, named "Smoke 1"…), the section shows exactly 6 cards, the first 6 by name.
- [ ] The section's **All stations** link (top right) opens `/stations` with the Favorites toggle **off**: every station is listed.

## §2 — Last portal

- [ ] Note **Playground**'s "Last portal" text. Press **Launch** on its card. A new portal opens in Playground (the URL is `/portals/<id>`, and its header names Playground).
- [ ] Press the browser's Back button. Without a reload, **Playground** reads "Last portal just now".
- [ ] Open an older portal in **Administrate** from `/stations/<id>` (its Portals list), then come back to `/`. **Administrate** reads "Last portal just now".
- [ ] On `/`, delete the newest portal in a station where it's your **only** portal (create one with Launch first if needed) from **Recent portals** → Delete → Confirm. That station's card switches to "No portals yet" without a reload.

## §3 — Launch

- [ ] Press **Launch** on one card. While the portal is being created, that card's button reads "Launching…", and the other card's Launch is unavailable, described as "Starting a portal…". (The window is short; a throttled network in devtools makes it visible.)
- [ ] During that window, click the other card's Launch. Nothing else starts: exactly one new portal is created (check **Recent portals** after it opens).
- [ ] Start a portal from the header's **Open Portal** button while on `/` (throttled). Every card's Launch is unavailable ("Starting a portal…"), and no card says "Launching…".

## §4 — Live updates

- [ ] With `/` open, star a third station from the command palette or the sidebar's Favorites, or on `/stations` in another tab and refocus. The card appears without a reload.
- [ ] Unstar **Administrate** on its station page, then return to `/`. Its card is gone.

## §5 — Permissions and visibility

- [ ] As the e2e **member**, star a station the member can read, then open `/`. The card shows the member's own "Last portal" (or "No portals yet"), never the owner's activity in that station. — manual (switch identity with `e2e:use member`)
- [ ] As the owner, remove the member's read on that station (Access, a deny statement for `station.read`). As the member, reload `/`. The station is gone from the section, and is listed again with its star once the deny is removed. — manual
- [ ] For a caller who can't create portals (a deny on `portal.create`), every card's Launch is unavailable and describes the reason. — manual

## §6 — Empty, loading and error states

- [ ] Unstar every station. The section shows only a star icon and "No favorite stations yet": no description, help link or button.
- [ ] Block `GET /api/stations?…include=lastPortal…` (devtools → Network → block request URL `*include=lastPortal*`) and reload `/`. The section shows an inline error with a **Retry** button. Unblock it and press **Retry**: the cards load.
- [ ] Throttle the network to Slow 3G and reload. The section shows the shared loading indicator before its cards.
- [ ] A Launch that fails (stop the API mid-click, or block `POST /api/portals`) raises a "Couldn't start the portal." toast that stays until dismissed. — manual

## §7 — API and docs

- [ ] `GET /api/stations?favorite=true&include=lastPortal&sortBy=name&sortOrder=asc&limit=6` (devtools, copying the request's `Authorization`) returns each row with `lastPortalAt`: a number in epoch ms, or `null`. — backend
- [ ] The same request without `include=lastPortal` returns rows with no `lastPortalAt` key. — backend
- [ ] `http://localhost:3001/api/docs`: `GET /api/stations`'s `include` names `lastPortal`, and the `Station` schema documents `lastPortalAt`, `isFavorite` and `tags`. — backend
- [ ] `cd apps/api && npm run db:studio` → `portals` table → **Indexes** lists `portals_org_creator_station_idx` (`organization_id, created_by, station_id`, `WHERE deleted IS NULL`). — backend
- [ ] Help → FAQ → "How do favorites work?" mentions the dashboard's Favorite stations section, with when one of your portals there was last opened and a Launch button.
- [ ] Help → Getting started → the dashboard step mentions pressing Launch on a favorite station.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/station/portal ids):
