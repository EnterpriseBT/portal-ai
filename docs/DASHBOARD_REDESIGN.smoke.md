# dashboard-redesign — Smoke Suite (epic close-out)

Epic smoke for [#1085](https://github.com/EnterpriseBT/portal-ai/issues/1085): the assembled workbench dashboard. Each child was smoked on its own PR; this walk covers how the sections behave **together** on one page. **Branch under test:** `epic/dashboard-redesign` (PR [#1147](https://github.com/EnterpriseBT/portal-ai/pull/1147)).

## Preflight

### Environment

- [ ] `git checkout epic/dashboard-redesign && git pull --ff-only`
- [ ] `npm install` and `npm run build --workspace @portalai/core` (no migration beyond the epic's `0144`, applied by `npm run db:migrate`)
- [ ] `npm run dev` boots cleanly (API :3001, web :3000)

### Fixtures

- [ ] Signed in as the e2e owner in `e2e-fixture` (Playground and Administrate stations exist); the e2e member for §7
- [ ] One agent turn available (§2 starts a real portal)

### Reset between runs

- [ ] Delete the portal, tag and favorites the walk creates (all through the UI)

## §1 — First load

- [ ] Open the dashboard. Expected: one `h1` "Dashboard"; Start box, Favorite stations, Favorite pins, Recent portals, Browse by tag and Needs attention all render (data or their empty state), no error alert
- [ ] Every request the page makes answers 2xx; no console errors

## §2 — Start box → Recent portals → station card

- [ ] Favorite the Playground station from its page; back on the dashboard (sidebar link, no reload) its card is under Favorite stations
- [ ] In the Start box, pick Playground and send "What time is it?". Expected: a new portal opens with that message sent and an answer
- [ ] Back on the dashboard: Recent portals lists the new portal first, and the Playground card reads "Last portal <n>m ago"

## §3 — Pins

- [ ] Pin a result from that portal, then favorite the pin. Expected: on the dashboard a live tile shows the pinned content
- [ ] Unfavorite the pin on Pinned Results (the tile has no control of its own). Expected: the tile leaves on return
- [ ] A tile below the fold reads "Loading <title>…" until scrolled into view (it loads on sight), then shows its content

## §4 — Delete a portal from the dashboard

- [ ] Delete the portal from Recent portals. Expected: it leaves Recent portals, and the Playground card goes back to "No portals yet" (the station lists refresh, #1080)

## §5 — Browse by tag

- [ ] Create the tag "Smoke epic" on the Tags page (the station's tag picker attaches existing tags only), then add it to Playground. Expected: on the dashboard the chip "Smoke epic (1)" shows; pressing it lists Playground, linking to its page

## §6 — Many live parts at once

- [ ] With a favorite station card, a pin tile and 3 running jobs of yours in Needs attention (seeded as in #1083's smoke), reload. Expected: every section finishes loading (no request stalls behind the open streams); at most 3 job streams open

## §7 — Member and narrow width

- [ ] As the member: every section renders its empty state or the member's own data; none errors; nothing of the owner's (favorites, portals, jobs) shows
- [ ] At 390px wide: sections stack in one column, no horizontal scroll

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
