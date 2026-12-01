# In-app release notes — Spec

**Issue:** [EnterpriseBT/portal-ai#1128](https://github.com/EnterpriseBT/portal-ai/issues/1128) · **Discovery:** `docs/RELEASE_NOTES.discovery.md`

This spec pins the per-PR release-note entry and its CI check, the compile step that turns entries into a version's notes inside `@portalai/core/content`, and the deploy preflight. It also pins the `users` "seen" mark with its profile/acknowledge API, the Help → **Version history** tab, and the existing `UpdateBanner` extended to announce a new version once per user.

## Key decisions (flag for review)

1. **Entries are files.** A PR adds `release-notes/unreleased/*.md` with frontmatter `kind: feature | update | fix | none`. `none` is the explicit "no user-facing change" (discovery D1).
2. **CI scope is all shipped source.** Every non-test file under `apps/web/src`, `apps/api/src`, `packages/core/src` and `packages/spreadsheet-parsing/src` counts. The release-prep PR is exempt (see `lint:release-notes`).
3. **Notes compile in a release-prep PR** that merges before the tag. `deploy-prod` fails closed if the tag's tree still holds user-visible unreleased entries (D2).
4. **The notes are bundled data in core.** Residency installs get notes up to their own version, and the API validates acks against the same data. The whole record list ships in the main bundle: it's about 0.5 KB per release, so the discovery's lazy-loading idea is dropped as not worth the split.
5. **The notice is `UpdateBanner`, extended. It isn't a toast** (user decision). The banner gains a second state, *release arrival*. The toast rule in CLAUDE.md doesn't change, and `UpdateBanner`'s recorded exception widens from "a new bundle exists" to "the app's version changed".
6. **Version history is a fifth Help tab**, `?tab=version-history`, with one anchor per version (user decision).
7. **A user who missed several releases gets one banner, naming the newest version.** Acknowledging it marks every release up to that version as seen (user decision).
8. **"Seen" is a mark on the global `users` row, and it only moves forward.** A conditional `UPDATE` compares `int[]` versions, so two tabs can't lower it. When the mark is `NULL`, the user's `created` date stands in for it, so a new user isn't shown releases from before they joined.
9. **`platform_help` doesn't search the notes.** That's out of scope (user decision).

## Scope

### In scope

1. Entry directory, entry format, and the `scripts/release-notes.mjs` CLI (`check`, `compile`, `preflight`, `--self-test`).
2. `lint:release-notes` as a step in Unit Tests' `checks` job. `release-notes:compile` as a root script.
3. `deploy-prod.yml`'s `release-notes-preflight` job, which `deploy-infra` needs.
4. Core `release-notes.util.ts` (types and helpers) and the generated `release-notes.data.ts`.
5. `users.release_notes_seen_version` column, model, migration and repository method.
6. New `GET /api/profile/release-notes` (`created` and `releaseNotesSeenVersion`, DB only) and `PUT /api/profile/release-notes-seen`. `GET /api/profile` is unchanged: it calls Auth0's rate-limited `/userinfo` on every request, so the notice never reads it (code review #3).
7. Web: the `release` field in `version.json`, the arrival state, the `UpdateBanner` changes and its move into the router, the Help Version history tab, and a sidebar link from the App version modal.
8. Docs: CLAUDE.md, `docs/PROD_DEPLOY.runbook.md`, `.github/pull_request_template.md`, `apps/web/README.md` if it describes Help tabs.

### Out of scope

Each of these comes from the issue or from the decisions above:

- A public changelog, email, and notes in the GitHub Release body.
- Targeting notes by org, tier or role.
- Notes for app-dev deploys.
- Backfilling notes for past releases.
- `platform_help` search.
- Any change to how `UpdateBanner` decides a new bundle exists. It still compares SHAs.

## Surface

### Entry files: `release-notes/unreleased/<name>.md` (new dir, with a `README.md` explaining the format)

```md
---
kind: feature        # feature | update | fix | none
---
You can now pin a chart to a station from its portal.
```

- **Name.** `<issue>-<slug>.md` by convention. Any name ending in `.md` is accepted, except `README.md`. A branch may add several entries.
- **Body for `feature`, `update` and `fix`.** One paragraph of plain text (no Markdown), 1–300 characters after trimming.
- **Body for `none`.** May be empty. Anything there is a reason for reviewers and is never compiled.
- **Copy rules (`COPY_RULES`)** apply to non-`none` bodies. The checks reject:
  - an issue reference (`#\d+`);
  - a backtick;
  - a path-like token: `dir/file.ext`, a repo root such as `apps/`, or a source extension (`\.(tsx?|mjs|md|sql|ya?ml|json)\b`). Ordinary copy like "and/or" passes;
  - a role name (`\b(owners?|admins?|administrators?)\b`, case-insensitive, per #711);
  - an `http(s)://` URL.

  Org and customer names can't be detected mechanically. The release-prep PR review is the check for those.

### `scripts/release-notes.mjs` + `scripts/release-notes.lib.mjs` (new; Node builtins only, no `npm ci` needed)

```js
// lib
export const KINDS = ["feature", "update", "fix", "none"];
export function parseEntry(text, fileName) // → { kind, body } | throws EntryError(fileName, reason)
export function validateEntry(entry)       // → string[] violations (schema + COPY_RULES)
export function isShippedSource(path)      // non-test file under the four src roots
export function requiresEntry(changedPaths) // shipped source changed, ignoring DATA_FILE
export function compileRecord(entries, version, date) // → ReleaseNoteRecord | null when every entry is `none`
export function renderDataFile(records)    // → prettier-conformant TS source of release-notes.data.ts
export const DATA_FILE = "packages/core/src/content/release-notes.data.ts";
```

- **Test files.** `isShippedSource` excludes `__tests__/`, `*.test.ts(x)`, `*.stories.tsx` and `stories/`.
- **`check`** (what `lint:release-notes` runs, after `--self-test`):
  - Takes `base = git merge-base HEAD origin/main` and diffs `base..HEAD` by name and status.
  - Fails (exit 1) when `requiresEntry(changed)` holds and no `release-notes/unreleased/*.md` was **added or modified** in the diff.
  - Separately, fails on any invalid entry in `release-notes/unreleased/`.
  - Each failure prints the fix: add an entry, or one with `kind: none`.
  - An empty diff passes. That's the case on `main` under `deploy-dev`'s `workflow_call`.
- **`compile --version vX.Y.Z [--date YYYY-MM-DD]`** (`npm run release-notes:compile -- --version v1.4.0`):
  - Validates every entry and refuses any invalid one.
  - Refuses a version that isn't strictly greater than the newest record's.
  - Writes the record (date defaults to today, UTC) at the head of `DATA_FILE`, then deletes every unreleased entry except `README.md`.
  - When every entry is `none`, it writes no record and prints `no user-visible changes in vX.Y.Z`.
- **`preflight --version <tag>`.** Fails when any non-`none` entry remains in `release-notes/unreleased/`, which means compile was forgotten. Also fails when the tag isn't `vMAJOR.MINOR.PATCH`.
- **`--self-test`.** Runs embedded fixtures over parse, validate, requiresEntry (including the DATA_FILE exemption), compile and render, in the style of `check-ci-cache.mjs`.

### Root `package.json` scripts

- `"lint:release-notes": "node scripts/release-notes.mjs --self-test && node scripts/release-notes.mjs check"`
- `"release-notes:compile": "node scripts/release-notes.mjs compile"`

### `.github/workflows/unit-test.yml`, the `checks` job

- The Checkout step gets `with: { fetch-depth: 0 }`, because merge-base needs history.
- A new step, `Check this branch carries a release-note entry`, runs `npm run lint:release-notes`.
- It's a step, not a job, so ci-cache rule 8 is unaffected.

### `.github/workflows/deploy-prod.yml`

- A new job, `release-notes-preflight`: checkout, `actions/setup-node`, then `node scripts/release-notes.mjs preflight --version "${{ github.event.release.tag_name }}"`.
- `deploy-infra.needs` becomes `[unit-test, integration-test, static-checks, release-notes-preflight]`.

### Core: `packages/core/src/content/release-notes.util.ts` (new, exported from `content/index.ts`)

```ts
export interface ReleaseNoteRecord {
  version: string;   // "1.4.0" — no leading "v"
  date: string;      // "YYYY-MM-DD", UTC release date
  features: string[];
  updates: string[];
  fixes: string[];   // at least one of the three is non-empty
}
export { RELEASE_NOTES } from "./release-notes.data.js"; // readonly ReleaseNoteRecord[], newest first
export function parseReleaseVersion(v: string): [number, number, number] | null; // accepts "v1.4.0" | "1.4.0"
export function compareReleaseVersions(a: string, b: string): number;             // semver-numeric
export function latestReleaseNote(): ReleaseNoteRecord | undefined;
export function findReleaseNote(version: string): ReleaseNoteRecord | undefined;
export function releaseVersionSlug(version: string): string;                      // "1.4.0" → "1-4-0"
```

`release-notes.data.ts` is generated by `compile` and must not be edited by hand. It starts as `export const RELEASE_NOTES: readonly ReleaseNoteRecord[] = [];`. Being under `packages/core/src/content`, it's already scanned by web's `permission-copy.guard.test.ts`.

### DB: `users.release_notes_seen_version`

- `users.table.ts`: `releaseNotesSeenVersion: text("release_notes_seen_version")`, nullable, with no default and no index.
- `user.model.ts`: `releaseNotesSeenVersion: z.string().nullable().optional()`. Every create site is unaffected because the field is optional.
- `zod.ts` and `type-checks.ts` are updated so the bidirectional assignability checks stay green.
- `UsersRepository.raiseReleaseNotesSeen(userId: string, version: string, client?): Promise<string | null>` runs one statement and returns the stored mark after the call (idempotent):

```sql
UPDATE users SET release_notes_seen_version = $v, updated = $now, updated_by = $userId
 WHERE id = $userId AND deleted IS NULL
   AND (release_notes_seen_version IS NULL
        OR string_to_array(release_notes_seen_version, '.')::int[] < string_to_array($v, '.')::int[])
RETURNING release_notes_seen_version;
```

When no row is returned, it reads the current mark. The cast is safe because the only writer is this path, and it validates `^\d+\.\d+\.\d+$` first.

### API: profile

**`packages/core/src/contracts/auth.contract.ts`**

- New schemas:
  - `ReleaseNotesStateResponseSchema = z.object({ created: z.number().nullable(), releaseNotesSeenVersion: z.string().nullable() })`: `created` is the `users.created` ms, both `null` until the row syncs;
  - `AcknowledgeReleaseNotesBodySchema = z.object({ version: z.string().regex(/^\d+\.\d+\.\d+$/) }).strict()`;
  - `AcknowledgeReleaseNotesResponseSchema = z.object({ releaseNotesSeenVersion: z.string().nullable() })`.
- All three are registered in `apps/api/src/config/swagger.config.ts`.

**`GET /api/profile/release-notes`** (`profile.router.ts`, `@openapi`): the caller's row by token `sub` → `200 { created, releaseNotesSeenVersion }` (nulls with no row); `401 PROFILE_MISSING_TOKEN` with no subject. No Auth0 call. Route map: `exempt`, the caller's own row.

**`PUT /api/profile/release-notes-seen`** (`profile.router.ts`, with an `@openapi` block):

- **Caller.** The caller's user row is resolved from the token, never from the body.
- **Payload error.** An invalid body returns `400 PROFILE_INVALID_PAYLOAD` via `invalidPayload`.
- **Unknown version.** A version not in core's `RELEASE_NOTES` returns `400 PROFILE_RELEASE_UNKNOWN` (a new `ApiCode`), message "No release notes exist for version X."
- **No user row.** Returns `404 PROFILE_USER_NOT_FOUND`.
- **Success.** `200 { releaseNotesSeenVersion }`.
- **Route map.** `route-authorization.map.ts` classifies it `kind: "exempt"`, reason "the caller's own user row, resolved from the caller's own bearer token", with `locks: { none: "a per-user preference; no job touches users" }`.
- **Version lookup.** The route asks `ReleaseNotesService.isKnownVersion` (`apps/api/src/services/release-notes.service.ts`), a one-method static over core's `findReleaseNote`, so tests can stub it.
- **Unexpected failure.** Returns `500 PROFILE_RELEASE_ACK_FAILED`.
- **Read-only orgs.** `require-org-writable.middleware.ts` exempts `/profile/release-notes-seen`. The mark is the caller's own and writes no org data; gating it would re-show the notice on every load for every member of a lapsed org.

### Web

- **`version.json`.**
  - `build-version.util.ts` adds `resolveBuildRelease(env): string | null`. It returns `VITE_APP_VERSION` minus its leading `v` when that matches `^v\d+\.\d+\.\d+$`, and `null` otherwise (app-dev, local).
  - `vite.config.ts` emits `{ version, release }`.
  - `useAppVersion` returns `latestRelease: string | null` from the polled file.
- **`utils/release-arrival.util.ts`** (new).
  - Pure: `computeReleaseArrival({ latest, seenVersion, userCreatedMs }): string | null`. It returns `latest.version` when:
    - `seenVersion` is set and `compareReleaseVersions(latest.version, seenVersion) > 0`; or
    - `seenVersion` is `null`, `userCreatedMs` is known, and `latest.date >= utcDay(userCreatedMs)`.

    Otherwise it returns `null`, including when the profile hasn't loaded.
  - Hook: `useReleaseArrival()` reads `sdk.auth.releaseNotes()` (`queryKeys.auth.releaseNotes()`), and `acknowledge(version)` calls the new `sdk.auth.acknowledgeReleaseNotes()` (`useAuthMutation`, `PUT`) through `mutateAsync` with the call's `invalidate: [queryKeys.auth.releaseNotes()]` option. The banner hides locally the moment the user acknowledges.
- **`update-notice.context.tsx`.**
  - `UpdateNotice` becomes `{ open: boolean; notice: UpdateBannerNotice | null; dismiss(): void; openNotes(): void }`.
  - The provider owns the poll as it does today, and exposes `useRegisterReleaseArrival({ version, acknowledge })`. `routes/__root.tsx`'s `RootComponent` calls it with `useReleaseArrival()`'s output. It isn't `AuthorizedLayout`, because every route renders its own layout, and a remount on each navigation would flicker the banner and reset its acknowledged state. `useReleaseArrival` reads the profile only while `sdk.auth.session().isAuthenticated`.
  - **Precedence:** an available update wins over an arrival, since after the reload the arrival shows the newer version.
  - `dismiss` and `openNotes` on an arrival both acknowledge.
  - `SkipLinks` keeps reading `open`.
- **`UpdateBanner.component.tsx`.**

  ```ts
  export type UpdateBannerNotice =
    | { kind: "update-available"; release: string | null }
    | { kind: "release-arrival"; release: string; notesHref: string };
  export interface UpdateBannerUIProps {
    notice: UpdateBannerNotice | null;   // null = closed
    onReload: () => void;
    onDismiss: () => void;
    onOpenNotes?: () => void;
    linkComponent?: React.ElementType;   // RouterLink in the app; defaults to "a"
  }
  ```

  - **Copy, update available:** "Version 1.4.0 is available. Reload to see what's new." It falls back to today's "A new version is available." when there's no release. Actions: Dismiss and Reload.
  - **Copy, release arrival:** "Version 1.4.0 has new release notes." Actions: **See what's new** (a link to `notesHref`, calling `onOpenNotes` on click) and Dismiss.
  - Both states stay `role="status"`, bottom-centre, portalled into the Notifications region.
  - The in-file comment records the widened exception.
- **Mount.** `<UpdateBanner />` moves from `Application.tsx` into `routes/__root.tsx`'s `RootComponent`, next to `<Outlet />`. That puts it inside the router, so its link is a router `Link`. `UpdateNoticeProvider` stays in `Application.tsx`.
- **`notesHref`** is `/help?tab=version-history#version-history-entry-<slug>`.
- **Help (`utils/routes.util.ts`).**
  - `HelpTab.VersionHistory = "version-history"`, with `HELP_TAB_INDEX` 4.
  - `HelpAnchorSurface` adds it, with the prefix `version-history-entry-`.
  - `normalizeHelpSearch` accepts the tab and gives it no category.
- **`Help.view.tsx`.**
  - New `TAB_VERSION_HISTORY = 4`, a tab labelled **Version history**, and a `releaseNotes: readonly ReleaseNoteRecord[]` UI prop.
  - The search bar is hidden on this tab.
  - The container acknowledges the pending arrival when the resolved tab is Version history, through context `openNotes`, which uses `mutateAsync`.
- **`components/VersionHistory.component.tsx`** (new, pure UI) exports `VersionHistoryUI`. Its props are `{ records, expandedSlugs, onToggleEntry, registerEntryRef? }`: expansion is controlled by Help's shared `expandedSlugs`, the same pattern as the other Help lists.
  - One accordion per version, `id="version-history-entry-<slug>"`. Its summary (MUI's `h3`) reads "Version 1.4.0", the date in a `time` element, and a "Latest" chip on the newest.
  - **The newest version starts expanded.** `HelpViewUI` seeds `expandedSlugs` with it, plus any anchored version. The rest start collapsed.
  - Inside, groups render in the order New features, Updates, Bug fixes, each an `h4` with an icon over an unbulleted list (one row per note, divided). An empty group is omitted.
  - An anchored version scrolls into view through Help's existing anchor effect.
  - Empty state: "No release notes yet."
- **`SidebarNav.component.tsx`.** The App version modal gains a "Version history" router link to `/help?tab=version-history`.

## Migration

`npm run db:generate -- --name users-release-notes-seen-version` produces `0145_users-release-notes-seen-version.sql`, with `ALTER TABLE users ADD COLUMN release_notes_seen_version text;`. Commit the `.sql`, `meta/_journal.json` and the snapshot together.

The migration is additive and expand-only, so `lint:migrations` is clean. It needs no backfill: `NULL` means "use `created`", which gives existing users the first release that ships notes.

## Seed

None. Nothing is seeded per org, and `RELEASE_NOTES` is bundled data.

## TDD test plan

Run per package with `npm run test:unit` / `npm run test:integration`, and the scripts with `npm run lint:release-notes`. Never run raw jest.

### Scripts: `scripts/release-notes.mjs --self-test` (≈ 22 cases)

- **`parseEntry`:** valid frontmatter; missing frontmatter; an unknown kind; `none` with an empty body.
- **`validateEntry` copy rules (one case each):** `#123`, a backtick, `src/foo.ts`, `.sql`, "admins", a URL. Also length bounds and a clean pass.
- **`isShippedSource` and `requiresEntry`:**
  - web/api/core/spreadsheet-parsing src → required;
  - `__tests__`, `*.test.tsx` and stories → not required;
  - `docs/`, `.github/`, `scripts/` and `infra/` → not required;
  - a diff of only `DATA_FILE` plus deleted entries → not required (the release-prep PR);
  - an empty diff → not required.
- **`compile`:** groups by kind; drops `none`; returns `null` when everything is `none`; refuses a version that isn't greater than the newest; the rendered file round-trips (it imports and equals the records).
- **`preflight`:** fails with a leftover `fix` entry; passes with only `none` entries or an empty dir; fails on the bad tag `1.4`.

### Core: `packages/core/src/__tests__/content/release-notes.util.test.ts` (≈ 10)

- `parseReleaseVersion` and `compareReleaseVersions` (`1.10.0 > 1.9.0`, a `v` prefix, invalid input).
- `releaseVersionSlug`.
- The `RELEASE_NOTES` invariants:
  - sorted strictly descending;
  - versions unique and valid;
  - dates valid and non-increasing;
  - every record has a non-empty group;
  - every string is 1–300 characters.
- `latestReleaseNote` and `findReleaseNote`.

### API

- `apps/api/src/__tests__/__integration__/db/repositories/users.repository.integration.test.ts` (≈ 5):
  - `raiseReleaseNotesSeen` from `NULL` to a version;
  - raises when the version is greater;
  - doesn't lower when it's smaller;
  - an equal version is a no-op returning the mark;
  - `1.10.0` beats `1.9.0`, which proves the comparison isn't textual.
- `apps/api/src/__tests__/__integration__/routes/profile.router.integration.test.ts` (≈ 7):
  - GET returns `created` and `releaseNotesSeenVersion`;
  - PUT returns 200 and the mark;
  - PUT with an unknown version returns `400 PROFILE_RELEASE_UNKNOWN`;
  - PUT with an unknown key or a bad format returns `400 PROFILE_INVALID_PAYLOAD`;
  - PUT with a non-JSON body returns 415;
  - a PUT lower than the mark returns 200 with the mark unchanged;
  - one user's ack doesn't touch another user's mark.

  The test mocks core's `RELEASE_NOTES` with fixture versions.
- The existing route-authorization map guard covers the new route's classification.

### Web

- `__tests__/build-version.util.test.ts` (+3): `resolveBuildRelease` for a tag, a SHA and unset.
- `__tests__/app-version.util.test.tsx` (+1): `latestRelease` read from a polled `{version, release}`.
- `__tests__/release-arrival.util.test.ts` (new, ≈ 7), for `computeReleaseArrival`:
  - newest greater than the mark → returns the version;
  - equal to the mark → `null`;
  - mark newer than the bundle (a residency rollback) → `null`;
  - mark `null` and created before the release date → returns the version;
  - mark `null` and created after → `null`;
  - created on the release day → returns the version;
  - no records, or the profile not loaded → `null`.
- `__tests__/UpdateBanner.test.tsx` (+6):
  - update-available copy with and without a release;
  - arrival copy;
  - See what's new is a link to `notesHref` and calls `onOpenNotes`;
  - Dismiss calls `onDismiss`;
  - `notice: null` renders nothing;
  - `expectNoAxeViolations` in both states.
- `__tests__/update-notice.context.test.tsx` (new, ≈ 4):
  - update-available wins over an arrival;
  - dismissing an arrival acknowledges it;
  - `openNotes` acknowledges;
  - no registration means no arrival.
- `__tests__/VersionHistory.test.tsx` (new, ≈ 6):
  - versions render newest first;
  - groups appear in order and empty groups are omitted;
  - the heading levels;
  - the anchor id;
  - the empty state;
  - axe.
- `__tests__/routes.util.test.ts` (+3): the `version-history` tab normalizes; a category on it is dropped; its anchor parses.
- `__tests__/HelpView.test.tsx` (+3): the tab renders the records; the search bar is hidden on it; the anchor selects the tab.
- `__tests__/SidebarNav.test.tsx` (+1): the App version modal links to Version history.

**Totals ≈ 80 cases.**

## Acceptance criteria

- [ ] A branch that changes shipped source with no entry fails `Unit Tests`, and the message names the fix. A `kind: none` entry passes it.
- [ ] An entry that names an issue number, a path, a role or a URL fails the check.
- [ ] `npm run release-notes:compile -- --version vX.Y.Z` writes a grouped record and clears the entries. With only `none` entries, it writes no record.
- [ ] A prod release whose tag still holds user-visible unreleased entries fails before deploying anything.
- [ ] Help → Version history lists every version newest first, grouped into New features, Updates and Bug fixes, and each version is linkable.
- [ ] After a release with notes, a signed-in user sees "Version X has new release notes" once. Dismissing it or opening the notes stops it across reloads, tabs and devices.
- [ ] A release with no record raises no arrival banner.
- [ ] A user created after a release's date isn't shown that release.
- [ ] A user who missed several releases sees one banner naming the newest version. After they acknowledge it, no banner shows for the older ones.
- [ ] Before reloading, a connected user sees "Version X is available. Reload to see what's new."
- [ ] A residency build of version N lists notes up to N, and makes no call outside its own API.
- [ ] Help keeps exactly one `h1`, the banner sits in the Notifications region, and every new component test asserts axe.

## Risks & rollback

- **Noise from `none` entries.** The conservative path rule means internal PRs carry a one-line `none` file. That's accepted, because a missing note has to be a decision someone made. The rule lives in `isShippedSource`, so narrowing it is a one-line change.
- **Forgotten compile.** The preflight fails closed and stops the deploy before `deploy-infra`. The fix is to merge the prep PR, delete the release and re-publish it.
- **Ack failures fail quiet.** If the profile fetch or the PUT fails, the banner reappears on the next load, and the tab is unaffected. A broken ack therefore shows the banner again rather than losing it.
- **Moving the banner into the router.** If the root route errors, the banner isn't shown. That's acceptable, since the error view offers a reload.
- **Rollback.** Revert the PR. The column is nullable and unused once reverted, so no down-migration is needed.

## Files touched

- **New:**
  - `release-notes/unreleased/README.md`
  - `scripts/release-notes.mjs`, `scripts/release-notes.lib.mjs`
  - `packages/core/src/content/release-notes.util.ts`, `packages/core/src/content/release-notes.data.ts`
  - `apps/api/drizzle/0145_users-release-notes-seen-version.sql` and its journal and snapshot
  - `apps/web/src/utils/release-arrival.util.ts`
  - `apps/web/src/components/VersionHistory.component.tsx`
  - the new tests listed above
- **Edit:**
  - root `package.json`
  - `.github/workflows/unit-test.yml`, `.github/workflows/deploy-prod.yml`, `.github/pull_request_template.md`
  - `packages/core/src/content/index.ts`, `contracts/auth.contract.ts`, `models/user.model.ts`
  - `apps/api/src/db/schema/users.table.ts`, `zod.ts`, `type-checks.ts`
  - `apps/api/src/db/repositories/users.repository.ts`, `routes/profile.router.ts`, `constants/api-codes.constants.ts`, `config/swagger.config.ts`, `__tests__/config/route-authorization.map.ts`
  - `apps/web/vite.config.ts`, `utils/build-version.util.ts`, `utils/app-version.util.ts`, `utils/update-notice.context.tsx`, `utils/routes.util.ts`
  - `apps/web/src/components/UpdateBanner.component.tsx`, `components/SidebarNav.component.tsx`
  - `apps/web/src/Application.tsx`, `routes/__root.tsx`, `views/Help.view.tsx`
  - `apps/web/src/api/auth.api.ts`
  - `CLAUDE.md`, `docs/PROD_DEPLOY.runbook.md`
- **This PR's own entry:** `release-notes/unreleased/1128-version-history.md` (`kind: feature`).

## Next step

`docs/RELEASE_NOTES.plan.md` sequences about six TDD slices on this branch:

1. The scripts and the CI step.
2. Core types and the empty data file.
3. The column, the repository and the profile API.
4. Help → Version history.
5. `version.json`'s release field, the arrival state and the banner.
6. The deploy preflight and docs.

Slices 1–2 have no dependencies. Slice 5 depends on 2 and 3.
