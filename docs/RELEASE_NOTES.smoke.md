# release-notes — Smoke Suite

Manual smoke test for [#1128](https://github.com/EnterpriseBT/portal-ai/issues/1128): per-PR release-note entries and their CI check, compiling them at release, Help → Version history, the once-per-user "Version X has new release notes" notice, and the deploy preflight. **Branch under test:** `feat/1128-release-notes` (PR [#1157](https://github.com/EnterpriseBT/portal-ai/pull/1157)).

Run **§Preflight** once. After it, the sections are independent, except that §4–§9 need the fixture releases §2 compiles. Steps tagged `— backend` run in a terminal (CLI or `psql`); `— manual` needs a human. Everything else is agent-walkable with `/smoke-walk`.

`psql` below means `cd apps/api && set -a && . ./.env && set +a && psql "$DATABASE_URL"`. The signed-in walk user is the e2e owner, `qa@portalsai.io`.

---

## Preflight

### Environment

- [ ] `git checkout feat/1128-release-notes && git pull --ff-only`
- [ ] `npm install && npm run build --workspace @portalai/core` (core gained the release-note data, the profile contract fields and the model field).
- [ ] `cd apps/api && npm run db:migrate && cd ../..` — migration `0145_users-release-notes-seen-version.sql` adds `users.release_notes_seen_version` (nullable text). — backend
- [ ] `npm run dev` boots cleanly (API `:3001`, web `:3000`), and the Auth0 dev login lands on the dashboard.

### Fixture branch

The walk needs compiled releases, which this branch deliberately doesn't carry (its data file is `[]` until a real release). Build them on a **local scratch branch that is never pushed**; §2 does the compiling.

- [ ] `git checkout -b smoke/1128-scratch` — backend
- [ ] After §2: `npm run build --workspace @portalai/core && touch apps/api/src/routes/profile.router.ts`, so the API (nodemon) reloads core's new data. — backend

### Reset between runs

- [ ] Reset the walk user's mark: `psql -c "UPDATE users SET release_notes_seen_version = NULL WHERE email = 'qa@portalsai.io';"` — backend
- [ ] When done: `git checkout feat/1128-release-notes && git branch -D smoke/1128-scratch && npm run build --workspace @portalai/core && touch apps/api/src/routes/profile.router.ts`, then reset the mark again. — backend

---

## §1 — The per-PR entry check (`lint:release-notes`)

On `smoke/1128-scratch`. Each failing case is reverted (`git reset --hard HEAD~1`) before the next.

- [ ] Run `npm run lint:release-notes` → it prints `✓ release-notes self-test: 45 cases`, then `✓ release notes: … 3 unreleased entries valid`. — backend
- [ ] Append a comment line to `apps/web/src/utils/build-version.util.ts`, commit it, and temporarily move all three entries out of `release-notes/unreleased/` (commit). Run `npm run lint:release-notes` → **exit 1**, `✗ This branch changes shipped source … but adds no release note. Add release-notes/unreleased/<issue>-<slug>.md …` — backend
- [ ] Same commit, plus `release-notes/unreleased/9999-x.md` with `kind: none` and an empty body → passes. — backend
- [ ] Replace that body with `kind: fix` and `Fixed the crash from #12.` → fails: `names an issue or PR number`. Then `Admins can now rename stations.` → `names a role…`; `Fixed apps/web/src/a.tsx.` → `names a file path`; `See https://example.com.` → `contains a URL`. — backend
- [ ] A change only under `docs/`, `scripts/` or `apps/web/src/__tests__/` needs no entry (passes with none). — backend
- [ ] Restore the three real entries: `git checkout feat/1128-release-notes -- release-notes/unreleased/` and commit. — backend

## §2 — Compiling a release (builds the fixtures)

- [ ] `npm run release-notes:compile -- --version v1.4.0 --date 2026-11-20` → prints `✓ v1.4.0: 1 feature(s), 2 update(s), 0 fix(es)`, and `release-notes/unreleased/` now holds only `README.md`. — backend
- [ ] `packages/core/src/content/release-notes.data.ts` holds one record, `version: "1.4.0"`, `date: "2026-11-20"`, with the Version history note under `features` and both portal notes under `updates`. `npm run format:check` passes on it. — backend
- [ ] Add `release-notes/unreleased/9001-pin.md` (`kind: feature`, `You can now pin a chart to a station from its portal.`) and `9002-charts.md` (`kind: fix`, `Charts load again after a sync.`). Run compile with `--version v1.5.0 --date 2026-11-30` → the data file lists `1.5.0` first, then `1.4.0`. — backend
- [ ] Run compile with `--version v1.5.0` again with any entry present → refused, `v1.5.0 is not newer than the newest compiled release, 1.5.0`; entries untouched. Delete that entry. — backend
- [ ] Add one `kind: none` entry and compile `--version v1.5.1` → `✓ no user-visible changes in v1.5.1; no notes written`; the data file is unchanged and the entry is gone. — backend
- [ ] Commit the scratch data file, then run the Fixture branch's rebuild + API reload step. — backend

## §3 — The deploy preflight

- [ ] Add a `kind: fix` entry, then `node scripts/release-notes.mjs preflight --version v1.6.0` → **exit 1**, `✗ v1.6.0 still has 1 uncompiled release note(s): … Merge the release-prep PR … before tagging`. Delete the entry. — backend
- [ ] With only a `kind: none` entry, or none at all → `✓ v1.6.0: no uncompiled release notes`. — backend
- [ ] `preflight --version 1.6` → `✗ release tag "1.6" is not vMAJOR.MINOR.PATCH`. — backend
- [ ] `.github/workflows/deploy-prod.yml`: `release-notes-preflight` runs that command with the release's `tag_name`, and `deploy-infra` `needs` it. The live gate is only exercised by a real prod release. — manual

## §4 — Help → Version history

- [ ] Open `http://localhost:3000/help?tab=version-history` → the **Version history** tab is selected. The page has exactly one `h1` ("Help") and **no** "Search help" box.
- [ ] Two versions, newest first: "Version 1.5.0 · November 30, 2026 · **Latest**" **expanded**, and "Version 1.4.0 · November 20, 2026" **collapsed** (no Latest chip).
- [ ] Inside 1.5.0: a "New features" group (sparkle icon) with the pin note and a "Bug fixes" group (wrench icon) with the charts note. No "Updates" group, since it's empty.
- [ ] Click the 1.4.0 header → it expands to "New features" (the Version history note) and "Updates" (both portal notes). Click the 1.5.0 header → it collapses.
- [ ] Notes render as plain divided rows: no bullet markers, readable in light **and** dark theme (header theme toggle). — manual
- [ ] Open `http://localhost:3000/help?tab=version-history#version-history-entry-1-4-0` directly → 1.4.0 is expanded and scrolled into view (1.5.0 stays expanded too).
- [ ] Open `/help#version-history-entry-1-4-0` (no `?tab=`) → the anchor alone selects Version history.
- [ ] `/help?tab=version-history&category=data` → the tab opens normally (the category is dropped).
- [ ] Sidebar footer "© 2026 (app version)" → the **App version** dialog shows a **Version history** link. Clicking it closes the dialog and opens the tab.

## §5 — "Version X has new release notes" (the arrival notice)

Reset the mark first (Preflight → Reset).

- [ ] Open the dashboard → a banner at the bottom centre reads **"Version 1.5.0 has new release notes."** with **Dismiss** and **See what's new**. It names only the newest release, though the user hasn't seen 1.4.0 either.
- [ ] The banner is a `status` inside the "Notifications" region. **Skip to notifications** appears among the skip links while it's up.
- [ ] Navigate to Stations, then back → the banner stays up without flickering.
- [ ] Click **Dismiss** → the banner closes. Network shows `PUT /api/profile/release-notes-seen` with body `{"version":"1.5.0"}` → `200 {"success":true,"payload":{"releaseNotesSeenVersion":"1.5.0"}}`.
- [ ] `psql -c "SELECT release_notes_seen_version FROM users WHERE email = 'qa@portalsai.io';"` → `1.5.0`. — backend
- [ ] Reload → no banner, and no banner for 1.4.0 either. Open the dashboard in a new tab → no banner.
- [ ] Every request during this section goes to `localhost:3000`, `localhost:3001` or the Auth0 tenant (no other host).
- [ ] Reset the mark to `1.4.0` (`UPDATE … SET release_notes_seen_version = '1.4.0' …`) and reload → the banner names 1.5.0. Click **See what's new** → you land on `/help?tab=version-history#version-history-entry-1-5-0` with 1.5.0 expanded, the banner closes, and the mark is `1.5.0`.
- [ ] Reset the mark to NULL, then open `/help?tab=version-history` directly → the banner appears and closes on its own (opening the tab acknowledges it); the mark becomes `1.5.0`.
- [ ] Sign in on a second browser or device as the same user after acknowledging → no banner. — manual

## §6 — When no notice shows

- [ ] Mark at `1.5.0` (after §5) → no banner on any page.
- [ ] **New user:** note the user's `created` (`psql -c "SELECT created FROM users WHERE email = 'qa@portalsai.io';"`), then make them newer than both releases: `psql -c "UPDATE users SET release_notes_seen_version = NULL, created = 1796083200000 WHERE email = 'qa@portalsai.io';"` (2026-12-01). Reload → no banner, since both releases predate the user. Restore `created` to the noted value. — backend
- [ ] **No releases:** on `feat/1128-release-notes` itself (data file `[]`, after the Reset's rebuild) → no banner for any mark, and Version history reads "No release notes yet." — backend

## §7 — The polled "new version available" banner

The dev server always serves `version.json` as `{"version":"dev","release":null}`, so a newer build is simulated in the browser (`/smoke-walk`: route `/version.json` in the page).

- [ ] Load the dashboard, then route `/version.json` to `{"version":"new-sha","release":"1.6.0"}` and wait up to 60s → the banner reads **"Version 1.6.0 is available. Reload to see what's new."** with **Dismiss** and **Reload**.
- [ ] Repeat with `{"version":"new-sha","release":null}` → **"A new version is available."**
- [ ] With an arrival pending (mark NULL) and the routed update → the update banner shows, not the arrival. Dismiss it → the arrival ("Version 1.5.0 has new release notes.") shows.

## §8 — A read-only org can still acknowledge

- [ ] Set the walk org's entitlement in the past: `psql -c "UPDATE organizations SET entitlement_through = 1 WHERE id = '<org id>';"` (org id from Settings, or `SELECT organization_id FROM organization_users ou JOIN users u ON u.id = ou.user_id WHERE u.email = 'qa@portalsai.io';`). Reset the mark. — backend
- [ ] Dismiss the banner → the PUT answers 200 and the mark is `1.5.0`. (Other writes in this org are refused with `ORG_ENTITLEMENT_EXPIRED`.)
- [ ] Restore `entitlement_through` to its previous value (`NULL` for a SaaS org). — backend

## §9 — Storybook, docs and the release skill

- [ ] `npm run storybook` → web Storybook `:7007` → **Views/HelpView**: Default, GlossaryFilteredToAnalytics, Empty and VersionHistory each render without an error. VersionHistory shows two versions, the newest expanded. — manual
- [ ] `release-notes/unreleased/README.md` explains kinds, copy rules and the check, and `docs/PROD_DEPLOY.runbook.md` → "Cutting a release" step 2 is the release-prep PR, merged before the tag. — manual
- [ ] In a Claude Code session, "cut a release" loads the **release** skill (`.claude/skills/release/SKILL.md`), which compiles the notes in a prep PR and leaves merging, tagging and publishing to you. — manual
- [ ] Help → FAQ → "How do I find out what changed in a new version?" answers with Help → Version history; Help search for "changelog" finds it.

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (user email, org id, version, mark value):
