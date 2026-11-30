# Open portals before launching — Discovery

**Issue:** [EnterpriseBT/portal-ai#1139](https://github.com/EnterpriseBT/portal-ai/issues/1139)

**Why this exists.** "Open Portal" means *create* everywhere in the app today: the header split button, the station page's primary action, the palette's create actions and the create dialog all say "Open" and show the portal icon. Continuing an existing portal has no name and is the harder path, so users start a fresh portal for nearly every question and their results scatter. The dashboard redesign (#1085) already put Recent portals in the dashboard's top row (#1150), scoped to the caller's own portals with never-opened ones last (#1127, #1142). Everywhere else still leads with create.

This is the change that gives the app two words (**Launch Portal** creates, with the rocket; **Open Portal** continues, with the portal icon) and puts Open first in the header menu, the station page, the palette and the dashboard start box.

## The current shape

Paths are under `apps/web/src` unless noted.

### Create affordances

| Surface | Today | Location |
|---|---|---|
| Header split button | `label` "Open Portal (in {station})", `pendingLabel` "Starting…", `icon` Portal, `menuLabel` "More ways to start a portal" | `components/NewPortalButton.component.tsx:104-115` |
| Header menu items | sections "On this page" / "Favorite stations" / "Choose station…"; item gate falls back to `pendingGate(true, "Starting…")` | `NewPortalButton.component.tsx:56-101` |
| Narrow header | `SplitButton` `layout="icon"` uses `label` as `aria-label` + tooltip | `packages/core/src/ui/SplitButton.tsx:75-93`; chosen at `layouts/Authorized.layout.tsx:90` |
| Station page primary | plain contained `Button`, Portal icon, "Open Portal" / "Opening..."; **own `sdk.portals.create()`, no `useCreateGate`, no failure toast** | `views/StationDetail.view.tsx:103,157-165,214-225` |
| Palette create actions | "Open Portal in {station}", "Open Portal: choose station…", Portal icon, pending "Starting…" | `components/CommandPalette.component.tsx:287-310` |
| Create dialog | title "Open Portal", submit "Open portal" / "Opening…"; opened only via the launcher's chooser | `components/CreatePortalDialog.component.tsx:135,155` |
| Favorite stations rows | rocket "Launch", aria-label "Launch {station}", "Launching…" | `components/FavoriteStations.component.tsx:80-93` |
| Start box | form `aria-label="Start a portal"`, submit "Start" + Send icon, pending "Starting…" | `components/StartBox.component.tsx:116,153,172-179` |

### The shell launcher

One `PortalLauncher` (`utils/use-portal-launcher.util.ts:65-93`), mounted at `providers/PortalLauncher.provider.tsx:7-16` around the shell (`layouts/Authorized.layout.tsx:48`), owns every create: `start()` (`:154-205`) runs the one `sdk.portals.create()`, invalidates portals + station lists and navigates. It gates with `useCreateGate("portal", …)` (`:145`). It always runs `sdk.portals.list(RECENT_PORTALS_PARAMS)` (`:119`; params `{limit 5, lastOpened desc, mine}` at `utils/portal-launcher.context.ts:10-16`) to pick the last-used station, but exposes only the derived station, not the list.

### Open affordances

| Surface | Today | Location |
|---|---|---|
| Palette home | Actions → Favorites → Recent portals → Recent; empty groups dropped; `autoHighlight` makes the first entry the Enter target | `CommandPalette.component.tsx:369-377,426`; `packages/core/src/ui/Combobox.tsx:204` |
| Palette search | Actions first, then one group per `SEARCH_RESULT_TYPES` | `CommandPalette.component.tsx:384-390`; `utils/launcher-items.util.ts:70-77` |
| Dashboard Recent portals | `LinkList` of 5, no `mine` (own cache key) | `components/DashboardRecentPortals.component.tsx:106-112` |
| Station page Portals | `PageSection` after the full header (likely below the fold); `{stationId, …pagination}` defaulting to `lastOpened` desc, no `mine` | `StationDetail.view.tsx:176-183,340-405` |
| Pinned result | secondary action "Open Source Portal", MUI `OpenInNewIcon`, shown when `portalReadable` | `views/PinnedResultDetail.view.tsx:182-190,414` |

`PortalListRequestQuerySchema` already accepts `stationId`, `mine` and `sortBy: lastOpened` (`packages/core/src/contracts/portal.contract.ts:27-37`), so "my latest portal in this station" needs no API change.

### Menu and header building blocks

`ActionMenuItem` already has `section` and `hint` (`packages/core/src/ui/ActionsMenu.tsx:26-34`). `GatedMenu` draws a divider and an aria-hidden subheader per section run, and describes each item by its heading (`GatedMenu.tsx:46-100`). Items are `onClick` only (no `href`). `PageHeader` has one `primaryAction` node and an overflow `secondaryActions` list (`PageHeader.tsx:28-30,106-117`).

### The start box and sending a message

- **Start box.** `StartBoxUI` holds the prompt and a picked `StationOption` (`StartBox.component.tsx:77-90`). It validates the strict `StartPortalBodySchema {stationId, initialMessage}` (`portal.contract.ts:127-134`). The picker (`components/StationPicker.component.tsx:18-206`) is station-only in its types, chip text, status and empty states. `suggestStations` (`utils/start-box-stations.util.ts:40-96`) groups Recent / Favorite / More stations. `DashboardStartBox` already fetches the caller's 10 latest portals (`DashboardStartBox.component.tsx:55-62`) only to derive stations from them.
- **Create with a first message.** `POST /api/portals` with `initialMessage` (`apps/api/src/routes/portal.router.ts:142-228`; `PortalService.createPortal` at `apps/api/src/services/portal.service.ts:681-790`) answers 201. Its outcome is `pending` or `refused AGENT_TURN_LIMITED`. The launcher navigates with `pendingInitialMessage` or `refusedInitialMessage` state (`use-portal-launcher.util.ts:176-204`; `utils/portal-initial-message.util.ts`), and `PortalSession` resumes the stream when the newest row is the user's (`components/PortalSession.component.tsx:650-675`).
- **Sending into an existing portal.** `POST /api/portals/:id/messages` (`portal.router.ts:844-917`) answers 200 `streaming`, or one of:
  - 403 when the caller can read but not write the portal;
  - 404 `PORTAL_NOT_FOUND`, or 404 `STATION_NOT_FOUND` when the station is gone;
  - 429 `AGENT_TURN_LIMITED`, with the same admission check as create.

  **No server-side guard stops a send while a turn is in flight.** `addMessage` just appends (`portal.service.ts:861-890`). The only guard is the portal page's client-side `isStreaming` (`PortalSession.component.tsx:587`). The stream route claims a Redis turn lock keyed on the newest user message (`apps/api/src/routes/portal-events.router.ts:129-156`).

### Help copy

| File | Lines |
|---|---|
| `packages/core/src/content/faq.util.ts` | `:79` "press "Open Portal" at the top…"; `:236` "Open Portal menu… a Launch button" |
| `packages/core/src/content/glossary.util.ts` | `:242` Favorite ("Open Portal menu"); `:372` Portal ("with Open Portal at the top") |
| `getting-started.util.ts` | `:45` title "Open a portal" (a create step); `:47` "press Launch… Open Portal at the top opens a portal session" |
| `troubleshooting.util.ts` | `:124` covers a refused first question on create; nothing covers an existing-portal send |

Help search has no aliases for "new portal" or "start a portal". No findability test pins them (`packages/core/src/__tests__/content/help-findability.test.ts`, `fixtures/help-paraphrases.ts:19`). `faq.util.test.ts:468` already forbids "New Portal" in answers. `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md:10` describes the start box's station search, and `docs/A11Y_AUDIT.md:146` scripts "Start a portal".

## The design space

### Decision 1 — Header: where Open Portal lives

- **A. A section in the existing split menu.** The menu's top section is "Open Portal", holding the 5 recent portals (Portal icon, name, station as hint), above the launch sections. The button half stays "Launch Portal…". This adds items to the existing control, with no core change.
- **B. A second header button.** Add "Open Portal" as its own split button next to Launch. This costs header width, a second narrow-width icon, and duplicates the palette.
- **C. Flip the button.** The button half opens the latest portal and the menu holds launch. This hides create behind a menu and guesses which portal the caller means.

| | A | B | C |
|---|---|---|---|
| Header width | unchanged | +1 control | unchanged |
| Core change | none (`section`, `onClick`) | none | none |
| Discoverability of Open | menu, first section | always visible | button |
| Risk | low | crowding at md widths | create harder to find; wrong-portal guess |

**Lean: A.** It's the PRD's P1 as written. P3 ("Open is primary") is satisfied by order within the menu, since the header has no second button. The data comes from the launcher's existing query: add `recentPortals` to `PortalLauncher` rather than re-querying (one key, as `portal-launcher.context.ts` intends).

### Decision 2 — Station page: Open + Launch side by side

- **A. Both in `primaryAction` as a `Stack`.** Open Portal is contained (only when the caller has a portal in this station), and Launch Portal is outlined next to it. Launch is contained when Open is absent.
- **B. Open as primary, Launch in `secondaryActions`.** That hides create in the overflow menu, which is wrong for the page's core verb.

**Lean: A.** Also move the page's create onto the **shell launcher** (`launcher.launch(stationId)`), which brings the missing `useCreateGate` gate, the failure toast, the station-list invalidation and "Launching…" for free. Today's private `sdk.portals.create()` is a second create path, and it is the reason the gate isn't "existing" here. The latest-portal read is `sdk.portals.list({stationId, mine: "true", sortBy: "lastOpened", sortOrder: "desc", limit: 1})`. For the Portals section, keep its `lastOpened` default and its position: Open Portal in the header *is* the above-the-fold path, so moving the list isn't needed (PRD leaves placement to discovery).

### Decision 3 — Start box into an existing portal (P4)

- **A. Send first, then navigate.** On a portal pick, the launcher POSTs `/portals/:id/messages`. On 200 it marks the pending first turn (`rememberPendingFirstTurn`) and navigates with `pendingInitialMessage`, and `PortalSession`'s resume effect opens the stream unchanged. A 429 or 404 stays in the box through `startBox.serverError`, as the acceptance criterion requires.
- **B. Navigate, then send.** Hand the prompt to `PortalSession` through history state and let it submit. A refusal then lands inside the portal, which contradicts the acceptance criterion, and it adds a second "submit on mount" path to the page.
- **C. A new API: `POST /portals/:id/messages` with `navigate` semantics, or a start endpoint taking `portalId`.** No server need justifies it; A composes existing routes.

| | A | B | C |
|---|---|---|---|
| API change | none (see Decision 4) | none | new route/contract |
| Refusal keeps question in box | yes | no | yes |
| PortalSession change | none | new mount-submit path | none |

**Lean: A.**

- **Picker shape.** The picker's option becomes a discriminated destination, `{kind: "station" | "portal", id, name, …}`, with a "Recent portals" group listed **first** (Open before Launch). Each portal row shows its station as secondary text.
- **Picker copy.** The station-only wording generalises: "Pick a station or portal", "{name}, portal. Change destination".
- **Validation.** Validate with `StartPortalBodySchema` for a station and `SendMessageBodySchema` for a portal. No contract union is needed, since each path posts its own existing body.
- **Gate.** The create gate applies only when a station is picked. A caller without create can still send into their own portals.
- **Data.** The portal rows come from the query `DashboardStartBox` already runs (`:55-62`). Portals whose `stationName` is null (station deleted or unreadable) are left out.
- **Selection.** No portal is selected by default: the default stays the launcher's station, so today's one-keystroke start is unchanged.

### Decision 4 — A send into a portal that's mid-turn

P4 makes it easy to send into a portal another tab is still answering. `/messages` has no server guard, so the new user row becomes the newest, and the stream lock and resume re-key on it. That interleaves two turns.

- **A. Accept it.** Two tabs can already do this today.
- **B. Server guard on the existing turn lock.** `/messages` refuses `409 PORTAL_TURN_IN_PROGRESS` while the portal's Redis turn lock is held. That lock is `PortalTurnGuardService.turnLockKey(portalId, newestUserMessageId)` (`apps/api/src/services/portal-turn-guard.service.ts:44-57`), so the check reads the key for the portal's newest user row. The lock is released in a `finally` and expires after `TURN_LOCK_TTL_MS` (180s, `:16`), so a crashed turn can't wedge a portal (unlike a "newest row is unanswered" check, which would block forever after a failed turn).
- **C. Client-only.** Hide portals from the picker that the dashboard thinks are streaming. The dashboard can't see that state reliably.

**Lean: B.** It closes the race for every client (the portal page, a second tab and the start box) using the lock that already exists. It is a small API contract addition: one new error code plus a `troubleshooting.util.ts` entry. If the lock can't be read (Redis down), the guard fails open, matching the stream's own behavior.

### Decision 5 — Palette order

- **Home:** Recent portals → Actions → Favorites → Recent.
- **Search:** with a typed query, the Portals group goes before Actions. This is reordered in the palette rather than in core's `SEARCH_RESULT_TYPES`, which other consumers order by.

The first recent portal becomes the default Enter target through `autoHighlight`. That is the intended change: Enter on an empty palette now continues your latest portal.

**Lean: as stated**, and pin the Enter target in the palette's container test.

## Tradeoff comparison

|  | D1 menu section | D2 stack + launcher | D3 send-then-navigate | D4 turn-lock 409 | D5 palette order |
|---|---|---|---|---|---|
| Packages | web | web | web | api, core (code), web | web |
| Contract change | No | No | No | Yes (one error code) | No |
| Spread to spec | Yes | Yes | Yes | Yes | Yes |

## Recommendation

1. **The two terms, everywhere.**
   - Launch Portal (rocket, "Launching…") on every create: the header button, the menu's launch items and its menu label "More ways to launch a portal", the station page, the palette create actions, `CreatePortalDialog`, and the Favorite stations rows' accessible name "Launch Portal in {station}" (visible "Launch").
   - Open Portal (portal icon) on every labelled open.
2. **The header menu's first section is "Open Portal"**, listing `launcher.recentPortals` (5, own, `lastOpened` desc). It is absent when that list is empty or failed to load.
3. **The station page's create runs through `launcher.launch`.** It gains `useCreateGate`, and "Open Portal" (contained) appears beside "Launch Portal" (outlined) when the caller has a portal in the station.
4. **The palette lists Recent portals first on home, and Portals above Actions in search.**
5. **The start box picker offers "Recent portals" above stations.**
   - A portal pick sends through `/portals/:id/messages` and then navigates, with a refusal staying in the box.
   - The create gate applies only to a station pick.
   - The form's accessible name is "Launch a portal".
6. **`POST /portals/:id/messages` refuses `409 PORTAL_TURN_IN_PROGRESS` while the portal's turn lock is held.**
7. **The pinned result's action becomes "Open Portal" with the portal icon.**
8. **Help copy is updated** (FAQ `:79` and `:236`, glossary `:242` and `:372`, getting-started `:45` and `:47`, plus a troubleshooting entry for the 409). FAQ `:77` gets "new portal" and "start a portal" aliases, with paraphrase rows that pin them. The ACR start-box row and the A11Y_AUDIT script are updated too.

## Open questions

1. **Should the dashboard's Recent portals pass `mine: "true"`?** Its query (`DashboardRecentPortals.component.tsx:106-112`) doesn't, unlike the launcher, palette and start box. So an owner or admin whose grants show others' portals sees them on the dashboard but not in the header menu. **Lean: yes, and share `RECENT_PORTALS_PARAMS` plus `include: "station"`.** "Recent portals" should be one list wherever it appears, and it's a one-line change.
2. **Does the header menu need its own "Open Portal" control, or only the rows?** **Lean: rows only**, under the section heading "Open Portal". A sixth "All portals" item would need the `/portals` index page that's out of scope.
3. **Should an Open-in-portal pick touch `lastOpened` before navigating?** **Lean: no.** The portal page already touches it on open, so the ordering updates on arrival.
4. **Should getting-started's "Open a portal" step be retitled?** **Lean: "Launch a portal".** The step creates one, and its body then says Open Portal for continuing.

## Enterprise-scale considerations

- **Concurrency & correctness.** Lean: Decision 4's 409 on the existing Redis turn lock. It is a server check every client hits, not a client guess. The start box's `launched` latch and `useAuthMutation`'s in-flight dedupe cover the double-submit case for the new send path too.
- **Accuracy & auditability.** N/A because no billing or record-of-truth changes. Turn admission (`AGENT_TURN_LIMITED`) is the same check on both paths.
- **Failure modes.** Lean: an Open list that fails to load is absent, never broken, so Launch keeps working. The 409 guard fails open when Redis is unreadable, matching the stream route. A refused send keeps the question in the box.
- **Scale & unbounded growth.** N/A because every new read is capped (limit 5 or 1, indexed `lastOpened`, #433) and two of them reuse existing cache keys.
- **Multi-tenancy.** Lean: every Open list passes `mine: "true"`, and the send route already 404s anything that isn't the caller's. No cross-user portal can appear in an Open list.
- **Contract stability.** Lean: P4 composes existing bodies (`StartPortalBody`, `SendMessageBody`) rather than adding a union body. The only addition is one error code.
- **Data lifecycle.** N/A because nothing is retained or purged. A deleted portal or station drops out of every list through the existing `portals.root` and stations invalidation.

## What this doesn't decide

- A `/portals` index page or cross-portal search (out of scope in the PRD; Open question 2 depends on it).
- Hiding never-messaged portals (P6, rejected; #1142 sorts them last).
- Dashboard section order or sizes (#1150 settled them).
- The marketing site, the agent prompt and the CLIs, which have no "Open Portal" copy (checked during the PRD gate).

## Next step

`docs/OPEN_PORTALS_BEFORE_LAUNCHING.spec.md` fixes the labels table, the launcher's `recentPortals` field, the picker's destination type and the 409 contract. `.plan.md` slices it in this order:

1. The API turn-lock 409, with an integration test.
2. Vocabulary and icons across every create and open affordance, with tests.
3. The station page on the launcher, plus Open Portal.
4. The header menu's Open section.
5. The palette order.
6. The start box's portal destination.
7. Help copy, findability and the ACR.
