# In-app release notes — Discovery

**Issue:** [EnterpriseBT/portal-ai#1128](https://github.com/EnterpriseBT/portal-ai/issues/1128)

**Why this exists.** Every prod release (`vX.Y.Z`, published from `main`) ships features, behaviour changes and fixes, but the only record of them is the git history and the hand-written GitHub release body, which `docs/PROD_DEPLOY.runbook.md:42` calls "the deployment journal". Both are written for contributors. A user who reported a bug can't tell it was fixed, and a new capability goes unnoticed unless someone points it out.

The work has three parts. Each PR records a short, user-facing note as part of the change. A release compiles those notes into its version's notes. The app shows them to every member: on a What's New surface they can open at any time, and once through a notice after they arrive on a new version.

## The current shape

### How the running app knows its version

| Piece | Location | Note |
|---|---|---|
| Polled update check | `apps/web/src/utils/app-version.util.ts:10-55` | Polls `/version.json` every 60s and compares it with the value at page load. Dismissal lives in React memory only (`:49`). |
| `version.json` | `apps/web/vite.config.ts:42-58`, `utils/build-version.util.ts:25-30` | Contains `VITE_APP_SHA`, or `"dev"`. It's a **commit SHA, not a release tag**. |
| Update banner | `components/UpdateBanner.component.tsx:29-62` (in-file reasoning `:11-19`) | "A new version is available", with Reload. Mounted outside the router and outside `Authorized` (`Application.tsx:17-21`), so it knows nothing about the user. |
| Release tag in the bundle | `vite-env.d.ts:7-8` (`VITE_APP_VERSION`) | Set to `tag_name \|\| sha` in `deploy-prod.yml:308-309`. Shown only in the sidebar's App version modal (`SidebarNav.component.tsx:328-329`). |
| API version | `apps/api/src/environment.ts:3-4`, `routes/health.router.ts:80-84` | `BUILD_VERSION` / `BUILD_SHA`, returned by `GET /api/health`. |
| Package versions | every `package.json` | Always `0.0.0`. **The GitHub release tag is the only source of truth for "v1.3.1".** |

### Release pipeline

- `deploy-prod.yml:26-28` runs on `release: published` and nothing else. The tag reaches the web build as `VITE_APP_VERSION`, and reaches the API and residency web images as `BUILD_VERSION` (`:398-399`, `:459-460`; `apps/web/Dockerfile:15-29`). Images are tagged `prod-<sha>` (`:426`, `:494`).
- Residency: `deploy/helm/portalai/Chart.yaml:11` has `appVersion: "0.0.0"`, and customers pin images with `image.{api,web}.tag` (`values.yaml:10-17`). The web bundle's only runtime config is `window.__RUNTIME_CONFIG__` (`utils/runtime-config.util.ts:4-23`). **Anything bundled into the web build ends at the version that build is**, with no call to our SaaS.
- There's no CHANGELOG, `.changeset/` or release-please config.

### Help and its content

- `views/Help.view.tsx` has four hardcoded tab indices (`:67-70`, `:99-104`, `:288-291`). Addressing goes through `HelpTab` / `HELP_TAB_INDEX` / `normalizeHelpSearch` and the `#<surface>-entry-<slug>` anchors (`utils/routes.util.ts:87-181`). The route is `routes/help.tsx:7-21`.
- Help content is **static TypeScript data in `packages/core/src/content/`**, exported as `@portalai/core/content`. The web app, the marketing site and the API's `platform_help` tool (`apps/api/src/tools/platform-help.tool.ts:3-14`) all use it. Content bundled from core is the established pattern, and none of it is served by an API.

### Per-user state

- Nothing stores per-user preferences or "seen" state. `users.table.ts:16-35` holds identity, `lastLogin` and `baseColumns` (`created`). The `users` table is global, not per org.
- `favorites.table.ts:11-47` (#1072) is the nearest precedent for a row only its own user reads.
- `GET /api/profile` (`profile.router.ts:75-133`, contract `core/src/contracts/auth.contract.ts:69-76`) returns `userId` and `lastLogin` but **not `users.created`**.

### Notices

- One Notifications region (`utils/notifications-root.util.ts:1-29`). Toasts and `UpdateBanner` both portal into it.
- `ToastOptions` (`utils/toast.context.tsx:22-27`) carries `action` and `autoHideMs`. There is **no `onDismiss` hook**: the provider owns dismissal.
- The toast rule in `CLAUDE.md` says a toast reports the outcome of an action. A polled condition isn't one, which is why `UpdateBanner` is a recorded exception.

### CI

- Every suite runs on `push` (`branches-ignore: main`). **No workflow reads PR metadata**: there's no `pull_request` trigger, and nothing reads the PR body or labels.
- `scripts/integration-skip-base.mjs:31,47-76` already classifies a branch's changed files against a base.
- Gating lints are steps in Unit Tests' `checks` job (`unit-test.yml:66-146`). Most self-test against embedded fixtures. A new step costs nothing against the 20-job budget (`check-ci-cache.mjs:393-411`). A new job or workflow does count against it.

## The design space

### Decision 1: where a PR's entry lives

- **A. A file per change in the repo.** The PR adds `release-notes/unreleased/<branch-slug>.md`, with frontmatter `kind: feature | update | fix | none` and a body of 1–3 sentences. `kind: none` is the explicit "no user-facing change".
- **B. A `## Release note` section in the PR body,** checked on `pull_request` and collected from merged PRs at release.
- **C. Changesets.** Its model is per-package semver bumps, but our packages are pinned at `0.0.0` and the tag is the version.

| | A | B | C |
|---|---|---|---|
| Fits CI's push-only model | yes, with a branch diff like integration-skip | no: needs a new `pull_request` trigger, and the job budget | yes |
| Reviewed in the diff, versioned with the code | yes | no: the body can be edited after merge | yes |
| Compile has to call the GitHub API | no | yes | no |
| Fits how we version | yes | yes | no: bumps packages we don't version |

**Lean: A.** The note is part of the change, reviewed in the same diff, and CI checks it the way it already checks a branch's files. `none` makes "nothing user-visible" a decision someone recorded.

### Decision 2: when and how entries compile into a version

- **A. Release-prep PR.** `npm run release-notes:compile -- vX.Y.Z` moves the non-`none` unreleased entries into a dated version record in `packages/core/src/content/release-notes.util.ts`, deletes every unreleased file, and opens as a normal PR. It merges, and then the tag is cut.
- **B. Derive at build time from git.** The build lists the entry files added between the previous tag and this one. Entries never move.

| | A | B |
|---|---|---|
| A human edits the copy before it ships | yes, in the prep PR | no |
| Needs `.git` and tags inside the build | no | yes. Docker builds have no `.git`, and residency builds come from a context |
| The compiled notes are a plain, reviewable artifact | yes | no |
| Extra step per release | one PR | none |

**Lean: A.** The edit pass is where "no internal detail" actually gets enforced. It also keeps builds hermetic. `deploy-prod` gets a fail-closed preflight step: when the tag's tree still has non-`none` unreleased entries, compile was forgotten, and the deploy stops before building.

### Decision 3: where Version history lives

- **A. A fifth Help tab, `?tab=whats-new`.** It uses the two-way addressable-sections shape, with one anchor per version, `#whats-new-entry-<v1-4-0>`.
- **B. Its own route, `/whats-new`,** with a sidebar item.

**Decided: A** (user, 2026-12-01). The tab is **Version history**, `?tab=version-history`, with anchors `#version-history-entry-<slug>`. Help is already where users go to learn the product, and the addressing pattern (sanitizer, fail-open, anchors) exists and is documented. The notice links to the newest version's anchor, and the sidebar's App version modal links to the tab.

### Decision 4: the notice, and how it relates to `UpdateBanner`

- **A. `toast.info` with a "See what's new" action,** plus a new `onDismiss` on `ToastOptions` so dismissing it records the version as seen. Info toasts persist until dismissed. They're themed, stacked, deduped and portalled into the Notifications region.
- **B. A dedicated notice component** in the Notifications region, like `UpdateBanner`. It would be a third recorded exception to "a new local Snackbar is a bug".
- **C. Fold it into `UpdateBanner`.** That banner is SHA-polled and sits outside auth. It fires *before* the reload, when the new notes aren't loaded yet.

**Decided: extend `UpdateBanner`** (user, 2026-12-01). This supersedes the earlier lean toward A. The banner keeps its polled "update available" state, which now names the release from `version.json`. It gains a second state, *release arrival*: "You're on version X", with See what's new and Dismiss, shown when the user's seen mark is behind. The arrival state is still needed because a user who wasn't online during the deploy never sees the polled one. C's timing objection doesn't apply: the arrival state reads the bundle the user already loaded. This leaves the toast rule unchanged, and widens the banner's existing recorded exception rather than adding a new one.

### Decision 5: where "seen" lives

- **A. A high-water mark on `users`:** `release_notes_seen_version text NULL`.
- **B. One ack row per user per version.**
- **C. `localStorage`.** This fails the acceptance criterion about other devices.

**Lean: A.** Notes are the same for everyone, so one per-user mark answers "is there anything newer". It sits on the global `users` row, so switching org doesn't replay a notice.

- **Writes.** `PUT /api/profile/release-notes-seen { version }` only ever raises the mark, in one conditional `UPDATE` that compares `string_to_array(version, '.')::int[]`. Two tabs acknowledging at once can't lower it.
- **Validation.** The API validates `version` against core's `RELEASE_NOTES`. The API image is built from the same commit as the web bundle, residency included.
- **New users.** Each version record carries a `date`, and the profile adds `created`. When the mark is `NULL`, only versions dated on or after `created` count. A new user isn't shown older releases, and an existing user still sees the first release that ships notes.

## Tradeoff comparison

| | File entries (1A) | Prep-PR compile (2A) | Help tab (3A) | `UpdateBanner` arrival state (4) | `users` mark (5A) |
|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes |
| New pattern | entry dir + lint | release step | none (existing shape) | widens an existing exception | one column |

## Recommendation

1. A PR with a user-visible change adds `release-notes/unreleased/<branch-slug>.md`, with frontmatter `kind: feature | update | fix | none` and 1–3 sentences in the user's terms. `kind: none` records "no user-facing change".
2. `npm run lint:release-notes`, a step in Unit Tests' `checks` job, diffs the branch against its merge base with `origin/main`. It fails when shipped source changed and no entry was added: non-test files under `apps/web/src`, `apps/api/src`, `packages/core/src` and `packages/spreadsheet-parsing/src`. It also validates every entry's schema and copy. It self-tests on fixtures, like its siblings.
3. `npm run release-notes:compile -- vX.Y.Z` writes a version record (`version`, `date`, and `features` / `updates` / `fixes`) newest-first into `packages/core/src/content/release-notes.util.ts`, and deletes the unreleased files. When no entry is user-visible, it writes no record. The prep PR merges, then the tag is cut.
4. `deploy-prod.yml` preflight fails the deploy when the tag's tree still holds non-`none` unreleased entries.
5. Help gets a fifth tab, **Version history** (`version-history`), listing version records newest first, grouped into new features / updates / bug fixes, each version anchored `#version-history-entry-<slug>`. The App version modal links to it.
6. `users.release_notes_seen_version` (nullable text) stores the mark. `GET /api/profile` returns it and `created`. `PUT /api/profile/release-notes-seen` raises it monotonically and validates the version against `RELEASE_NOTES`.
7. `UpdateBanner` gains a release-arrival state, fed from `AuthorizedLayout`. It shows when the newest record is newer than the effective mark, which is the stored mark, or the user's `created` date when none is stored. Dismissing it, following See what's new, or opening the tab acknowledges the newest version.
8. `version.json` carries the release tag, so the polled state reads "Version X is available. Reload to see what's new." The banner's in-file exception note is widened. The toast rule is unchanged.
9. A copy guard in core holds every entry and record to the same rules: no `#123`, no paths or backticks, no role names (it reuses the permission-copy patterns), and length limits.
10. Docs: CLAUDE.md (the PR checklist, the docs-sync inventory, `UpdateBanner`'s recorded exception in the toast section), `docs/PROD_DEPLOY.runbook.md` (the prep PR, and step 3's journal stays separate), `.github/pull_request_template.md`.

## Open questions

1. **What counts as user-visible for the CI check?** A path rule can't tell a refactor from a feature. **Decided:** all shipped source (user, 2026-12-01). The rule is conservative and path-based (recommendation 2), with `kind: none` as the cheap explicit escape hatch. A missing note should be a decision, as the issue requires.
2. **One notice per missed version, or one for the newest?** A user away for three releases could get three notices. **Decided:** one banner naming the newest version (user, 2026-12-01). It links to the tab, which shows every version, and the ack raises the mark to the newest.
3. **Where entries render, and in what format.** **Lean:** plain text, no Markdown. The notes are short sentences, and plain text keeps the copy guard simple.
4. **Can a prep PR merge between the tag and the deploy?** No. The tag points at a commit, and the preflight reads that commit's tree. **Lean:** document the order (prep PR, then tag) and let the preflight catch a mistake.
5. **Does `platform_help` search the notes?** That would answer "was X fixed?". **Decided:** out of scope (user, 2026-12-01). It can be a follow-up.

## Enterprise-scale considerations

- **Concurrency & correctness:** the mark is raised by a monotonic conditional `UPDATE`, so concurrent tabs and devices can't lower it, and an ack is idempotent. Lean: as above.
- **Accuracy & auditability:** the compiled record is committed, reviewed and tied to its tag through git. Lean: no extra ledger is needed.
- **Failure modes:** if the profile fetch or the ack fails, no notice shows, or it shows again next load. That fails toward quiet, and the tab is unaffected because it's static data. A forgotten compile is caught by the preflight. Lean: fail open on the notice, fail closed on the release.
- **Scale & unbounded growth:** records grow by one per release. Lean: lazy-load the records with the What's New tab chunk, so the main bundle carries only the newest version's id and date.
- **Multi-tenancy:** same notes for every org (the issue rules out targeting). The mark is per user, not per membership. Lean: N/A beyond that.
- **Contract stability:** a version record has a stable shape. Adding targeting later would mean optional fields on an entry, without changing the mark. Lean: as above.
- **Data lifecycle:** versions follow release tags, the business unit. Unreleased files are deleted at compile, and git keeps them. Lean: no retention needed.

## What this doesn't decide

- A public changelog, email, and notes in the GitHub Release body: out of scope in the issue.
- Backfilling earlier releases: out of scope. The first record is the first release after this ships.
- App-dev notes: app-dev has no tag, so the tab shows only compiled records there.
- Changes to `UpdateBanner`'s behaviour: it stays as it is.

## Next step

`docs/RELEASE_NOTES.spec.md` pins the entry format, the version record type, the profile and ack contract, the lint's path rule, and the Help tab's address. `docs/RELEASE_NOTES.plan.md` slices it roughly as follows:

1. Core record type and copy guard.
2. Entry dir, `lint:release-notes` and the compile script.
3. DB column and profile/ack API.
4. Help tab.
5. The banner's arrival state.
6. `deploy-prod` preflight and docs.
