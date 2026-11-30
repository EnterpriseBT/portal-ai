# Open portals before launching — Plan

**Implements the spec's two verbs (Launch Portal creates, Open Portal continues) and puts Open first in the header, station page, palette and start box, TDD-sequenced from the core menu primitive out to the help copy.**

Spec: `docs/OPEN_PORTALS_BEFORE_LAUNCHING.spec.md`. Discovery: `docs/OPEN_PORTALS_BEFORE_LAUNCHING.discovery.md`. Issue: #1139. It builds on the shipped launcher (#1075, #1084), the start box (#1079), the dashboard top row (#1150) and own-portal scoping (#1127).

There are 8 slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1139-open-portals-before-launching`**: one feature, one PR (per `CLAUDE.md` → "Phase = commit, not PR").

Run tests from each package, never invoking jest directly (`feedback_use_npm_test_scripts`). Run only the touched files locally with `--testPathPattern`; the full suite is CI's job:

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice follows the same loop:
1. Write failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary, plus `npm run format`.
5. Commit, then move to the next slice.

Any slice that edits `packages/core` also runs the **full root `npm run build`** before its commit, because a core type change ripples into web's typed fixtures.

**Sequencing rationale**
1. **Core menu links** go first. They are leaf primitives that slices 3 and 5 render through.
2. **The API 409** is independent of the web, and lands early so the start box (slice 7) has a real refusal to target.
3. **Vocabulary and icons** relabel what already exists. That is the widest test churn with no new behavior, so later slices assert final labels from the start.
4. **The station page** moves onto the launcher, and gets Open Portal.
5. **The header's Open section** needs slice 1 (link items) and slice 3 (shared params with `include: "station"`).
6. **Palette order** is small, and kept separate so the Enter-target change is its own reviewable commit.
7. **Start box portals** is the largest web slice. It depends on 3 for labels and on the launcher shape from 5.
8. **Help, findability and the a11y docs** close out against the final UI.

---

## Slice 1 — Core: menu items as links

`ActionMenuItem` becomes `onClick` **or** `href`, gains `description`, and `GatedMenu` / `SplitButton` / `PageHeader` take `linkComponent` (spec → "Core — menu items as links").

**Files**

- Edit: `packages/core/src/ui/ActionsMenu.tsx`. Makes `ActionMenuItem` the `onClick | href` union and adds `description?: string`.
- Edit: `packages/core/src/ui/GatedMenu.tsx`. An `href` item renders `MenuItem component={linkComponent ?? "a"} href`. A disabled one renders with no `href` and `aria-disabled`. `description` becomes the `ListItemText` secondary.
- Edit: `packages/core/src/ui/SplitButton.tsx` and `packages/core/src/ui/PageHeader.tsx`. Each forwards `linkComponent`.
- Edit tests: `packages/core/src/__tests__/ui/GatedMenu.test.tsx`, `SplitButton.test.tsx`, `PageHeader.test.tsx`.

**Steps**

1. **Tests (spec core: GatedMenu 6, SplitButton 2, PageHeader 1).**
   - **GatedMenu:** an href item is a link through `linkComponent`; a disabled href item has no href and stays aria-disabled; activating it closes the menu; `description` renders as secondary text; axe passes.
   - **SplitButton:** forwards `linkComponent`; a link section renders above action items.
   - **PageHeader:** a secondary action with `href` is a link.

   Run them; they fail.
2. **Implement** the union and the link rendering. Every existing item keeps `onClick`, and tsc confirms no call site breaks. Green.
3. Lint, type-check, and the full root build.

**Done when:** the 9 core cases pass, and every existing core and web menu test is unchanged and green.

**Risk:** a generic item builder somewhere may stop type-checking under the union. The root build finds it; fix at the site.

---

## Slice 2 — API: `409 PORTAL_TURN_IN_PROGRESS`

`POST /api/portals/:id/messages` refuses while the turn lock for the portal's newest user row is held, and fails open without Redis (spec → "API — `POST /api/portals/:id/messages`").

**Files**

- Edit: `apps/api/src/db/repositories/portal-messages.repository.ts`. Adds `findNewest(portalId)`: `created desc, id desc`, `limit 1`.
- Edit: `apps/api/src/services/portal-turn-guard.service.ts`. Adds `isTurnInProgress(portalId)`: `EXISTS turnLockKey(portalId, newestUser.id)` under `withRedisTimeout`, returning false on error.
- Edit: `apps/api/src/constants/api-codes.constants.ts`. Adds `PORTAL_TURN_IN_PROGRESS` beside `PORTAL_STREAM_FAILED`, plus its recommendation.
- Edit: `apps/api/src/routes/portal.router.ts`. The check goes after the station read and before `checkAdmission`. The `@openapi` block gains a `409`.
- Edit: `packages/core/src/content/troubleshooting.util.ts`. Adds the "still answering" entry (the user-visible refusal ships with its help, per "Keeping Documentation in Sync").
- Tests:
  - edit `apps/api/src/__tests__/services/portal-turn-guard.service.test.ts`;
  - edit `apps/api/src/__tests__/__integration__/routes/portal.router.integration.test.ts`;
  - new `apps/api/src/__tests__/__integration__/repositories/portal-messages.repository.integration.test.ts`.

**Steps**

1. **Tests (spec api: guard 6, route 4, repository 2).**
   - **Guard:** true with the newest user row's lock held; false with no lock, an assistant newest row, an older row's lock, or no messages; false when Redis throws.
   - **Route:** 409 with no row written and the ceiling not counted; 200 after release; a deleted station still answers 404 first.
   - **Repository:** returns the newest row; `id` breaks ties.
   - **Troubleshooting:** the existing troubleshooting tests (no role names; findability of its own title) cover the new entry.

   Run them; they fail.
2. **Implement** the repository read, the guard, the code and the route check. Green.
3. Lint, type-check, and the root build (core content changed).

**Done when:** the 12 api cases pass. Nothing in web references the code yet: `PortalSession`'s existing toast path already handles any refusal (spec).

**Risk:** the integration test must set the Redis key itself (`turnLockKey`) rather than open a real stream, or it will race the model stub.

---

## Slice 3 — Web: vocabulary and icons

Relabels every existing create and open affordance per the spec's vocabulary table. The dashboard's Recent portals moves to the shared own-portal params.

**Files**

- Edit components: `NewPortalButton.component.tsx` (label, `pendingLabel`, `icon`, `menuLabel`, item gate, "Launch Portal in {page station}"); `CommandPalette.component.tsx` (create action labels, rocket, pending gate); `CreatePortalDialog.component.tsx`; `FavoriteStations.component.tsx` (accessible name only).
- Edit view: `PinnedResultDetail.view.tsx`. "Open Portal" with the portal icon, as an `href` secondary action with `linkComponent={RouterLink}` (slice 1).
- Edit launcher: `apps/web/src/utils/use-portal-launcher.util.ts`. The toast becomes "Couldn't launch the portal.".
- Edit params: `apps/web/src/utils/portal-launcher.context.ts`. `RECENT_PORTALS_PARAMS` gains `include: "station"`.
- Edit: `apps/web/src/components/DashboardRecentPortals.component.tsx`. Uses `RECENT_PORTALS_PARAMS`.
- Edit comments: `launcher-items.util.ts:8-11,28`, `start-box-stations.util.ts:27`, `portal-launcher.context.ts:20`, `use-portal-launcher.util.ts:99`, and `DashboardWorkbench.component.tsx:15`.
- Stories: `NewPortalButton` and `CreatePortalDialog` labels.
- Tests: `NewPortalButton.test.tsx`, `NewPortalButton.container.test.tsx`, `CommandPalette.test.tsx`, `CommandPalette.container.test.tsx`, `CreatePortalDialog.test.tsx`, `FavoriteStations.test.tsx`, `PinnedResultDetail.test.tsx`, `PinnedResultDetail.container.test.tsx`, `DashboardRecentPortals.test.tsx`, plus label-only updates in `Authorized.layout`, `DashboardView`, `DashboardWorkbench`, `DashboardStartBox`.

**Steps**

1. **Tests.** The spec's cases that need no new behavior:
   - **NewPortalButton:** labels, rocket, "Launching…", and the icon layout's "Launch Portal…".
   - **Palette:** the create actions' labels and rocket.
   - **CreatePortalDialog:** 2 cases.
   - **FavoriteStations:** 1 case.
   - **PinnedResultDetail:** 2 cases.
   - **DashboardRecentPortals:** `mine`.

   Then update the existing tests that query "Open Portal" for create. **Diff test names before and after** the bulk edit (`feedback_scripted_test_edits_diff_names`) so no test is silently dropped. Run them; the new assertions fail.
2. **Implement** the relabel. Green.
3. Lint and type-check.

**Done when:**
- no web source or test names a create control "Open Portal", "Open portal", "Starting…", "Opening…" or "More ways to start a portal";
- the pinned result's Open Portal is a link;
- the dashboard and palette share one Recent portals query key.

**Risk:** adding `include: "station"` changes the palette's and launcher's cache key. Container tests that assert exact params need the new key.

---

## Slice 4 — Web: station page on the launcher, with Open Portal

The station page creates through `launcher.launch` (gated by `useCreateGate`), and shows Open Portal (contained link) beside Launch Portal (outlined) when the caller has a portal there (spec → "Web — station page").

**Files**

- Edit: `apps/web/src/views/StationDetail.view.tsx`. Removes `createPortalMutation` / `handleLaunchPortal`, adds the latest-portal read and the two-button `primaryAction`.
- Edit tests: `apps/web/src/__tests__/StationDetail.view.test.tsx`. It supplies a launcher context, since the view now reads `usePortalLauncherContext()`.

**Steps**

1. **Tests (spec StationDetail 4).**
   - Open Portal (contained, links to the latest portal) beside Launch Portal (outlined).
   - Launch Portal alone and contained with no portal.
   - A no-create caller still sees Open Portal, and Launch Portal is gated.
   - Launch Portal calls `launcher.launch(station.id)`.

   Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the 4 cases pass and the station page has no create path of its own.

**Risk:** the view must render inside the shell's `PortalLauncherProvider`. It always does in the app (`Authorized.layout.tsx:48`), and the test provides one.

---

## Slice 5 — Web: the header's Open Portal section

The launcher exposes `recentPortals`, and the header menu lists them first under "Open Portal" as links (spec → "Web — launcher" and "Web — header").

**Files**

- Edit: `apps/web/src/utils/use-portal-launcher.util.ts`. Adds `RecentPortal` and `recentPortals`, mapped from the existing `RECENT_PORTALS_PARAMS` query; `[]` while loading or on error.
- Edit: `apps/web/src/components/NewPortalButton.component.tsx`. Adds the `recentPortals` prop and the Open rows (`href`, Portal icon, `description` = station), placed first, outside the create gate. Passes `linkComponent={RouterLink}`.
- Stories: `NewPortalButton` (with recent portals, and none).
- Tests: `NewPortalButton.test.tsx`, `NewPortalButton.container.test.tsx`, `use-portal-launcher.util.test.ts`.

**Steps**

1. **Tests (spec NewPortalButton: the remaining 5 of 9; container 2; launcher `recentPortals` 1).**
   - **NewPortalButton:** the Open section first; rows link to `/portals/{id}` with the station shown; no section with `[]`; rows present while the create gate hides the main action; axe on the open menu.
   - **Container:** rows come from the launcher; a failed query leaves Launch working.
   - **Launcher:** `recentPortals` maps the shared query.

   Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the header menu leads with the caller's 5 latest portals, and a caller who can't create can still open them.

**Risk:** `SplitButton` treats "no visible items" as a plain button. Confirm that a no-create caller with recent portals still gets a reachable menu button.

---

## Slice 6 — Web: palette order

Palette home lists Recent portals first, and search puts Portals above Actions (spec → "Web — command palette").

**Files**

- Edit: `apps/web/src/components/CommandPalette.component.tsx`. Reorders the groups at `:369-377` and `:384-390`.
- Tests: `CommandPalette.test.tsx`, `CommandPalette.container.test.tsx`.

**Steps**

1. **Tests (spec palette: the remaining 4 of 5).**
   - Home order is Recent portals → Actions → Favorites → Recent.
   - Actions is first with no portals.
   - Enter on an empty home opens the newest portal.
   - Search puts Portals above Actions.

   Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the 4 cases pass. The commit message calls out the Enter-target change.

**Risk:** none beyond the intended Enter change.

---

## Slice 7 — Web: start box into a recent portal

The picker offers "Recent portals" first. A portal pick sends through `/messages` and then navigates, and a refusal stays in the box. The create gate applies only to a station pick (spec → "Web — start box").

**Files**

- Edit: `apps/web/src/components/StationPicker.component.tsx`. Adds `DestinationOption`, `selected` / `onSelect` with `{kind, id}`, the chip and popover copy, and portal rows (Portal icon, station as secondary text).
- Edit: `apps/web/src/utils/start-box-stations.util.ts`. Adds `RECENT_PORTALS_GROUP`, up to 3 portals first, and skips a null `stationName`.
- Edit: `apps/web/src/components/StartBox.component.tsx`.
  - Destination state.
  - Per-kind validation (`StartPortalBodySchema` or `SendMessageBodySchema`).
  - The per-kind gate.
  - Pending "Launching…" or "Sending…".
  - Form `aria-label="Launch a portal"`.
- Edit: `apps/web/src/components/DashboardStartBox.component.tsx`. Passes portal suggestions from its existing recent query, and passes `onSend`.
- Edit: `apps/web/src/utils/use-portal-launcher.util.ts`. Adds `startBox.onSend`, the send target, `pending` covering a send, and `serverError` covering create or send.
- Stories: `StationPicker`, `StartBox` (portal destination, 409 error).
- Tests:
  - edit `StationPicker.test.tsx`, `StartBox.test.tsx`, `DashboardStartBox.test.tsx`, `use-portal-launcher.start-box.test.tsx`;
  - new `apps/web/src/__tests__/start-box-stations.util.test.ts`.

**Steps**

1. **Tests (spec StationPicker/StartBox 9, start-box-stations 3, launcher start-box 4).**
   - **StationPicker / StartBox:**
     - the portals group first, with the station shown;
     - chip copy per case;
     - a portal pick plus Enter calls `onSend({message})`;
     - a station still calls `onStart`;
     - the create gate set to hide still lets a portal pick submit;
     - the form is named "Launch a portal";
     - `FormAlert` shows a server error;
     - axe on the open popover.
   - **start-box-stations:** at most 3 portals; a null station is skipped; the station cap is unchanged.
   - **Launcher:**
     - a successful send navigates with `pendingInitialMessage` and remembers the first turn;
     - a 409 or 429 sets the error with no navigation;
     - `pending` covers a send.

   Run them; they fail.
2. **Implement** the leaf util first, then the picker, then the box, then the launcher, then the container. Green.
3. Lint and type-check.

**Done when:**
- the 16 cases pass;
- a station start behaves exactly as #1079 (its existing tests are unchanged apart from labels);
- the dashboard can send into a recent portal.

**Risk:** `useAuthMutation` binds its URL per hook. Keep one `sendMessage` hook built from a `sendTarget` state, and fire it only after the target is set (`mutateAsync` from the handler that sets it, via a ref, or a `url: (vars) => …` form if `sendMessage` supports one). Verify that the dedupe doesn't swallow a resend to the same portal with a different body.

---

## Slice 8 — Help copy, findability and the a11y docs

Help says Launch Portal for creating and Open Portal for continuing. "new portal" and "start a portal" find the start entry, and the ACR and audit script match the UI (spec → "Help copy" and "Docs").

**Files**

- Edit content: `packages/core/src/content/faq.util.ts` (`:79`, `:236`, and aliases on `:77`), `packages/core/src/content/glossary.util.ts` (`:242`, `:372`), `apps/web/src/utils/getting-started.util.ts` (`:45` title, `:47`).
- Edit tests:
  - `packages/core/src/__tests__/content/fixtures/help-paraphrases.ts` and `help-findability.test.ts`;
  - `faq.util.test.ts` and `glossary.util.test.ts` (no create sentence says "Open Portal");
  - `apps/web/src/__tests__/GettingStarted.test.tsx` and `HelpView.test.tsx` (labels).
- Edit docs: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md:10` (the start box picks a station or a recent portal, and the report date), `docs/A11Y_AUDIT.md:146`.

