# dashboard-favorite-stations — Adversarial Review

Adversarial probes for [#1080](https://github.com/EnterpriseBT/portal-ai/issues/1080): the dashboard's Favorite stations section, `GET /api/stations?include=lastPortal`, and Launch through the shell launcher. **Branch under test:** `feat/1080-dashboard-favorite-stations` (PR [#1141](https://github.com/EnterpriseBT/portal-ai/pull/1141)).

Probes are agent-walkable unless tagged `— manual` (needs a human) or `— backend` (an API or DB probe outside the page, sent with the signed-in caller's bearer token).

## Preflight

### Environment

- [ ] `feat/1080-dashboard-favorite-stations` checked out, core built, `npm run db:migrate` applied (`0144`), `npm run dev` running.

### Fixtures

- [ ] Signed in as the e2e owner in **e2e-fixture**, with **Playground** and **Administrate** starred.
- [ ] For `— backend` probes, a bearer token copied from any `/api/` request in devtools.

### Reset between runs

- [ ] Delete any throwaway stations a probe created, and re-star Playground and Administrate.

## §1 — Boundary & limit inputs

- [ ] `GET /api/stations?favorite=true&include=lastPortal,lastPortal,tags` — 200. Each row has `lastPortalAt` once and `tags`; the duplicate is harmless. — backend
- [ ] `GET /api/stations?include=` and `?include=,,` — 200, no `lastPortalAt` key on any row. — backend
- [ ] `GET /api/stations?include=LASTPORTAL` and `?include=lastportal` — 200, no `lastPortalAt` key (include names are case-sensitive and unknown ones are ignored, as for `tags`), never a 500. — backend
- [ ] `GET /api/stations?favorite=true&include=lastPortal` with no favorites — 200, `stations: []`, no error. — backend
- [ ] `GET /api/stations?include=lastPortal&limit=100` over every station in the org — 200, each row has `lastPortalAt` as a number or null. — backend

## §2 — Malformed & injection input

- [ ] `GET /api/stations?include=lastPortal%00` — `400 REQUEST_INVALID_CHARACTERS`, no 500. — backend
- [ ] `GET /api/stations?include=lastPortal%27%3B%20DROP%20TABLE%20portals%3B--` — 200 with no `lastPortalAt` (not an exact include name), and the `portals` table is intact. — backend
- [ ] `GET /api/stations?include[]=lastPortal` and `?include=lastPortal&include=tags` (an array) — `400 STATION_INVALID_QUERY` or 200 with the include ignored; never a 500. — backend
- [ ] `GET /api/stations?include=` followed by 10,000 `a,` repetitions (within the URL limit) — 200 or 4xx, never a 500. — backend

## §3 — Concurrency & races

- [ ] Double-click **Launch** on one card as fast as possible (delay `POST /api/portals` by 3s to widen the window). Exactly one `POST /api/portals` is sent and one portal is created.
- [ ] With the create still in flight from a card's Launch, type a question in the start box and press Enter. The start box doesn't send a second create while the launcher is pending (Start is held), and exactly one portal is created.
- [ ] Press Launch on a card, and while it's in flight press the header's **Open Portal**. One create request is sent; the second press does nothing.

## §4 — Auth & permission boundaries

- [ ] With every card's Launch gated (a launch in flight), remove `aria-disabled` from another card's button in devtools and click it. No `POST /api/portals` is sent (the gate blocks the click, not only the attribute).
- [ ] As the e2e **member** with read on Playground, where the owner has a recent portal and the member has none: the member's card reads "No portals yet", and `GET /api/stations?favorite=true&include=lastPortal` returns `lastPortalAt: null` for Playground. — manual
- [ ] As the member, call `GET /api/stations?include=lastPortal&tagIds=<a tag>` or `&search=` (every list option combined with the include): only stations the member can read are listed, each with only the member's own activity. — backend

## §5 — Multi-tenant isolation

- [ ] A user in two orgs, with a recent portal in org B: in org A, `GET /api/stations?include=lastPortal` never reflects org B's portal. Station ids are org-scoped, and a foreign station id isn't accepted by the list at all. — manual (needs a second org membership)
- [ ] `GET /api/stations?include=lastPortal` sent with a body or query naming another `organizationId` or `userId` (`?organizationId=<other>&userId=<other>`): 400 for an unknown query key, or ignored. The result is the caller's own org and activity only. — backend

## §6 — State & lifecycle abuse

- [ ] Star a throwaway station "Adv Gone", then delete it from its station page and return to `/`. Its card is gone, and the section shows no error.
- [ ] Keep a dashboard tab open showing "Adv Gone"'s card, delete the station in a second tab, then press **Launch** on the stale card. A toast names the failure (the server's "Station not found", through `serverErrorMessage`), no portal is created, the page doesn't navigate, and the stale card drops out of the section.
- [ ] In a station where your only portal is deleted (soft-deleted), `lastPortalAt` is `null` and the card reads "No portals yet". A deleted portal never counts.
- [ ] Remove the caller's read on a starred station (a deny on `station.read`) while their portal there survives. The station leaves the section, and its `lastPortalAt` is never returned. — manual

## §7 — Misuse sequences

- [ ] Press **Launch**, then the browser's Back button before the create answers (POST delayed). At most one portal is created, and on returning to `/` no card is stuck on "Launching…" once the request settles.
- [ ] Press **Launch** on a card, let it open, and press Back immediately, five times in a row. Five portals are created (one per press, each opened), no card is left gated, and Playground's "Last portal" reads "just now".
- [ ] Star a seventh station while six are shown. The section still shows six, the first six by name, and **All stations** reaches the rest. Nothing is truncated without a way through.

## Findings

| Probe | Observed | Severity | Disposition |
|---|---|---|---|
| §7 Launch → Back before the portal page loads (×5) | Five portals created, but Playground still read "Last portal 2m ago" until a reload: Launch refreshed only `portals.root`, and the station lists refresh from the portal page's lastOpened touch, which never ran. | low | fixed-in-PR: the launcher's create also invalidates `[...stations.root, "list"]`; re-walked: "Last portal just now" after quick Backs |
| §6 Launch on a station deleted in another tab | Safe (no portal, no navigation), but the toast read "Station not found" rather than the probe's "Couldn't start the portal.", and the stale card stayed listed. | low | fixed-in-PR: `sdk.portals.create`'s `onPermissionDenied` also invalidates `stations.root`, so the 404 drops the card (re-walked: gone). The toast keeps the server's message (the `serverErrorMessage` rule); the probe's wording is corrected |

## Sign-off

- [ ] Every probe walked; findings resolved or waived-with-reason
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Probe: · Expected (safe): · Got: · Repro: · Identifiers (org/station/portal ids):
