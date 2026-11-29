# dashboard-favorite-pin-tiles — Adversarial Review

Adversarial probes for [#1081](https://github.com/EnterpriseBT/portal-ai/issues/1081): the dashboard's Favorite pins tiles (the pin's content as on its page, a 320px scrolling body, lazy loading, a per-tile error boundary). **Branch under test:** `feat/1081-dashboard-favorite-pin-tiles` (PR [#1143](https://github.com/EnterpriseBT/portal-ai/pull/1143)).

Probes are agent-walkable unless tagged `— manual` (needs a human) or `— backend`. Some agent-walkable probes set up state through the API or a SQL update; that's noted where it applies.

## Preflight

### Environment

- [ ] The branch checked out, core built, `npm run dev` running. No migration.

### Fixtures

- [ ] The e2e owner in **e2e-fixture**, with the smoke fixture's three starred pins: Revenue by region chart, Regional sales table, Regional sales summary.
- [ ] Throwaway pins are created by pinning text blocks of the fixture portal through `POST /api/portal-results`, named `adv-…`.

### Reset between runs

- [ ] Delete every `adv-…` pin, undo any SQL change a probe made, and re-star the three fixture pins.

## §1 — Boundary & limit inputs

- [ ] Rename a starred pin to 120 characters, the name limit (`PATCH /api/portal-results/:id`). Its tile's title wraps or truncates inside the card, with no horizontal page scroll. The region is still named "<full name> content".
- [ ] A table pin with 200 rows (pin a query result that large). Its tile shows the table's own paging, exactly as on its page. The body scrolls within 320px, and the page stays responsive. — manual (needs a large result)
- [ ] At phone width (390px), the tiles stack one per row, each body is still capped at 320px, and there's no horizontal page scroll.

## §2 — Malformed & injection input

- [ ] Rename a starred pin to `<img src=x onerror=alert(1)>`. The tile title and region name show the literal text, no image loads, and no dialog opens.
- [ ] A text pin whose markdown holds `<script>alert(1)</script>` and `[x](javascript:alert(1))` (set its `content` with a SQL update). The tile renders no script and no `javascript:` link, the same as the pin's page. — backend (setup)
- [ ] Corrupt a data-table pin's stored content so its renderer throws, for example `content` = `{"columns": 5}` (SQL update). Its tile shows "Couldn't load this result." with Retry, the other tiles keep rendering, and pressing Retry five times shows the same error each time with no page error. — backend (setup)

## §3 — Concurrency & races

- [ ] With `/data` delayed 5s, scroll a tile into view and unstar its pin in another tab before the data arrives. On refocus the tile is gone, and no error is shown.
- [ ] Toggle a pin's star 10 times quickly on `/portal-results`, ending starred, then open `/`. The tile appears exactly once.
- [ ] Scroll the section in and out of view 10 times quickly in a short window. Each data pin's `/data` is requested once, not once per pass, and loaded tiles stay loaded.

## §4 — Auth & permission boundaries

- [ ] A pin shared with the e2e member, who stars it: the member's tile shows the definer's data ("as <owner> sees it"), exactly as the pin's page shows the member. — manual (member identity)
- [ ] The owner revokes the share. On the member's next load the tile is gone, and no data or name of the pin remains in the section. — manual
- [ ] As the member, call `GET /api/portal-results/<an unshared pin id>/data` directly. It returns 404, as before. The dashboard adds no new path to a pin's data. — backend

## §5 — Multi-tenant isolation

- [ ] Star pins in two orgs, then switch orgs. Each org's dashboard shows only that org's favorite pins. — manual (needs a second org membership)

## §6 — State & lifecycle abuse

- [ ] Delete the portal a starred pin came from. Its tile still renders the pin (pins outlive their portal), exactly as its page does.
- [ ] Delete the "Regional sales" entity behind the chart and table pins. Their tiles show the same refusal notice as their pages ("isn't available" or "access … is gone"), and the text pin's tile still renders. — backend (an entity delete, then recreate the fixture)
- [ ] Delete the Playground station that holds the pins. The pins are detached as the station-delete rules say, and the dashboard shows the same thing for them as `/portal-results` and their pages do: no stale tile, no crash. — backend (recreate the fixture afterwards)

## §7 — Misuse sequences

- [ ] Tab through the section from the start box to Recent portals. Focus moves through each tile's title link, body region and the controls inside it in order, and nothing traps focus (a map canvas or chart iframe included).
- [ ] Press **Show data** on the chart tile, then **Refresh chart**, then navigate away and back. The tile still matches its page, with no stuck "Error" (re-checking the smoke walk's one transient read).
- [ ] Open the dashboard in two tabs and unpin a pin in one. In the other, after refocus, its tile is gone, and pressing a control in the stale tile before refocus raises no unhandled error.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| _(filled during the walk; empty when every probe held)_ | | low / med / high | fixed-in-PR / waived: <reason> |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/pin ids):