**Steps**

1. **Tests (spec core content: findability 3, plus the remaining 2 of 3 faq/glossary cases).**
   - **Findability:** paraphrase rows for "new portal", "start a portal" and "launch a portal".
   - **faq/glossary:** the create-sentence "Open Portal" guard.

   Run them; they fail.
2. **Edit** the copy and the aliases. Green.
3. Lint, type-check, the root build (core content), and `npm run lint:doc-pointers`.

**Done when:** Help, getting-started, the ACR and the audit script use the UI's two terms, and the findability rows pass.

**Risk:** a new alias could outrank another entry's paraphrase. The full findability suite catches it, so run that file whole.

---

## Sequence summary

| # | Lands | Gate |
|---|---|---|
| 1 | Core link menu items, `description`, `linkComponent` | core GatedMenu/SplitButton/PageHeader tests + root build |
| 2 | `/messages` 409 + troubleshooting entry | api unit + integration tests |
| 3 | Launch/Open vocabulary, icons, shared own-portal params | web label tests; no stale create "Open" |
| 4 | Station page on the launcher + Open Portal | StationDetail tests |
| 5 | Header Open Portal section | NewPortalButton + launcher tests |
| 6 | Palette order (Enter opens the latest portal) | CommandPalette tests |
| 7 | Start box sends into a recent portal | StartBox/StationPicker/launcher tests |
| 8 | Help copy, findability, ACR, A11Y_AUDIT | content + findability tests, doc-pointers |

