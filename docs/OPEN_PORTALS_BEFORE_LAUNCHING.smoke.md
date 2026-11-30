# open-portals-before-launching — Smoke Suite

Manual smoke test for [#1139](https://github.com/EnterpriseBT/portal-ai/issues/1139). It covers:

- **Launch Portal** (rocket) creates a portal and **Open Portal** (portal icon) continues one.
- Open comes first in the header menu, on the station page, in the command palette and in the dashboard start box.
- `POST /api/portals/:id/messages` refuses a second message while the portal is still answering (`409 PORTAL_TURN_IN_PROGRESS`).

**Branch under test:** `feat/1139-open-portals-before-launching` (PR [#1154](https://github.com/EnterpriseBT/portal-ai/pull/1154)).

Run **§Preflight** once. The sections after it are independent. A step marked `— manual` needs a human (visual judgment, a second identity, or stopping a service). A step marked `— backend` checks server or Redis state. Every other step can be walked by `/smoke-walk`.

Filing bugs: open an issue against `EnterpriseBT/portal-ai` with type `Bug`, linking this file's section (template at the bottom).

---

## Preflight

### Environment

- [ ] `git checkout feat/1139-open-portals-before-launching && git pull --ff-only`
- [ ] `npm install && npm run build --workspace=packages/core`. Core's `ActionMenuItem`, `GatedMenu`, `SplitButton`, `PageHeader` and the Help content changed. **Restart the API dev server** after the build, since nodemon doesn't watch core's `dist`.
- [ ] No migration: the branch has no schema change.
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`), and Redis is reachable (the API log shows no Redis retry errors).
- [ ] You are signed in as the e2e owner (`npm run --workspace @portalai/e2e e2e:auth` if the session expired).

### Fixtures

- [ ] **Station A** has the `data_query` pack and some imported data (the seeded org's Playground works). **Station B** is any second station you can read.
- [ ] As the owner, **at least two portals in Station A**, each opened once (so `lastOpened` is set), and **one portal in Station B**. Name them so you can tell them apart, e.g. "Smoke A1", "Smoke A2", "Smoke B1".
- [ ] A **pinned result** pinned from "Smoke A1", for §7.
- [ ] **Station A starred**, so it shows under Favorite stations and in the header menu.
- [ ] For §1j and §5e, a **second identity that can read portals but can't create them** — manual. Use the e2e member fixture if it lacks portal create, or a member whose create grant you removed under Access.

### Reset between runs

- [ ] Each run adds portals and messages. Rename or delete the smoke portals afterwards if you want a clean dashboard. Nothing else persists.
- [ ] `docker compose exec redis redis-cli --scan --pattern 'portal-send:*'` should be empty a few seconds after a reply starts — backend.

---

## §1 — Vocabulary: Launch Portal creates, Open Portal continues (AC 1, 2)

- [ ] **§1a.** On any page other than a station's, the header split button reads **"Launch Portal in <last-used station>"** (or "Launch Portal" with none) and shows the **rocket** icon, not the portal icon.
- [ ] **§1b.** The header's menu button (the arrow) is named **"Open or launch a portal"** (hover for its tooltip). Its menu's launch items say **"Launch Portal in <station>"** under "On this page" (on a station's page), then favorite stations, then "Choose station…".
- [ ] **§1c.** "Choose station…" opens a dialog titled **"Launch Portal"** whose submit reads **"Launch Portal"**. Pick a station and submit: the button reads **"Launching…"** while it's in flight, then a new portal opens.
- [ ] **§1d.** Resize the window to phone width (< 600px). The header shows the rocket alone. Its accessible name and hover tooltip are **"Launch Portal in <station>"** (or "Launch Portal").
- [ ] **§1e.** Press ⌘K / Ctrl+K and type "launch". The create actions read **"Launch Portal in <station>"** and **"Launch Portal: choose station…"**, each with the rocket.
- [ ] **§1f.** On the dashboard's **Favorite stations**, each row's button still shows **"Launch"** with the rocket, and its accessible name is **"Launch Portal in <station>"** (inspect it, or hover-read in the accessibility tree).
- [ ] **§1g.** The dashboard start box's form is named **"Launch a portal"**. Its submit still reads **"Start"** with the send icon.
- [ ] **§1h.** While a launch from §1c is in flight, every other launch control (the header, the palette actions, the Favorite stations rows, the station page) reads "Launching…" or is held. After it lands, they all release.
- [ ] **§1i.** Search the UI: nothing that creates a portal says "Open Portal", "Open portal", "Opening…", "Starting…" or "More ways to start a portal" — manual (a visual sweep of the surfaces above).
- [ ] **§1j.** As the no-create identity, the header's main button and the station page's Launch Portal are **disabled** and say "Ask for access to launch portals" on hover and focus — manual.

## §2 — Header menu: Open Portal first (AC 4)

- [ ] **§2a.** As the owner, open the header menu. The first section is headed **"Open Portal"** and lists your latest portals (at most 5), newest first, each with the **portal icon** and its **station on a second line**, e.g. "Smoke A2 · Station A". The launch sections follow.
- [ ] **§2b.** Hover a portal row: it is a **link** (the browser shows `/portals/<id>` in the status bar). Click it: that portal opens. Middle-click opens it in a new tab.
- [ ] **§2c.** While a launch is in flight (§1c), the Open Portal rows stay **enabled**. Only the launch items are held.
- [ ] **§2d.** As a fresh user with no portals (or another org's member with none), the menu has **no "Open Portal" section**, and launching works as before — manual.
- [ ] **§2e.** Block `GET /api/portals*` in devtools (Network → Block request URL) and reload. The menu has no Open Portal section, and the launch items still work. Unblock afterwards — manual.

## §3 — Station page (AC 5)

- [ ] **§3a.** Open **Station A**'s page. The header shows **"Open Portal"** (contained, portal icon) first, then **"Launch Portal"** (outlined, rocket).
- [ ] **§3b.** "Open Portal" is a link to your **most recently opened** portal in Station A (open "Smoke A1" first to make it the latest, then come back: it now points at A1). Its accessible name is **"Open Portal: <portal name>"**.
- [ ] **§3c.** Open a station where you have **no portal** (create a blank one, or use a seeded station you haven't used). Only **"Launch Portal"** shows, and it's **contained**.
- [ ] **§3d.** Click **Launch Portal**. The button reads "Launching…", and a new portal opens in that station.
- [ ] **§3e.** The station page's **Portals** list below is unchanged: sorted by Last Opened, with the same rows as before.

## §4 — Command palette (AC 3)

- [ ] **§4a.** Open the palette (⌘K / Ctrl+K) with no query. The groups read **Recent portals → Actions → Favorites → Recent**, and the highlighted (active) option is your **newest portal**.
- [ ] **§4b.** Press **Enter** immediately. Your newest portal opens, and the palette closes.
- [ ] **§4c.** As a user with no portals, the palette's first group is **Actions** — manual.
- [ ] **§4d.** Type a word that matches both a portal name and an action (e.g. "smoke" with a portal named "Smoke A1", or "launch" with a portal named "Launch plan"). The **Portals** group is listed **above Actions**, and other types follow.

## §5 — Dashboard start box: continue a recent portal (AC 6)

- [ ] **§5a.** On the dashboard, open the start box's chip. It reads **"<station>, station. Change destination"**, and the popover is named **"Pick a destination"**. The first group, **"Recent portals"**, lists up to **3** of your portals, each with its station. Station groups (Recent stations / Favorite stations / More stations) follow. The status line reads e.g. "3 portals, 5 stations".
- [ ] **§5b.** Pick **"Smoke B1"**. The chip reads **"Smoke B1"** with the portal icon. Type **"How many records are there?"** and press **Enter**. Start reads "Sending…", then **Smoke B1** opens with your question as its newest message and the **reply streaming**. No new portal is created (check the Recent portals list).
- [ ] **§5c.** *(The code-review fix.)* Open **Smoke A1**, wait for it to load, then go back to the dashboard within a minute. Pick Smoke A1 in the start box and send **"And by region?"**. The portal opens and **answers** the question; it doesn't stop at the old answer.
- [ ] **§5d.** Pick a **station** instead and send a question. A **new** portal launches, answering it, as before (#1079).
- [ ] **§5e.** As the no-create identity with at least one portal of their own, the start box still lets them pick that portal and send. Picking a station shows Start disabled with "Ask for access to launch portals" — manual.
- [ ] **§5f.** While the send in §5b is in flight, the header's Launch Portal **doesn't** say "Launching…".
- [ ] **§5g.** Typing in the picker's search lists **stations only** (no portals), as before.

## §6 — One message at a time (AC 6, 7)

- [ ] **§6a.** Open **Smoke A2** in tab 1 and send a long question that takes several seconds to answer (e.g. **"Summarize every column of every entity, one paragraph each."**). While it's still streaming, in tab 2 on the dashboard pick **Smoke A2** in the start box and send **"Second question"**. The box shows the alert **"This portal is still answering. Wait for the reply, then send again."**, your question stays in the field, and you stay on the dashboard.
- [ ] **§6b.** In tab 1's portal, only the one reply streams. In tab 2, after the reply finishes, press Start again: the message sends and the portal opens answering it.
- [ ] **§6c.** While a reply is streaming in tab 1, open the **same portal** in tab 2 and try to send there. The composer refuses (the existing in-page lock), or the send fails with the same message as a toast, with your text restored.
- [ ] **§6d.** Inspect the DB: `db:studio` → `portal_messages` for Smoke A2 holds **no row** for the refused "Second question" — backend.
- [ ] **§6e.** Inspect Redis while §6a's reply streams: `redis-cli --scan --pattern 'portal-turn:*'` shows one key for the portal. After the reply starts, `portal-send:<portalId>` is gone (the stream took it over) — backend.
- [ ] **§6f.** Fail-open: stop Redis (`docker compose stop redis`), send a message in a portal, and confirm it's accepted (the API log warns "failing open"). Restart Redis afterwards. The turn ceiling is also Redis-backed and fails open the same way — manual, backend.
- [ ] **§6g.** Hit the turn limit (repeat sends until "You're sending messages too quickly…", if your tier's per-minute limit is low enough), then send from the start box into a recent portal. The limit's message shows **in the box** with the question kept. The next send isn't stuck behind a 409 for 30s — manual.

## §7 — Pinned result (AC 8)

- [ ] **§7a.** Open the pinned result from "Smoke A1". Its "More actions" menu has **"Open Portal"** with the **portal icon** (not the old "Open Source Portal" / external-link icon).
- [ ] **§7b.** It's a link to `/portals/<A1 id>#<message id>`. Clicking it opens Smoke A1 at the pinned message.
- [ ] **§7c.** As a viewer who was shared the pin but can't open its portal, "Open Portal" is **absent** — manual (needs the second identity and a shared pin).

## §8 — A deleted portal leaves every Open list (AC 9)

- [ ] **§8a.** Delete **Smoke B1** from the dashboard's Recent portals (its Delete button). Without reloading, check that it's **gone** from:
  - the dashboard's Recent portals;
  - the header menu's Open Portal section;
  - the palette's Recent portals;
  - the start box picker's Recent portals;
  - Station B's page (Open Portal falls back to your next portal there, or disappears).

## §9 — Help (AC 10)

- [ ] **§9a.** Help → FAQ → **"How do I start asking questions about my data?"** says the start box launches a portal or sends into a recent one, says "Launch Portal" at the top, and says "Open Portal" to pick up where you left off.
- [ ] **§9b.** Help search for **"new portal"**, then **"start a portal"**, then **"launch a portal"**: each lists that FAQ entry in its top 3.
- [ ] **§9c.** Help → Troubleshooting has **"My message wasn't sent: the portal is still answering"**. Searching "portal is busy" finds it.
- [ ] **§9d.** The Getting Started step is titled **"Launch a portal"**, and its text names Launch Portal and Open Portal.
- [ ] **§9e.** The glossary's **Portal** and **Favorite** entries say "Launch Portal menu" / "To continue one, use Open Portal".

## §10 — Keyboard & screen reader (AC 11)

- [ ] **§10a.** Tab to the header's menu button and press Enter. Arrow keys move through the Open Portal rows and then the launch items. A screen reader reads each portal row with its section ("Smoke A2, Station A, Open Portal" or similar). Enter on a row opens the portal — manual.
- [ ] **§10b.** In the start box, Tab to the chip, Enter opens the popover with focus in the station search, and arrowing down lists the portals first. Enter on a portal selects it and returns focus, and the chip announces "<name>, portal. Change destination" — manual.
- [ ] **§10c.** The station page's Open Portal and Launch Portal are both reachable by Tab, in that order. A disabled Launch Portal stays focusable and reads its reason — manual.

## §11 — Unchanged behavior worth a glance

- [ ] **§11a.** The dashboard's layout is unchanged from #1150: start box, then Favorite stations beside Recent portals, Favorite pins, then Browse by tag beside Needs attention.
- [ ] **§11b.** The sidebar's Favorites group still lists favorites as links (no launch behavior).

---

## Sign-off

- [ ] Every section above verified (`/smoke-walk` evidence reviewed for the agent-walkable steps; manual and backend steps walked by hand)
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org id, portal id, station id, user):
