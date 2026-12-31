---
name: release
description: Cut a production release (vX.Y.Z) — pre-release checks (migration order, vendor steps owed), compile the users' release notes into the app through a release-prep PR (npm run release-notes:compile), then draft the GitHub release (the deployment journal) and watch Deploy Prod. Use whenever the user asks to cut, prepare, tag, publish or ship a prod release or a new version. Invoke as /release [vX.Y.Z].
---

# /release — cut a production release

A prod release is a **published GitHub release** whose tag is `vMAJOR.MINOR.PATCH` on `main` (`docs/PROD_DEPLOY.runbook.md` → "Cutting a release"). Since #1128 every release also ships **user-facing release notes**: users read them under Help → Version history, and each signed-in user sees "Version X has new release notes" once. The notes are compiled from `release-notes/unreleased/` by a **release-prep PR that must merge before the tag**; `deploy-prod`'s `release-notes-preflight` job refuses a tag whose tree still holds user-visible entries.

**The user publishes; you prepare.** Publishing a release deploys to prod. Draft, check and propose; never publish, tag, merge or approve a deploy on the user's behalf. Confirm every prod or AWS mutation first.

## Arguments

`/release [vX.Y.Z]`. The version is optional: if it's missing, propose one in step 2 and wait for the user to confirm it.

## Steps

### 1. Start from a green `main`

```bash
git checkout main && git pull --ff-only origin main
git status --short                       # must be clean
LAST=$(git describe --tags --abbrev=0 --match 'v*')   # the live release's tag
gh run list --repo EnterpriseBT/portal-ai --branch main --limit 5   # latest Deploy Dev green?
```

Stop if `main` isn't green or the tree isn't clean.

### 2. Survey what ships since `$LAST`

```bash
git log --oneline "$LAST"..origin/main
gh pr list --repo EnterpriseBT/portal-ai --state merged --search "merged:>=$(git log -1 --format=%cs "$LAST")" --json number,title,body --limit 100
ls release-notes/unreleased/
```

- **Release-order and vendor notes.** Read each merged PR's body for "prod", "release order", "vendor" or "before the next release" notes, and the release-checklist memory. Any vendor-side step happens **before** publishing.
- **Migrations.** For each new `apps/api/drizzle/*.sql` since `$LAST`: a migration that drops something the live release still reads must not ship with the change that stopped reading it (runbook step 1).
- **Version.** If none was given, propose the bump: any `kind: feature` entry → minor; otherwise patch; a breaking change for residency installs → say so and let the user decide. Confirm before going on.
- **Cleanup sweep.** If no sweep has merged since `$LAST` (`gh pr list --repo EnterpriseBT/portal-ai --state merged --search "head:chore/maid-sweep merged:>=<date of $LAST>"`), offer to run `/maid sweep`. It never blocks the release.

### 3. Check the release notes are complete

Every PR that changed shipped source should have added an entry (`lint:release-notes` enforces it from #1128 on).

- **List the entries** and their kinds. Read each body as a user would.
- **Find gaps.** A PR merged since `$LAST` that changed shipped source but has no entry predates the check, or its note lives in its PR body ("Release note" section). Draft an entry for each from the PR, in the user's terms, and show the user the drafts.
- **Copy rules** (`release-notes/unreleased/README.md`): one plain paragraph, at most 300 characters; no issue numbers, paths, backticks, URLs or role names; no customer or org names. `npm run lint:release-notes` checks all but the last.

### 4. The release-prep PR

```bash
git checkout -b chore/release-vX.Y.Z
# add any gap entries from step 3 first, then:
npm run release-notes:compile -- --version vX.Y.Z
git diff --stat                          # the data file, and the deleted entries
```

- The compile writes the version's record into `packages/core/src/content/release-notes.data.ts` (generated — fix copy there in this PR, never in a later one), and its version and date alone into `release-notes-latest.data.ts`, which the release notice reads so the notes' text stays out of the web entry chunk (#1502). It deletes the entries. When every entry was `kind: none` it writes no record: users see no notice for this release, and the PR still clears the entries.
- Show the user the compiled record (features / updates / bug fixes) and edit it with them until they're happy.
- Run `npm run lint:release-notes` and the core content tests (`cd packages/core && npm run test:unit -- --testPathPattern='content/'`).
- Commit `chore(release): compile release notes for vX.Y.Z`, push, and open the PR (no `Closes`). Its body lists the version's notes and the merge-gate checklist; code-review may be waived as "generated release notes; copy reviewed by <user>".
- **The user merges it.** The tag must point at a `main` commit that carries the notes.
- **A note merged after the prep PR, before the tag?** Open a second prep PR with `npm run release-notes:compile -- --version vX.Y.Z --amend`. It folds the late notes into the same untagged version. Never amend a version that's already tagged.

### 5. Draft the GitHub release

After the prep PR merges:

```bash
git checkout main && git pull --ff-only origin main
ls release-notes/unreleased/             # only README.md may remain
```

Draft (don't publish) the release body for the user: the **deployment journal** for contributors and operators, which is separate from the users' notes. Cover what changed, not just which PRs merged; any migrations; residency upgrade notes; and any vendor step done or owed. Hand the user the tag (`vX.Y.Z` against `main`) and the body. The user creates and publishes the release in GitHub.

### 6. Watch the deploy

When the user has published it, watch `Deploy Prod`:

- `release-notes-preflight` passes.
- The suites pass.
- `deploy-infra` → `deploy-frontend` + `deploy-backend` → `verify-login` all pass.

A red `release-notes-preflight` means the tag was cut before the prep PR merged (or a note merged after it: amend, step 4), or the compiled version doesn't match the tag. Nothing deployed: the user deletes the release and its tag, then re-tags after the merge (runbook troubleshooting table). Report the outcome plainly, including any red job.

### 7. Record it

Update the release-checklist memory: the version that is live, what it carried, and anything now owed to the next release.

## What this skill is not

- It isn't the per-PR entry. Every PR adds its own `release-notes/unreleased/` entry while it's built; this skill only checks for gaps and compiles.
- It doesn't deploy app-dev. `main` deploys there on every push, with no notes.
- It never publishes a release, merges a PR, or approves the `prod` environment. Those are the user's.
