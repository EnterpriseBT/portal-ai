# Open portals before launching — Spec

Pins the labels, the new props and types, and the one API addition that make **Launch Portal** (create, rocket) and **Open Portal** (continue, portal icon) the app's two verbs, with Open listed first. Builds on [the discovery](OPEN_PORTALS_BEFORE_LAUNCHING.discovery.md) for [#1139](https://github.com/EnterpriseBT/portal-ai/issues/1139).

## As built (implementation notes)

- **The picker grew portals additively.** `StationPickerUI` keeps `selectedId` and `onSelect(stationId)`, and adds `portals`, `selectedPortalId` and `onSelectPortal`, with a `PortalOption` type. That replaces the `DestinationOption` union described below, so station-only uses were left alone. The chip's "Change destination" and the popover's "Pick a destination" apply only when portals are offered.
- **The send is `sdk.portals.sendMessageTo()`.** It is a `url: (vars) => …` mutation that names the portal per call, instead of a `sendTarget` state. It carries the same `onPermissionDenied` as `sendMessage`.
- **The newest-row read's tests live in `portal.router.integration.test.ts`.** They are a `PortalMessagesRepository.findNewest` describe there, rather than a new repository test file.
- **Code review closed the send gap (#1154).** The race window that "Risks & rollback" accepted is now closed. `POST /:id/messages` also claims `portal-send:<portalId>` with an atomic `SET NX` (`SEND_CLAIM_TTL_MS`, 30s). A send that can't claim gets the same 409. A send that writes nothing (a 429, an error) releases the claim, and the stream route releases it once it holds the turn lock. Like the turn guard, it lets the send through when Redis is down.
- **Code review: other fixes.**
  - The portal page answers a handed-over question only from messages fetched on this visit (`isFetchedAfterMount`), never from a cached copy.
  - A start-box send is `startBox.sending`, not `pending`, so the launch controls don't say "Launching…" during one.
  - The header menu is named "Open or launch a portal".

## Key decisions (flag for review)

1. **The header's Open section is rows in the existing split menu** (discovery D1-A). The button half stays create.
2. **Menu items can be links.** `ActionMenuItem` gains `href`, and the menus take a `linkComponent`. This was not in the discovery, which said "no core change". The header's Open rows, and the pinned result's Open Portal, change the route, and CLAUDE.md requires navigation to render a router link, never an `onClick` that calls `navigate`. Today's `ActionMenuItem` is `onClick`-only (`packages/core/src/ui/ActionsMenu.tsx:8-36`).
3. **The station page creates through the shell launcher** (D2). That gives it `useCreateGate`, the failure toast and the station-list invalidation, and it drops its private `sdk.portals.create()`.
4. **Start box into a portal: send, then navigate** (D3-A). It reuses `POST /portals/:id/messages` and the existing pending-first-turn handoff. There is no union body.
5. **`409 PORTAL_TURN_IN_PROGRESS`** (D4-B). `/messages` refuses while the turn lock for the portal's newest user row is held. **It fails open** when Redis is unreadable, matching `acquireTurnLock`.
6. **Every "Recent portals" list is the caller's own** (open question 1). The dashboard's list adopts `mine: "true"`.
7. **The other open questions take the discovery's leans:** the header shows rows only (no "All portals"), nothing touches `lastOpened` before navigating, and getting-started's step is retitled "Launch a portal".

## Scope

### In scope
- Labels, icons and pending text on every create and open affordance (the table below).
- The header menu's "Open Portal" section.
- The station page's Open Portal next to Launch Portal.
- Palette home order and search order.
- Start box portal destinations.
- The `/messages` 409.
- Pinned result Open Portal.
- Dashboard Recent portals limited to `mine`.
- Help copy, aliases and findability.
- The ACR and A11Y_AUDIT wording.

### Out of scope
- A `/portals` index page or cross-portal search.
- Hiding never-messaged portals (P6, rejected).
- Dashboard layout (#1150).
- The marketing site, the agent prompt and the CLIs (none names these controls).

## Surface

### Vocabulary table (web)

Every row is asserted by a test. "Icon" is a core `IconName`.

| Surface | Label | Accessible name, if different | Pending | Icon |
|---|---|---|---|---|
| Header button (`NewPortalButton.component.tsx:104-115`) | `Launch Portal in {station}` / `Launch Portal` | the same (also the `layout="icon"` name) | `Launching…` | `RocketLaunch` |
| Header menu button | | `More ways to launch a portal` | | |
| Header menu, page station item | `Launch Portal in {station}` (section `On this page`) | | item gate `pendingGate(true, "Launching…")` | |
| Header menu, Open rows (new) | `{portal name}` (section `Open Portal`) | name + section heading (existing `aria-describedby`) | | `Portal` |
| Station page (`StationDetail.view.tsx:214-225`) | `Launch Portal` | | `Launching…` | `RocketLaunch` |
| Station page (new) | `Open Portal` | `Open Portal: {portal name}` | | `Portal` |
| Palette create (`CommandPalette.component.tsx:287-310`) | `Launch Portal in {station}`, `Launch Portal: choose station…` | | `pendingGate(true, "Launching…")` | `RocketLaunch` |
| `CreatePortalDialog` (`:135,155`) | title `Launch Portal`, submit `Launch Portal` | | `Launching…` | |
| Favorite stations row (`FavoriteStations.component.tsx:80-93`) | `Launch` (unchanged) | `Launch Portal in {station}` | `Launching…` (unchanged) | `RocketLaunch` (unchanged) |
| Start box form (`StartBox.component.tsx:153`) | | `Launch a portal` | | |
| Start box submit | `Start` (unchanged) | | `Launching…` for a station, `Sending…` for a portal | `Send` (unchanged) |
| Pinned result (`PinnedResultDetail.view.tsx:182-190`) | `Open Portal` | | | `Portal` (replaces `OpenInNewIcon`) |
| Launcher failure toast (`use-portal-launcher.util.ts:168`) | `Couldn't launch the portal.` | | | |

### Core — menu items as links (`packages/core/src/ui/ActionsMenu.tsx`, `GatedMenu.tsx`, `SplitButton.tsx`, `PageHeader.tsx`)

```ts
// ActionMenuItem: exactly one of onClick / href
export type ActionMenuItem = ActionMenuItemBase &
  ({ onClick: () => void; href?: never } | { href: string; onClick?: never });

// GatedMenuProps, SplitButtonProps, PageHeaderProps (forwarded to its secondary-actions menu)
linkComponent?: React.ElementType; // e.g. web's RouterLink; MUI passes it `href`
```

- An `href` item renders `MenuItem component={linkComponent ?? "a"} href={href}` and closes the menu on activation.
- `gate`: `hide` drops the item. `disable` renders it `aria-disabled` with **no `href`**, so it isn't followable.
- `hint` items stay non-link.

### Web — launcher (`utils/use-portal-launcher.util.ts`, `PortalLauncher` `:65-93`)

```ts
export interface RecentPortal { id: string; name: string; stationName: string | null }

interface PortalLauncher {
  // …existing…
  /** The caller's latest portals (RECENT_PORTALS_PARAMS + include "station"),
   *  newest first. [] while loading or on error. */
  recentPortals: RecentPortal[];
  startBox: {
    onStart: (body: StartPortalBody) => void;
    /** #1139: sends the question into the caller's portal, then opens it. */
    onSend: (portalId: string, body: SendMessageBody) => void;
    serverError: ServerError | null; // the last start-box create OR send
  };
}
```

- **`RECENT_PORTALS_PARAMS`** (`portal-launcher.context.ts:10-16`) gains `include: "station"`, so the launcher, palette and dashboard share one cache key.
- **`onSend(portalId, body)`**:
  1. Runs `sdk.portals.sendMessage(portalId).mutateAsync(body)`. The hook is instantiated per call target, so the launcher keeps a `sendTarget` state and builds the mutation for it.
  2. On success, calls `rememberPendingFirstTurn(portalId)` from the promise (as for create, `:197-204`) and navigates to `/portals/{portalId}` with `state: { pendingInitialMessage: true }`.
  3. Its error feeds `startBox.serverError`. There is no toast and no navigation.
- **`pending`** is true while a create **or** a start-box send is in flight.

### Web — header (`components/NewPortalButton.component.tsx`)

`NewPortalButtonUIProps` gains:

```ts
recentPortals: RecentPortal[]; // [] → no Open Portal section
```

- **Menu order:**
  1. `Open Portal` rows: id `portal:{id}`, `href: /portals/{id}`, `icon` Portal, and `stationName` shown as the row's secondary text. This needs `ActionMenuItem.description?: string`, rendered as the MUI `ListItemText` secondary.
  2. `On this page`.
  3. `Favorite stations`.
  4. `Choose station…`.
- **The Open rows ignore the create gate.** A caller without create still sees and follows them. The `SplitButton` gets `linkComponent={RouterLink}`.
- **No-create caller with recent portals:** the main half keeps its existing hide/disable gate behavior, and the menu button stays reachable whenever it has a visible item.

### Web — station page (`views/StationDetail.view.tsx`)

- **Removed:** `createPortalMutation` (`:103`) and `handleLaunchPortal` (`:157-165`).
- **Launch Portal** is `GatedButton gate={launcher.gate}` (or `pendingGate(launcher.pending, "Launching…")` while pending) with `onClick={() => launcher.launch(station.id)}`.
- **The latest-portal read:**
  ```ts
  sdk.portals.list({ stationId, mine: "true", sortBy: "lastOpened", sortOrder: "desc", limit: 1, offset: 0 })
  ```
- **`primaryAction`:**
  - With a latest portal: a `Stack direction="row" spacing={1}` holding Open Portal (`Button variant="contained" component={RouterLink} href="/portals/{id}"`) and then Launch Portal (`variant="outlined"`).
  - Without one, or while that read is loading or has failed: Launch Portal alone, `variant="contained"`.
- **The Portals `PageSection` is unchanged** (position, `lastOpened` default, no `mine`).

### Web — command palette (`components/CommandPalette.component.tsx`)

- **Home** (`:369-377`): `[{Recent portals}, {Actions}, {Favorites}, {Recent}]`. Empty groups are still dropped (`:426`), so with no portals Actions is first.
- **Search** (`:384-390`): the `portal` result group is pushed **before** `Actions`. The other types keep the `SEARCH_RESULT_TYPES` order.
- **The default Enter target** follows `autoHighlight`: on home with portals, Enter opens the newest portal.

### Web — dashboard Recent portals (`components/DashboardRecentPortals.component.tsx:106-112`)

The query becomes `RECENT_PORTALS_PARAMS` (limit 5, `lastOpened` desc, `mine`, `include: "station"`). `DASHBOARD_RECENT_PORTALS_MAX` stays 5.

### Web — start box (`components/StationPicker.component.tsx`, `StartBox.component.tsx`, `DashboardStartBox.component.tsx`, `utils/start-box-stations.util.ts`)

**Types.** `StationOption` becomes the destination type, and `StationPicker` keeps its file name:

```ts
export type DestinationOption =
  | { kind: "station"; id: string; name: string; favorite: boolean; group?: string }
  | { kind: "portal"; id: string; name: string; stationName: string; group?: string };
// StationPickerUIProps.onSelect: (destination: { kind: "station" | "portal"; id: string }) => void
// StationPickerUIProps.selectedId → selected: { kind; id } | null
```

**Suggestions.**
- `suggestStations` gains `RECENT_PORTALS_GROUP = "Recent portals"`. It is listed **first**, holds up to 3 of the caller's latest portals with a non-null `stationName`, and sits above the existing station groups, whose 5-station cap is unchanged.
- **Search** (the typed query) still searches stations only.

**Picker copy.**

| Element | Text |
|---|---|
| Chip (nothing picked) | `Pick a station or portal` |
| Chip (station picked) | `{name}, station. Change destination` |
| Chip (portal picked) | `{name}, portal. Change destination` |
| Popover `aria-label` | `Pick a destination` |
| Search field | `Search stations` (unchanged) |
| Portal rows | `Portal` icon, `stationName` as secondary text |

**Submit.**
- A station destination validates `StartPortalBodySchema` and calls `onStart`. Unchanged.
- A portal destination validates `SendMessageBodySchema({ message: prompt })` and calls `onSend(portalId, body)`. A validation error keys onto the same prompt field (`initialMessage` and `message` both map to the prompt's error).

**Gate.**
- `StartBoxUIProps.gate` applies only to a **station** destination.
- A portal destination's Start is gated only by `pending`, an empty prompt, and the `launched` latch.
- With the create gate set to hide or disable, the form still renders whenever portal suggestions exist. Its default pick stays the launcher's station, which a no-create caller can't use, so they pick a portal.

**Default.** The initial pick is unchanged (the launcher's station). A portal is never preselected.

### API — `POST /api/portals/:id/messages` (`apps/api/src/routes/portal.router.ts:844-917`)

**Check order:** after `PortalAccessService.load(…, "write")` and the station read check, **before** `AgentTurnCeilingService.checkAdmission`. A refused send is therefore never counted against the turn ceiling.

```ts
// PortalTurnGuardService (apps/api/src/services/portal-turn-guard.service.ts)
/** Whether a turn is being generated for the portal's newest user row.
 *  Fails open (false) on Redis trouble, like acquireTurnLock. */
static async isTurnInProgress(portalId: string): Promise<boolean>;
```

- **How it decides.** It reads the newest message row. If that row is `user`, it runs `EXISTS turnLockKey(portalId, row.id)` (wrapped in `withRedisTimeout`). If the newest row is `assistant` or there are none, it answers `false`.
- **The newest-row read** is a new repository method that orders by `created desc, id desc` with `limit 1` on the portal's messages, rather than `getPortal`'s full history.
- **Refusal:** `409 PORTAL_TURN_IN_PROGRESS`, message `"This portal is still answering. Wait for the reply, then send again."` The new code goes in `ApiCode` beside `PORTAL_STREAM_FAILED` (`api-codes.constants.ts:422`), with the recommendation `"Wait for the current reply to finish, then send again."` in the recommendations map (`:995-1030`).
- **OpenAPI:** the route's `@openapi` block adds a `409` response referencing the shared error component.
- **The route map** (`route-authorization.map.ts:863`) is unchanged: the 409 is not a job lock.

**Web handling:**
- `PortalSession`'s `handleSubmit` (`PortalSession.component.tsx:600-623`) needs no change. A 409 falls to its existing `toast.error(serverErrorMessage(…))` and restores the draft.
- The start box shows the 409 in its `FormAlert`.

### Help copy (`packages/core/src/content/*`, `apps/web/src/utils/getting-started.util.ts`)

**Line edits.**
- `faq.util.ts:79` says the dashboard start box can also send into a recent portal, and "Launch Portal" for the header and station page; it also describes the header menu's Open Portal section.
- `faq.util.ts:236` says "Launch Portal menu" and "a Launch button".
- `glossary.util.ts:242` says "Launch Portal menu".
- `glossary.util.ts:372` says "with Launch Portal at the top of any page; continue one with Open Portal".
- `getting-started.util.ts:45` is retitled `Launch a portal`, and `:47` gets "Launch" / "Launch Portal" wording and names Open Portal.

**Aliases.** The FAQ entry "How do I start asking questions about my data?" (`faq.util.ts:77`) gains `aliases: ["new portal", "start a portal", "launch a portal", "open a portal"]`.

**Troubleshooting.** `troubleshooting.util.ts` adds the symptom "My question wasn't sent: the portal is still answering". Its cause is the 409, and its fix is to wait for the reply, then send again from the portal.

**Forbidden strings.**
- `faq.util.test.ts:468` keeps forbidding "New Portal".
- A new assertion forbids `"Open Portal"` in any sentence that also contains "start" or "new" across FAQ, glossary and getting-started, so create is never called Open.

### Docs

- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md:10` says the start box picks "a station or a recent portal", names the popover "Pick a destination", and updates the report date.
- `docs/A11Y_AUDIT.md:146`'s script becomes "Launch a portal…".

## Migration
## Seed

None. No schema change: the newest-message read uses the existing messages table and index.

## TDD test plan

Run each package's tests with `npm run test:unit` / `npm run test:integration` and `--testPathPattern`, never raw jest.

### core (`packages/core`)
- **`src/__tests__/ui/GatedMenu.test.tsx`:**
  - an `href` item renders a link with that href through `linkComponent`;
  - a disabled `href` item has no href and stays `aria-disabled`;
  - activating it closes the menu;
  - `description` renders as secondary text;
  - axe passes. (6)
- **`src/__tests__/ui/SplitButton.test.tsx`:** forwards `linkComponent`; a section of link items renders above action items. (2)
- **`src/__tests__/ui/PageHeader.test.tsx`:** a secondary action with `href` renders a link. (1)
- **`src/__tests__/content/help-findability.test.ts` + `fixtures/help-paraphrases.ts`:** "new portal", "start a portal" and "launch a portal" each rank `faq:how-do-i-start-asking-questions-about-my-data` in the top 3. (3)
- **`faq.util.test.ts` / `glossary.util.test.ts`:** no create sentence says "Open Portal"; the troubleshooting entry exists and names no role. (3)

### api (`apps/api`)
- **`src/__tests__/services/portal-turn-guard.service.test.ts`:** `isTurnInProgress` returns:
  - true with the newest user row's lock held;
  - false with no lock;
  - false when the newest row is an assistant row;
  - false when the lock is held for an *older* user row;
  - false when there are no messages;
  - false (fail-open) when Redis throws. (6)
- **`src/__tests__/__integration__/routes/portal.router.integration.test.ts`:**
  - `POST /:id/messages` → 409 `PORTAL_TURN_IN_PROGRESS` while the newest user row's lock is set, with no row written and the turn ceiling not counted;
  - 200 after the lock is released;
  - existing 404/429 order preserved (a deleted station still answers 404 before the 409). (4)
- **`src/__tests__/__integration__/repositories/portal-messages.repository.integration.test.ts`** (new file): newest-row read returns the latest by `created`, `id` tiebreak. (2)

### web (`apps/web`)
- **`__tests__/NewPortalButton.test.tsx`:**
  - every label in the table;
  - rocket icon;
  - "Launching…";
  - the Open Portal section first, its rows links to `/portals/{id}` with the station as secondary text;
  - no Open section with `[]`;
  - Open rows present while the create gate hides the main action;
  - icon layout aria-label "Launch Portal…";
  - axe on the open menu. (9)
- **`__tests__/NewPortalButton.container.test.tsx`:** rows come from `launcher.recentPortals`, and a failed query leaves Launch working. (2)
- **`__tests__/StationDetail.view.test.tsx`:**
  - Open Portal (contained, link to the latest) beside Launch Portal (outlined) when the caller has a portal there;
  - Launch Portal alone and contained when they have none;
  - Launch Portal gated by `useCreateGate` (a no-create caller sees Open but not an enabled Launch);
  - Launch Portal calls the launcher. (4)
- **`__tests__/CommandPalette.test.tsx` / `CommandPalette.container.test.tsx`:**
  - home order Recent portals → Actions → Favorites → Recent;
  - Actions first with no portals;
  - Enter on empty home opens the newest portal;
  - search puts Portals above Actions;
  - the create actions' labels and rocket icon. (5)
- **`__tests__/DashboardRecentPortals.test.tsx`:** queries with `mine: "true"` (the shared params). (1)
- **`__tests__/FavoriteStations.test.tsx`:** the row's accessible name is "Launch Portal in {station}", with visible "Launch". (1)
- **`__tests__/CreatePortalDialog.test.tsx`:** title, submit and pending relabelled; the existing checklist stays green. (2)
- **`__tests__/PinnedResultDetail.test.tsx`:** "Open Portal" is a link to the portal with the portal icon, and is absent when not `portalReadable`. (2)
- **`__tests__/StationPicker.test.tsx` / `StartBox.test.tsx`:**
  - the Recent portals group is listed first;
  - portal rows show the station;
  - the chip copy for each case;
  - picking a portal and pressing Enter calls `onSend` with `{message}`;
  - a station still calls `onStart`;
  - the create gate set to hide still lets a portal pick submit;
  - the form is named "Launch a portal";
  - a server error renders in `FormAlert`;
  - axe on the open popover. (9)
- **`__tests__/start-box-stations.util.test.ts`** (new file): at most 3 portals; null `stationName` skipped; the station cap is unchanged. (3)
- **`__tests__/use-portal-launcher.start-box.test.tsx`:**
  - `onSend` success navigates with `pendingInitialMessage` and remembers the first turn;
  - a 409 or 429 sets `startBox.serverError` with no navigation;
  - `pending` covers a send;
  - `recentPortals` maps the shared query. (4)
- **`__tests__/Authorized.layout.test.tsx`, `DashboardView.test.tsx`, `DashboardWorkbench.test.tsx`, `DashboardStartBox.test.tsx`, `GettingStarted.test.tsx`, `HelpView.test.tsx`:** label updates only (no new cases).

**Totals ≈ 79 cases**: core 15, api 12, web 52.

## Acceptance criteria

- [ ] Every create control shows the rocket and is named "Launch Portal…". The Favorite stations rows meet this through their accessible name. No create control is named "Open…" or "Start a portal".
- [ ] Every labelled open control shows the portal icon and says "Open Portal", and is a link to `/portals/{id}`.
- [ ] Palette home lists Recent portals first, or Actions when the caller has none, and Enter opens the newest portal. With a query, Portals is above Actions.
- [ ] The header menu lists the caller's 5 latest portals under "Open Portal", above the launch options. With none, or on a load failure, the section is absent and Launch still works.
- [ ] A station page shows Open Portal (contained) beside Launch Portal (outlined) when the caller has a portal there, and Launch Portal alone and contained otherwise. Launch follows `useCreateGate`.
- [ ] The start box can send a question into one of the caller's recent portals and lands in that portal with the reply streaming. A 429 or 409 keeps the question in the box with its error. A caller who can't create can still do this.
- [ ] `POST /portals/:id/messages` answers 409 `PORTAL_TURN_IN_PROGRESS` while a reply to the portal's newest message is generating, writes nothing, counts nothing, and fails open without Redis.
- [ ] The pinned result shows "Open Portal" with the portal icon only when the viewer can open its portal.
- [ ] A deleted portal disappears from every Open list (`portals.root` invalidation).
- [ ] Help uses both terms. "new portal" and "start a portal" find the start entry, and the 409 has a troubleshooting entry.
- [ ] axe is clean on every touched component, including the open header menu and the picker popover.

## Risks & rollback

- **Enter on an empty palette changes meaning.** It now opens the latest portal instead of running the first action. This is intended, pinned by a test, and called out in the PR.
- **The 409 can refuse a legitimate send.** The case is a reply that is genuinely running when the caller sends from another tab or the dashboard. That is the purpose. A crashed reply holds the lock at most `TURN_LOCK_TTL_MS` (180s), since the release is in a `finally`. Fail-open on Redis keeps the prior behavior, so the risk is a race window, never a block.
- **There is a race window the 409 doesn't close:** a send between another tab's POST and its stream claiming the lock passes. This is accepted, because the window is the client's connect latency.
- **Changing core `ActionMenuItem` to a union type** may fail type-check at call sites that build items generically. tsc finds every one. Run the full root build before pushing, since a core type change ripples into web.
- **Rollback:** a revert of the branch. There is no migration or data change.

## Files touched

- **core**
  - Edit: `src/ui/ActionsMenu.tsx`, `src/ui/GatedMenu.tsx`, `src/ui/SplitButton.tsx`, `src/ui/PageHeader.tsx`.
  - Edit content: `src/content/faq.util.ts`, `glossary.util.ts`, `troubleshooting.util.ts`.
  - Tests: `GatedMenu`, `SplitButton`, `PageHeader`, `help-findability` + `fixtures/help-paraphrases.ts`, `faq.util`, `glossary.util`.
- **api**
  - Edit: `src/routes/portal.router.ts`, `src/services/portal-turn-guard.service.ts`, `src/constants/api-codes.constants.ts`.
  - `src/db/repositories/portal-messages.repository.ts` gains `findNewest(portalId)` (beside `findByPortal` / `latestUserMessageTimestamp`).
  - Tests: as listed.
- **web**
  - Edit components: `components/NewPortalButton.component.tsx`, `CommandPalette.component.tsx`, `CreatePortalDialog.component.tsx`, `FavoriteStations.component.tsx`, `DashboardRecentPortals.component.tsx`, `StartBox.component.tsx`, `StationPicker.component.tsx`, `DashboardStartBox.component.tsx`.
  - Edit views: `views/StationDetail.view.tsx`, `views/PinnedResultDetail.view.tsx`.
  - Edit utils: `utils/use-portal-launcher.util.ts`, `portal-launcher.context.ts`, `start-box-stations.util.ts`, `launcher-items.util.ts` (comments), `getting-started.util.ts`.
  - Stories for `NewPortalButton`, `StationPicker` and `StartBox`, plus the tests listed.
- **docs:** `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`, `docs/A11Y_AUDIT.md`.

## Next step

`docs/OPEN_PORTALS_BEFORE_LAUNCHING.plan.md` sequences this as about 7 TDD slices on this branch:

1. Core menu links.
2. The API 409.
3. Vocabulary and icons, with `mine` on the dashboard.
4. The station page.
5. The header Open section.
6. Palette order.
7. Start box portals.

Help copy and the docs ride with the slices they describe, or close out as an eighth slice.
