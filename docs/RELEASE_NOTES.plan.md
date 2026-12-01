# In-app release notes — Plan

**This is the test-first sequence for the spec's surface:**

- the per-PR entry check and the compile/preflight CLI;
- core's release-note data;
- the `users` "seen" mark and the profile API;
- Help → Version history;
- the release state on `UpdateBanner`, in two steps (the polled copy, then the arrival notice);
- the deploy preflight and the docs.

Spec: `docs/RELEASE_NOTES.spec.md`. Discovery: `docs/RELEASE_NOTES.discovery.md`. Issue: #1128. Nothing it depends on is in flight.

There are seven slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1128-release-notes` / PR #1157**: one feature, one PR (`CLAUDE.md` → "Phase = commit, not PR").

Run tests through each package's npm scripts. Never invoke jest directly.

```bash
npm run lint:release-notes                       # repo root — the script self-test + branch check
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit && npm run test:integration -- --testPathPattern='profile|users.repository'
cd apps/web && npm run test:unit -- --testPathPattern='<touched files>'
```

Each slice:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary. Run `npm run build` after any core change (core's NodeNext build catches a missing `.js` extension that type-check misses).
5. Move to the next slice.

**Why this order.** Leaf logic first, wiring last:

- **Slice 1:** the entry format, the check, compile and preflight. These are pure Node scripts that depend on nothing in the app. The check goes live first, so every later slice on this branch is held to it. That's why this branch's own entry lands here.
- **Slice 2:** core's `ReleaseNoteRecord` type, helpers and empty data file. Both the API (validation) and the web app (tab, banner) read it.
- **Slice 3:** the column, the repository method and the profile API. It needs slice 2 for `findReleaseNote`.
- **Slice 4:** Help → Version history. It needs slice 2 only. Props-driven, with no arrival yet.
- **Slice 5:** `version.json`'s `release` and the polled banner copy. Web only, with no user state.
- **Slice 6:** the arrival state. It needs 2 (latest record), 3 (profile and ack) and 4 (the tab it links to and acknowledges from).
- **Slice 7:** the deploy preflight job and documentation sync.

There's one migration, in slice 3.

---

## Slice 1 — Entry files, `lint:release-notes` and the compile/preflight CLI

This slice makes the per-PR note a requirement and gives a release a way to compile the notes.

**Files**

- New:
  - `scripts/release-notes.lib.mjs`: `KINDS`, `parseEntry`, `validateEntry` with `COPY_RULES`, `isShippedSource`, `requiresEntry`, `compileRecord`, `renderDataFile`, `DATA_FILE` (spec → Surface).
  - `scripts/release-notes.mjs`: the `check`, `compile`, `preflight` and `--self-test` commands, with embedded fixtures.
  - `release-notes/unreleased/README.md`: the format, kinds, copy rules, and when to use `none`.
  - `release-notes/unreleased/1128-version-history.md`: `kind: feature`, this PR's own entry.
- Edit:
  - Root `package.json`: `lint:release-notes`, `release-notes:compile`.
  - `.github/workflows/unit-test.yml`: the `checks` Checkout gets `fetch-depth: 0`, plus the new step after `lint:migrations`.

**Steps**

1. **Self-test fixtures (spec → TDD "Scripts", ≈ 22 cases).** Cover parse, the copy rules, `requiresEntry` (including the release-prep exemption and an empty diff), compile grouping and refusals, and preflight. Write them, run `node scripts/release-notes.mjs --self-test`, and watch them fail.
2. **Implement the lib, then the CLI.** Use Node builtins only (`node:fs`, `node:child_process` for `git merge-base` and `git diff --name-status`), so the deploy preflight runs without `npm ci`.
   - `renderDataFile` emits the data file. `compile` then runs the repo's own `node_modules/.bin/prettier --write` on it, so `format:check` stays green.
   - The self-test reads the rendered array literal back and compares it with the input records. The full import round trip is slice 2's core test.
   - Green.
3. **Real-tree run.** Run `npm run lint:release-notes` on this branch. It passes, because no shipped source has changed yet and the entry is valid.
4. Run `npm run lint:ci-cache` (the workflow edit) and `npm run lint:doc-pointers`.

**Done when:** the self-test is green, the real-tree check passes, and `lint:ci-cache` is green with the new step and the deeper checkout.

**Risk:** `fetch-depth: 0` slows the `checks` checkout a little. If it's measurable, switch to `fetch-depth: 0` with `filter: blob:none`. The check itself only needs the commit graph.

---

## Slice 2 — Core release-note data and helpers

**Files**

- New:
  - `packages/core/src/content/release-notes.util.ts`: the `ReleaseNoteRecord` type, `parseReleaseVersion`, `compareReleaseVersions`, `latestReleaseNote`, `findReleaseNote`, `releaseVersionSlug`, and the re-export of `RELEASE_NOTES`.
  - `packages/core/src/content/release-notes.data.ts`: generated, starts as `[]`. It imports the type with `import type` to avoid a runtime cycle.
  - `packages/core/src/__tests__/content/release-notes.util.test.ts` (spec → TDD "Core", ≈ 10).
- Edit: `packages/core/src/content/index.ts` to export it, with a `.js` extension.

**Steps**

1. **Tests:**
   - version parsing and ordering, including `1.10.0 > 1.9.0` and the `v` prefix;
   - the slug;
   - the `RELEASE_NOTES` invariants;
   - lookups.

   The invariant tests use fixture records alongside the real (empty) array, so they test something before the first release. **Round trip:** feed `renderDataFile` (imported from `scripts/release-notes.lib.mjs` by relative path) two fixture records, write the output to a temp `.ts` file, import it, and expect deep equality. Run them; they fail.
2. **Implement.** Green. Run `npm run build` at the root, since this is a core change.

**Done when:** the core cases pass, the build is green, and nothing outside core imports it yet.

**Risk:** importing an `.mjs` from the repo root into a core jest test may fall outside core's `moduleNameMapper` or transform. If it does, move the round trip into slice 1's self-test using `node --experimental-strip-types` to import the temp file. Either way, the test proves the rendered file is valid TypeScript that loads.

---

## Slice 3 — The `users` mark and the profile API

**Files**

- Edit:
  - `apps/api/src/db/schema/users.table.ts`, `packages/core/src/models/user.model.ts` (optional and nullable), `apps/api/src/db/schema/zod.ts`, `type-checks.ts`.
  - `apps/api/src/db/repositories/users.repository.ts`: `raiseReleaseNotesSeen`.
  - `packages/core/src/contracts/auth.contract.ts`: `created` and `releaseNotesSeenVersion` on the GET response, plus `AcknowledgeReleaseNotesBodySchema` and `AcknowledgeReleaseNotesResponseSchema`.
  - `apps/api/src/constants/api-codes.constants.ts`: `PROFILE_RELEASE_UNKNOWN`, plus `PROFILE_INVALID_PAYLOAD` if it's missing.
  - `apps/api/src/routes/profile.router.ts`: GET adds the two fields, and the new `PUT /api/profile/release-notes-seen` with its `@openapi` block.
  - `apps/api/src/config/swagger.config.ts`: register both schemas.
  - `apps/api/src/__tests__/config/route-authorization.map.ts`: classify the route, with its `locks`.
- New: `apps/api/drizzle/0145_users-release-notes-seen-version.sql`, its journal and its snapshot.
- Tests: `…/__integration__/db/repositories/users.repository.integration.test.ts` (≈ 5) and `…/__integration__/routes/profile.router.integration.test.ts` (≈ 7).

**Steps**

1. **Repository tests:**
   - `NULL` → version;
   - raise;
   - no lowering;
   - an equal version is idempotent;
   - `1.10.0` beats `1.9.0`.

   Run them and watch them fail.
2. **Column and model.** Add both, then run `cd apps/api && npm run db:generate -- --name users-release-notes-seen-version` and `npm run db:migrate`. Implement `raiseReleaseNotesSeen` as the one conditional `UPDATE`, with the read-back when no row returns. Green.
3. **Route tests:**
   - GET returns the new fields;
   - PUT returns 200 with the mark;
   - an unknown version returns 400 `PROFILE_RELEASE_UNKNOWN`;
   - a strict-schema violation or bad format returns 400 `PROFILE_INVALID_PAYLOAD`;
   - a non-JSON body returns 415;
   - a lower PUT is a no-op;
   - each user's mark is isolated.

   The version lookup goes through a thin static, `ReleaseNotesService.isKnownVersion`, so the test can `jest.spyOn` it with fixture versions rather than depend on real (empty) data. Run them; they fail.
4. **Implement the route.** Green. Then:
   - run the route-authorization guard and `lint:migrations` (an additive column, so it's clean);
   - add `ReleaseNotesService` to the API, a one-method static over core's `findReleaseNote`;
   - run `npm run build` at the root, since the core contract changed and web's typed profile fixtures may need the two new fields.

**Done when:** the repository and route cases pass, the route map guard is green, and the root build is green.

**Risk:**
- The `string_to_array(...)::int[]` cast throws on a malformed stored value. Only this validated path writes the column, and a test asserts that format.
- Commit the migration's `.sql`, journal and snapshot together.

---

## Slice 4 — Help → Version history

**Files**

- New: `apps/web/src/components/VersionHistory.component.tsx` (pure UI) and `apps/web/src/__tests__/VersionHistory.test.tsx` (≈ 6).
- Edit:
  - `apps/web/src/utils/routes.util.ts`: `HelpTab.VersionHistory`, index 4, the anchor surface and its prefix.
  - `apps/web/src/views/Help.view.tsx`: `TAB_VERSION_HISTORY`, the tab and panel, the `releaseNotes` prop (the container passes `RELEASE_NOTES`), and no search bar on this tab.
  - `apps/web/src/components/SidebarNav.component.tsx`: the App version modal's "Version history" link.
- Tests: `routes.util.test.ts` (+3), `HelpView.test.tsx` (+3), `SidebarNav.test.tsx` (+1).

**Steps**

1. **Tests:**
   - `VersionHistory` orders versions newest first;
   - groups appear in order and empty ones are omitted;
   - headings are `h2` for a version and `h3` for a group;
   - the anchor id;
   - the empty state;
   - axe passes;
   - the routes util normalizes the tab, drops a category on it and parses its anchor;
   - Help renders fixture records, hides search on the tab, and selects the tab from its anchor;
   - the sidebar modal has the link.

   Run them and watch them fail.
2. **Implement.** Green. The tab ships showing "No release notes yet." until the first compile.

**Done when:** the web cases pass, `route-exports` and `component-axe` guards are green, and Help still renders exactly one `h1`.

**Risk:** Help's tab indices are hardcoded in three places (spec → current shape). Adding index 4 has to touch all three and keep `HELP_TAB_INDEX` in sync, and the routes test pins it.

---

## Slice 5 — `version.json` names the release, and the polled banner says so

**Files**

- Edit:
  - `apps/web/src/utils/build-version.util.ts`: `resolveBuildRelease`.
  - `apps/web/vite.config.ts`: emit `{ version, release }`.
  - `apps/web/src/utils/app-version.util.ts`: `latestRelease`.
  - `apps/web/src/utils/update-notice.context.tsx`: `notice: { kind: "update-available", release }`.
  - `apps/web/src/components/UpdateBanner.component.tsx`: the `notice` union, the update-available copy, and `linkComponent`, which this state doesn't use yet.
- Tests: `build-version.util.test.ts` (+3), `app-version.util.test.tsx` (+1), `UpdateBanner.test.tsx` (the update-available cases with and without a release, `notice: null`, axe).

**Steps**

1. **Tests.** Run them; they fail.
2. **Implement.** `SkipLinks` keeps reading `open`, and its tests stay green unchanged. Green.

**Done when:** the polled banner names the release on a tagged build, falls back to today's copy otherwise, and the existing banner tests pass.

**Risk:** none. Behaviour on app-dev and local is unchanged, because `release` is `null` there.

---

## Slice 6 — The arrival notice

**Files**

- New:
  - `apps/web/src/utils/release-arrival.util.ts`: `computeReleaseArrival` and `useReleaseArrival`.
  - `apps/web/src/__tests__/release-arrival.util.test.ts` (≈ 7) and `apps/web/src/__tests__/update-notice.context.test.tsx` (≈ 4).
- Edit:
  - `apps/web/src/api/auth.api.ts`: `acknowledgeReleaseNotes` (`useAuthMutation`, `PUT`).
  - `apps/web/src/utils/update-notice.context.tsx`: `useRegisterReleaseArrival`, precedence, and `openNotes`.
  - `apps/web/src/components/UpdateBanner.component.tsx`: the arrival state, See what's new as a `linkComponent` link, and the widened exception comment.
  - `apps/web/src/Application.tsx` and `apps/web/src/routes/__root.tsx`: move `<UpdateBanner />` into `RootComponent`.
  - `apps/web/src/layouts/Authorized.layout.tsx`: call `useRegisterReleaseArrival(...useReleaseArrival())`.
  - `apps/web/src/views/Help.view.tsx`: the container acknowledges the pending arrival on the Version history tab.
- Tests: `UpdateBanner.test.tsx` (arrival copy, the link and `onOpenNotes`, Dismiss, axe in this state), plus a `HelpView.test.tsx` case that opening the tab calls `openNotes`.

**Steps**

1. **Tests:**
   - `computeReleaseArrival`'s seven cases (spec → TDD "Web");
   - the context: precedence, dismiss and `openNotes` acknowledge, and no registration means no arrival;
   - the banner's arrival cases.

   Run them and watch them fail.
2. **Implement** the pure function, then the hook and SDK endpoint, then the context, then the banner and its mount move. Green.
3. **Guards.**
   - `effect-mutation`: the Help acknowledgement runs from an effect, through `mutateAsync` with no per-call options.
   - `mutation-invalidate`: the refresh goes in the `invalidate` option.
   - `route-exports`: `__root.tsx` exports only `Route`.
   - `component-axe`.

**Done when:**
- the arrival cases pass and every web guard is green;
- the full web suite for the touched files passes;
- a manual check on the dev stack works: `UPDATE users SET release_notes_seen_version = NULL` against a fixture record shows the banner once, and dismissing it persists across a reload.

**Risk:**
- Moving the mount changes the banner's position in the tree. `UpdateBanner.test.tsx` and the route-announcer tests are the safety net.
- The dev stack has no records until the first compile. For the manual check, temporarily add a record to `release-notes.data.ts` locally, and don't commit it.

---

## Slice 7 — Deploy preflight and documentation sync

**Files**

- Edit `.github/workflows/deploy-prod.yml`:
  - a new `release-notes-preflight` job on a pinned `ubuntu-26.04` (ci-cache rule 7), running checkout, `actions/setup-node`, then `node scripts/release-notes.mjs preflight --version "${{ github.event.release.tag_name }}"`;
  - `deploy-infra.needs` adds it.
- Docs to edit:
  - **`CLAUDE.md`:**
    - the PR workflow: every PR carries an entry, or `kind: none`;
    - the "Keeping Documentation in Sync" inventory: a row for release-note entries, and the release-prep step;
    - the Toast Pattern section: the widened `UpdateBanner` exception;
    - Addressable sections: the fifth tab.
  - **`docs/PROD_DEPLOY.runbook.md`:** "Cutting a release" gains step 0, the release-prep PR (`npm run release-notes:compile -- --version vX.Y.Z`, then edit the copy, review and merge). Step 3's journal stays the contributor record, and a troubleshooting row covers "preflight refused the tag".
  - **`.github/pull_request_template.md`:** a "Release note:" line.
  - **`packages/core/src/content/faq.util.ts`:** an entry, "How do I find out what changed in a new version?". It's a new user-facing concept, and Help search findability covers it automatically.
  - **`docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`:** check the rows for the new Help tab and the banner state, plus its report date.
- Test: the existing `faq.util.test.ts` and `help-findability.test.ts` cover the FAQ entry.

**Steps**

1. **Tests.** Run the FAQ and findability suites with the new entry; add an alias if findability misses. Run `npm run lint:ci-cache` against the edited `deploy-prod.yml`, and `lint:review-chain` if the PR checklist prose changed.
2. **Edit the docs.** Run the permission-copy guards (api and web), since they scan the durable docs.

**Done when:** `lint:ci-cache`, `lint:doc-pointers`, the FAQ, findability and permission-copy suites are all green, and every doc in the spec's file list has been updated.

**Risk:** the preflight can only really be exercised by a prod release. Before then, its fail and pass paths are covered by slice 1's self-test, and the job's wiring by `lint:ci-cache`.

---

## Sequence summary

| Slice | What lands | Gating check |
|---|---|---|
| 1 | Entry format, check, compile, preflight CLI, CI step | `lint:release-notes` self-test plus the real-tree check, `lint:ci-cache` |
| 2 | Core `ReleaseNoteRecord`, helpers, empty data | core `test:unit`, root `build` |
| 3 | `users` column, `raiseReleaseNotesSeen`, profile GET/PUT | api integration, route-map guard, `lint:migrations`, root `build` |
| 4 | Help → Version history, sidebar link | web unit (Help, routes, VersionHistory), axe and route guards |
| 5 | `version.json` release, polled copy | web unit (build-version, app-version, UpdateBanner) |
| 6 | Arrival state, ack, banner mount move | web unit (arrival, context, banner, Help), mutation and effect guards |
| 7 | `deploy-prod` preflight, docs, FAQ | `lint:ci-cache`, FAQ, findability and permission-copy suites |

## Cross-slice notes

- **The check applies to its own branch.** From slice 1 on, `Unit Tests` requires an entry whenever shipped source changes. `1128-version-history.md` satisfies it for the whole PR, and its copy has to pass the copy rules.
- **Run the root build after every core change** (slices 2 and 3). The contract change in slice 3 can ripple into web's typed profile fixtures.
- **There are no `RELEASE_NOTES` records until the first prod release compiles.** Tests always use fixture records (props in web, `spyOn` in the API). The real array stays `[]` in this PR.
- **The migration is slice 3 only.** Commit the `.sql`, journal and snapshot together, and run `db:migrate` locally, since `npm run dev` only seeds.
- **Doc sync is slice 7,** but the in-file `UpdateBanner` exception comment changes in slice 6, next to the behaviour it describes.
- **The smoke doc follows implementation** (`/smoke 1128`). The arrival banner across two devices and the preflight on a real release will be manual or backend steps.

## Next step

Once you've reviewed and confirmed discovery, spec and plan, implementation starts on `feat/1128-release-notes` with slice 1, tests first, one commit per slice.