## Cross-slice notes

- **Core type ripple.** Slices 1, 2 and 8 touch core. Run the full root `npm run build` before those commits, and rebuild core's `dist` before web tests read it (`project_stale_core_dist_after_branch_switch`). The API dev server keeps stale core until restarted.
- **Every new component state asserts axe** (`component-axe.guard.test.ts`): the open header menu with Open rows, and the open picker with portal rows.
- **Navigation is a link.** The header Open rows, the station page's Open Portal and the pinned result's Open Portal are all `href` / `RouterLink`, never `onClick` + `navigate`. That is the reason slice 1 exists.
- **Cache keys.** Slice 3 makes the launcher, palette and dashboard share `RECENT_PORTALS_PARAMS` with `include: "station"`. The start box's own 10-row query stays separate, since it needs more rows to derive stations. A deleted portal drops from all of them through `portals.root`.
- **Doc sync.**
  - The troubleshooting entry ships with the 409 (slice 2).
  - Help, getting-started and the ACR close out in slice 8.
  - The marketing site, the agent prompt, `builtin-toolpacks.ts` and the CLIs need nothing (checked in discovery).
- **Smoke.** `/smoke` follows implementation. The walkable steps are the header menu, the station page, the palette's Enter, and the start box sending into a portal. Holding a reply open to provoke the 409 is a backend step.

## Next step

Implementation starts on `feat/1139-open-portals-before-launching` with slice 1, tests first, one commit per slice, once discovery, spec and plan are confirmed.
