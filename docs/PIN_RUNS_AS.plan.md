# Whose access a pin runs with — Plan

**A TDD-sequenced implementation of a pin's run-as setting, built in this order:**

1. The engine's group principal.
2. The `publish` verb.
3. Sessions that know which principal they run as.
4. The definer modes and their live checks.
5. The definer, preview and exposure routes.
6. Viewer mode.
7. The web control, after a Storybook sign-off.
8. Docs.

Spec: `docs/PIN_RUNS_AS.spec.md`. Discovery: `docs/PIN_RUNS_AS.discovery.md`. Issue: #1248. Builds on shipped #640 (pin definer), #621/#622 (grants, groups) and #845 (group share grantees).

Nine slices (8 has a sign-off gate between 8a and 8b), each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1248-pin-runs-as` / PR #1396**.

Run tests from each package (never invoke jest directly):

```bash
cd packages/core && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:unit -- --testPathPattern <file>
cd apps/api && npm run test:integration -- --testPathPattern <file>
cd apps/web && npm run test:unit -- --testPathPattern <file>
```

Each slice:

1. Write the failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary (plus `npm run build` at the root when core changes, since core's NodeNext build needs `.js` on relative imports).
5. Move to the next slice.

Sequencing rationale:

- **Slice 1:** the engine capability first. It's pure and unit-testable, nothing calls it yet, and it's the piece workflows and recomputes will reuse.
- **Slice 2:** vocabulary, seed and backfill. It's independent of execution, and slice 5's route needs the `publish` verb.
- **Slice 3:** sessions take a principal. Every existing caller passes a user, so behaviour is unchanged; the group path is proven at the service level.
- **Slice 4:** definer types, migration and `resolveExecution` for user and group. All callers move off `assertDefinerActive`. Viewer mode is admitted by the type but not yet writable.
- **Slice 5:** the routes (definer change, preview, exposure). Group publishing works end to end through the API.
- **Slice 6:** viewer mode, which needs 3's aliases and 4's `resolveExecution`.
- **Slice 7:** the web SDK and query keys.
- **Slice 8a:** pure UI components and stories. **Sign-off gate: product approves the stories before 8b.**
- **Slice 8b:** container wiring, labels and the share line.
- **Slice 9:** Help, troubleshooting and the final docs pass.

**Unblocks:** #1386, #1388 and #1389 can start on the API after slice 6.

---

## Slice 1 — Principal-typed permission context and group sets

**Files**

- Edit: `apps/api/src/services/permission.service.ts`: `PermissionPrincipal`, `PermissionSetContext` (nullable `userId`), `loadSetForPrincipal`, `GroupNotFoundForPrincipalError`. The request `PermissionContext` is unchanged (amended in this slice; see the spec).
- Edit: `apps/api/src/services/permission-set.ts`: takes `PermissionSetContext`; `matches`, `visibilityPredicate` and `assertStatementsWithinBoundary` handle a null caller.
- New: `release-notes/unreleased/1248-pin-runs-as.md`, `kind: feature`, worded for the finished feature. It's the first slice to touch shipped source, so it carries the note.

**Steps**

1. **Tests:** spec cases for `permission-set.test.ts` (6) and `permission.service.test.ts` (5). Null-user caller conditions never match, `created_by_system` does, and the predicate has no caller branch. A group set loads only its own attachments and grants; a deleted or foreign-org group throws; a user principal equals `loadSet`. Run them; they fail.
2. **Implement** the context change and narrow every `ctx.userId` reader (tsc lists them). Turn the tests green, then run the full api unit suite: the change touches every authorization path.
3. Lint and type-check.

**Done when:** the 11 cases pass, the api unit and integration suites are unchanged and green, and nothing outside tests calls `loadSetForPrincipal` yet.

**Risk:** a `userId!` assertion hiding a null. Forbid `!` on `ctx.userId` in review; narrow explicitly.

---

## Slice 2 — The `publish` verb, seed and backfill

**Files**

- Edit: `packages/core/src/models/permission.model.ts`:
  - `PERMISSION_VERBS` gains `publish`;
  - new `PUBLISHABLE_RESOURCE_TYPES`;
  - `objectCapability`, `RESOURCE_CAPABILITIES["*"]`, `isVerbValidForResource`.
- Edit: `packages/core/src/contracts/` (object capabilities): `PublishableObjectCapabilities`.
- Edit: `apps/api/src/services/permission.service.ts`: `PermissionAction` gains `resource.publish`.
- Edit: `apps/api/src/services/object-capabilities.service.ts`: `publish` on pins.
- Edit: `apps/api/src/services/permission-refusal.ts`: the publish phrase.
- Edit: `apps/api/src/services/seed.service.ts`: MemberAccess gains `allow publish pin created_by_caller`.
- New: `apps/api/drizzle/<n>_backfill-member-publish-pin.sql` (template `0106`; `-- backfill:member-publish-pin`; `portalai_system_id()`).
- Edit: `apps/web` policy editor tests only. The verb menu follows core.

**Steps**

1. **Tests:**
   - core `permission.model.test.ts` (4);
   - api `permission-refusal.test.ts` (1);
   - the object-capabilities agreement (2);
   - `seed-backfill-coverage.test.ts` stays green with the marker;
   - a StatementEditor test showing `publish` for pin only.

   Run them; they fail.
2. **Implement** the vocabulary, seed and migration. Run `npm run db:migrate` locally, then turn the tests green.
3. Lint, type-check, root build (core changed) and `npm run lint:migrations`.

**Done when:** a member's own pins report `capabilities.publish: true` and others' report `false`, and the editor offers `publish` on pins only.

**Risk:** the backfill's statement id must equal the seed's deterministic id, or new and existing orgs diverge. Assert it in the migration test.

---

## Slice 3 — Sessions take a principal

**Files**

- Edit: `apps/api/src/services/portal-sql.service.ts`:
  - `SessionPrincipal`, `SessionOptions` (aliases);
  - `resolveGrantedViewColumns` and `resolveViewsForSession` take a principal;
  - `sessionViewsKey` uses `principalKey` plus an alias hash;
  - `explainSqlQuery` and `runPipeline` take a principal;
  - the alias build: a readable view under the alias key replaces the station view with that key.
- Edit: callers (`portal-viz-refresh.service.ts`, `portal-map-tile.service.ts`, `dissolve-precompute.service.ts`, tools, `station_context`) to pass `{type: "user", userId}`.
- Edit: `apps/api/src/services/portal-sql-handle.service.ts`: the handle meta stores `executionKey` (`user:<id>` for now).

**Steps**

1. **Tests:** `portal-sql.service.test.ts`:
   - a group principal's session is the station views the group can read;
   - a user principal is unchanged;
   - an alias replaces the keyed view only when readable, and an unreadable alias is dropped;
   - the alias session plans with `STALE_REFERENCE` when the projection lacks a column;
   - the memo key differs per principal and per alias set.

   Run them; they fail.
2. **Implement.** Green, then the full api unit and integration suites (sessions are on every SQL path).
3. Lint and type-check.

**Done when:** every existing SQL surface behaves as before and the group and alias paths are proven at the service level.

**Risk:** the memo key. A missing alias hash would serve one viewer's session to another within a request. Cover it with a dedicated test.

---

## Slice 4 — Definer modes, migration and `resolveExecution`

**Files**

- Edit: `packages/core/src/models/portal-result.model.ts`: `PIN_DEFINER_PRINCIPAL_TYPES = ["user","group","viewer"]`, and a nullable id with its refinement.
- Edit: `packages/core/src/contracts/d3-widget.contract.ts`: `sources?`.
- Edit: `packages/core/src/contracts/portal.contract.ts`: the `describe` shape gains `mode`.
- New: `packages/core/src/models/pin-viewer-source.model.ts`.
- Edit/new: `apps/api/src/db/schema/portal-results.table.ts`, `pin-viewer-sources.table.ts`, `zod.ts`, `type-checks.ts`; `db/repositories/pin-viewer-sources.repository.ts` (registered on `DbService.repository`).
- New: migration `pin-definer-group-viewer` (`npm run db:generate -- --name pin-definer-group-viewer`): DROP NOT NULL, the CHECK and the table. Commit the `.sql`, the journal and the snapshot.
- Edit: `apps/api/src/services/pin-definer.service.ts`:
  - `resolveExecution` for user and group (a viewer branch is stubbed to throw `ViewerNoSourceError` until slice 6);
  - `DefinerGroupDeletedError`;
  - `unavailableError`, `authorizeHandleRead` via `executionKey`, and `describe`;
  - `assertDefinerActive` removed.
- Edit: `portal-viz-refresh.service.ts`, `portal-map-tile.service.ts`, `dissolve-precompute.service.ts` and `portal-results.router.ts` (data and detail routes): use `resolveExecution`.
- Edit: `apps/api/src/constants/api-codes.constants.ts`: add `PORTAL_RESULT_DEFINER_GROUP_DELETED` and remove `PORTAL_RESULT_DEFINER_UNSUPPORTED`.

**Steps**

1. **Pre-check:** `select count(*) from portal_results where definer_principal_type <> 'user'` locally, and in app-dev with a read-only query. It must be 0 before dropping `role`. If it isn't, stop and raise it.
2. **Tests:**
   - core `portal-result.model.test.ts` (3) and `d3-widget.contract.test.ts` (2);
   - api `pin-definer.service.test.ts` for the user and group cases (deleted group, key stability, the `unavailableError` mapping);
   - an integration test seeding a group-definer row directly, then `portal-results-group-execution.integration.test.ts` (8).

   Run them; they fail.
3. **Implement.** Run the migration, turn the tests green, and run the root build.
4. Lint and type-check.

**Done when:** a group-definer row (written by a test) serves exactly the group's data, a deleted group answers the new 422, and user pins are unchanged.

**Risk:** dropping a definer type (`role`) is a model narrowing. The pre-check makes it safe; a non-zero count stops the slice.

---

## Slice 5 — Definer, preview and exposure routes

**Files**

- Edit: `packages/core/src/contracts/portal.contract.ts`: `PinDefinerChangeBodySchema` (strict) and the preview and exposure payloads.
- Edit: `apps/api/src/routes/portal-results.router.ts`:
  - `PUT /:id/definer` (user and group; viewer is refused with `400` until slice 6);
  - `POST /:id/definer/preview`;
  - `GET /:id/exposure`.

  Each with `@openapi`.
- Edit: `apps/api/src/config/swagger.config.ts` (components), `__tests__/config/route-authorization.map.ts`, `api-codes.constants.ts` (`…PUBLISH_NOT_GROUP_MEMBER`, `…PUBLISH_EXCEEDS_CALLER`, `…DEFINER_INVALID_PAYLOAD`).
- New: `apps/api/src/services/pin-definer-change.service.ts` (the route stays thin):
  - the checks, the boundary comparison;
  - `GrantService.lockPrincipal(…, "shared")`;
  - the audit `pin.definer.change`.

**Steps**

1. **Tests:**
   - core `portal.contract.test.ts` (4);
   - integration `portal-results-definer.integration.test.ts`: the 12 cases except the viewer ones, including the publish/group-delete serialization;
   - `portal-results-exposure.integration.test.ts` (3, not the viewer case).

   Run them; they fail.
2. **Implement.** Green; the route-authorization guard and the swagger checks are green.
3. Lint and type-check.

**Done when:** a member can publish their own pin as a group they belong to through the API, every refusal names what's missing, and changes are audited.

**Risk:** a lock-order deadlock with `GroupService.remove`. Take only the shared principal lock, then the pin row update. The serialization test proves both orders finish.

---

## Slice 6 — Run as each viewer

**Files**

- New: `apps/api/src/services/viewer-source.service.ts` (`candidates`, `choose`).
- Edit: `pin-definer.service.ts`, the viewer branch of `resolveExecution` (choices, default, key `viewer:<user>:<hash>`).
- Edit: `portal-result-pin.service.ts`: `materialize` records `sources`.
- Edit: `pin-definer-change.service.ts`: `viewer` needs `write`, and records `sources` if missing (`422 PORTAL_RESULT_SOURCES_UNRESOLVED`).
- Edit: `portal-results.router.ts`: `GET /:id/viewer-sources`, `PUT /:id/viewer-sources/:key`; exposure's viewer case.
- Edit: `api-codes.constants.ts`: `…SOURCES_UNRESOLVED`, `…SOURCE_INVALID`, `…NOT_VIEWER_MODE`.
- Edit: the route map and swagger.

**Steps**

1. **Tests:**
   - `viewer-source.service.test.ts` (5);
   - the viewer cases of `pin-definer.service.test.ts`;
   - `portal-results-viewer-mode.integration.test.ts` (9): the West rep, the admin, a non-reader, choosing among views, no shared handles, per-viewer tile `scopeHash`, sources recorded on switch;
   - the remaining viewer cases in the definer and exposure integration tests.

   Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the issue's Revenue by region acceptance case passes end to end through the API.

**Risk:** dissolve precompute per viewer. Confirm it's enqueued lazily on first serve and reaped by the existing purge (assert there's no enqueue on switch).

---

## Slice 7 — Web SDK and query keys

**Files**

- Edit: `apps/web/src/api/portal-results.api.ts`: `setDefiner`, `previewDefiner`, `viewerSources`, `chooseViewerSource`, `exposure`. The mutations declare `onPermissionDenied` and callers pass `invalidate: [portalResults.root]`.
- Edit: `apps/web/src/api/keys.ts`: `portalResults.data(id, executionKey?)`, `viewerSources(id)`, `exposure(id)`.
- Edit: the data query caller to key by `executionKey` from the GET payload.

**Steps**

1. **Tests:** SDK tests for URLs and invalidation; the `permission-denied-invalidation` and `mutation-invalidate` guards stay green; a data-hook test showing two execution keys don't share a cache entry. Run them; they fail.
2. **Implement.** Green.
3. Lint and type-check.

**Done when:** the SDK exposes the five calls, and a viewer's data is cached under their execution key.

> **Amended in slice 7.** The data query isn't keyed by execution key: the GET payload doesn't carry one, and within a browser session a reader's execution only changes through `setDefiner` / `chooseViewerSource`, whose callers invalidate `portalResults.root` (which holds `data`). Different readers are different sessions. The slice instead pins every pin query under `root`, and adds the `group-deleted` refusal to `pin-data.util` (the server sends it to callers with publish).

---

## Slice 8a — UI components and stories (sign-off gate)

**Files**

- New: `apps/web/src/components/PinAccessSetting.component.tsx` (`PinAccessSettingUI` only in this slice), `PinDefinerPreviewDialog.component.tsx` (UI), `ViewerSourcePicker.component.tsx` (UI).
- New: `apps/web/src/stories/PinAccessSetting.component.stories.tsx`:
  - each mode;
  - person and group hidden without `publish`;
  - viewer disabled with its reason;
  - the deleted-group state.
- New: `PinDefinerPreviewDialog.component.stories.tsx` (before/after, pending, refusal), `ViewerSourcePicker.component.stories.tsx`.
- Edit: `PinnedResultCard.component.tsx`: the three labels (pure props).

**Steps**

1. **Tests:** `PinAccessSetting.test.tsx` (7), `PinDefinerPreviewDialog.test.tsx` (the 9-case dialog checklist), `ViewerSourcePicker.test.tsx` (3), the card label tests. Run them; they fail.
2. **Implement.** Green; axe in every test.
3. Lint and type-check.

**Gate:** product signs off the stories (Components/PinAccessSetting, PinDefinerPreviewDialog, ViewerSourcePicker, the PinnedResultCard labels) **before 8b**. Feedback is folded in here.

---

## Slice 8b — Wiring, labels and the share line

**Files**

- Edit: the three components gain their containers (the SDK from slice 7; an async group picker, no frontloaded list).
- Edit: `apps/web/src/views/PinnedResultDetail.view.tsx`: the access setting, mode labels, deleted-group state and viewer source picker.
- Edit: `apps/web/src/components/ShareDialog.component.tsx`: the exposure line for a pin ("about N" on a null count) and the viewer line.

**Steps**

1. **Tests:** `ShareDialog.test.tsx` (3); `PinnedResultDetail` view tests for the labels and deleted-group state (5); the web guards (`action-gate`, `permission-copy`, `dialog-contract`) stay green. Run them; they fail.
2. **Implement.** Green; run `npm run lint:web-bundle` (the pin page is a lazy route; confirm the entry chunk is unchanged).
3. Lint and type-check.

**Done when:** publish, unpublish and viewer mode work from the pin page with a preview, and the share dialog says what it exposes.

> **Amended in slice 8b.** The group picker needed an endpoint: `GET /api/groups/mine?q=&limit=` lists the caller's own live groups in the org by name (`/api/groups` needs custom RBAC authoring, and the share grantee search lists every group the caller can read, not only theirs). The Data access dialog mounts only while open. A preview that fails holds Confirm ("The preview didn't load") rather than loading forever. A deleted group's notice carries a "Choose access" action for a caller who can change it. After code review: the share line lists only the views the pin's query reads and the caller can read themselves, counted one at a time; it and the preview count against the org's widget-refresh window (429); `/mine` leaves out a group the caller can't read; and recording a pin's sources for each viewer skips the session's `_meta_*` catalogue. The share line counts per source; a count that ran out of time reads "more rows than could be counted quickly" rather than "about N".

---

## Slice 9 — Docs

**Files**

- Edit: `packages/core/src/content/glossary.util.ts` ("Published pin", "Run as each viewer"), `faq.util.ts` ("Whose data does a shared pin show?"), `troubleshooting.util.ts` (refused publish naming `publish` and group membership; a deleted group; no readable source).
- Edit: `apps/web/src/utils/glossary-routes.util.ts` if a new term links a page.
- Edit: the release note, refined to the shipped wording.
- Check: `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` rows for the new dialog and radio group pattern; README/CLAUDE.md conventions (the principal-typed context deserves a line in `apps/api/CLAUDE.md` → "Authorization").

**Steps**

1. **Tests:** core content pins, `help-findability.test.ts` (an alias for "publish pin as group"), and `permission-copy` (no role names). Run them; they fail.
2. **Implement.** Green.
3. Lint, type-check, `lint:release-notes`.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | principal context, group sets | api suites unchanged |
| 2 | `publish` verb, seed, backfill | migrations lint, backfill coverage |
| 3 | principal-aware sessions | full api suites |
| 4 | definer modes, migration, `resolveExecution` | `role` count = 0 |
| 5 | definer, preview and exposure routes | route map, swagger |
| 6 | viewer mode | issue's Revenue by region case |
| 7 | web SDK, keys | invalidation guards |
| 8a | UI components and stories | **product sign-off** |
| 8b | wiring, share line | bundle budget |
| 9 | Help, troubleshooting, docs | findability, copy guards |

## Cross-slice notes

- **Migrations:** slice 2 (the backfill) runs before slice 4 (schema). Number them as generated, and commit each with its journal and snapshot in its own slice.
- **Core changes:** slices 2, 4, 5 and 9 change core. Rebuild core before api/web runs and before any local smoke, since the dev servers run a stale core dist.
- **`executionKey`:** introduced in slice 3 (user-only), given meaning in 4 (group) and 6 (viewer), and consumed by the web in 7. No test asserts a cross-slice future value.
- **Security review:** required (auth, data access). Run `/security-review` after slice 8b, before smoke. The engine diff (slice 1) and the alias build (slice 3) are the parts to point it at.
- **Smoke and adversarial:** `/smoke 1248` after slice 9. The adversarial probes target the publisher-deny boundary, cross-viewer cache leakage, a group deleted mid-publish, and alias injection through a crafted `view_key`.
- **Docs in this PR:** Help (slice 9), the release note (slice 1, refined in 9), the ACR rows, and `apps/api/CLAUDE.md`. There's no agent tool, so the tool, mirror and prompt surfaces stay untouched.

## Next step

Implementation starts on `feat/1248-pin-runs-as` with slice 1, tests first and one commit per slice, once this plan is confirmed.
