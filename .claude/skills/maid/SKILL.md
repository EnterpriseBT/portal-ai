---
name: maid
description: Remove unused code, needless comments, unused dependencies and files, stale guidance and duplicate helpers. `/maid` cleans up the current branch after implementation and before /code-review; `/maid sweep [area]` works through the whole repo and opens one small draft PR. Every removal states its evidence, and anything uncertain is listed and left alone. Invoke as /maid or /maid sweep [area].
---

# /maid — remove what nothing uses

`npm run lint:unused` proves some code is unused; this skill also covers what takes judgment. It never changes behaviour. It is a standard step before `/code-review`, not a merge-gate row.

`/simplify` is separate: it improves how changed code is written. `/maid` only makes it smaller.

## Shared rules

1. **Every removal has evidence:** the check's finding, plus a repo-wide `git grep` for the name as a string (workflows, Helm templates, Dockerfiles, CLIs, configs, docs). For something only tests use, also search the open issues for planned use, then remove its tests with it.
2. **When unsure, leave it and list it.** Always unsure: code that touches auth, org scoping, billing or job locks, and anything the HTTP API, the custom-toolpack contract or the Helm values expose.
3. **A comment goes only if** it restates the code, describes code that is gone, or is commented-out code. Reasons, constraints, workarounds and issue references stay.
4. **Duplicates merge only when the copies behave identically,** with tests covering both first. If a merge needs a flag to keep two behaviours apart, drop it.
5. **Comment removals are their own commit,** and it passes `npm run check:comments-only`.
6. **A dependency goes only after** the app that declares it builds and starts, in its Docker image where it has one.
7. **Never** merge a PR, check a gate box, add to `.knip-suppressions.json`, touch migrations or phase docs, or delete anything untracked.

## Looks unused, but isn't

Check these before calling something unused:

- **Run by name:** `apps/api/src/db/*` and `src/scripts/*` (npm scripts, ECS one-offs, the CLIs), Lambda handlers, Jest environments and mocks named in a config or docblock.
- **Loaded by a built string or a glob:** the site's MUI icons, Drizzle tables, stories.
- **Dependencies that pin a version for others.** `git log -S'"<name>"' -- '*package.json'` says why it was added.
- **Behind a barrel or `import * as`:** Knip counts these as used, so its silence proves nothing. Search for the name.

An unused limit, validator or permission check may be a **missing call**, not dead code. List it as a possible bug.

## `/maid` — this branch

1. **Check where you are.** Stop on `main`. List the files in scope with `git diff --name-only $(git merge-base HEAD origin/main)`, plus untracked ones from `git status --short`. Edit only these, and docs this branch's change made stale (`CLAUDE.md` → "What changed → what to check").
2. **Find.** Rebuild any package the branch edited (`exports` point at `dist`), then run `npm run lint:unused` and `npm run unused:test-only`; the second over-reports. Read the changed files for needless comments, helpers that already exist elsewhere, and leftovers of an abandoned approach.
3. **Remove** under the shared rules, then search comments and docs for every name and file the branch removed, and fix what still mentions them. If there is nothing to do, say so and stop.
4. **Verify:** `lint:unused`, then lint, type-check and the affected tests in each package touched.
5. **Report, and leave the edits uncommitted** for the user to review. Say which edits belong in a comment-only commit; `check:comments-only` compares commits, so it runs once that one is made.

## `/maid sweep [area]` — the whole repo

1. **Stop if a sweep is already open:**

   ```bash
   gh pr list --repo EnterpriseBT/portal-ai --state open --limit 200 --json number,headRefName \
     -q '.[] | select(.headRefName | startswith("chore/maid-sweep-"))'
   ```

   Any output: say so and open nothing. Stop too if the working tree isn't clean.
2. **Branch** `chore/maid-sweep-<YYYY-MM-DD>` off an up-to-date `main`.
3. **List the files to skip:** everything an open PR changes. Use the paginated API, since `gh pr view --json files` stops at 100:

   ```bash
   for n in $(gh pr list --repo EnterpriseBT/portal-ai --state open --limit 200 --json number -q '.[].number'); do
     gh api "repos/EnterpriseBT/portal-ai/pulls/$n/files?per_page=100" --paginate -q '.[].filename'
   done | sort -u
   ```

4. **Find,** in this order until the cap is reached: entries in `.knip-suppressions.json`, `unused:test-only`, then one area read in full. Use the area given, or pick one and name it: comments in a directory, a package's assets, stories, fixtures and scripts, stale or repeated guidance, or duplicates.
5. **Remove** under the shared rules, one commit per category and package. **The cap is 400 changed lines and 25 files**, not counting `package-lock.json`:

   ```bash
   git diff --shortstat origin/main -- . ':!package-lock.json'
   ```

   Leave the rest for the next sweep. If there is nothing to remove, delete the branch, say so, and open nothing.
6. **Verify** as in branch mode. If shipped source changed, add a `kind: none` release note.
7. **Open one draft PR** titled `chore: maid sweep <date>`, with the report in its body and the merge-gate checklist for a chore. Mark it ready only when CI is green.

## The report

- **Removed:** each item and its evidence.
- **Left alone:** each item and why, with possible bugs first.
- **Totals:** files, lines and dependencies removed.
