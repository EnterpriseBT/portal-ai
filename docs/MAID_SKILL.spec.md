# Maid skill and unused-code check — Spec

**Issue:** [EnterpriseBT/portal-ai#1451](https://github.com/EnterpriseBT/portal-ai/issues/1451) · **Discovery:** `docs/MAID_SKILL.discovery.md`

Pins the unused-code check (Knip config, wrapper, baseline, CI step), the comment-only check, the `/maid` skill's rules, and what "done" means for the one-time cleanup.

## Key decisions (flag for review)

1. **Knip finds; a wrapper enforces.** Knip reports unused files, dependencies, exports and types. The wrapper adds what Knip lacks: every exception has a reason, and the baseline can't grow.
2. **What internal packages expose is checked too.** Nothing publishes them, so an export no one in the repo uses is unused.
3. **Test-only exports never fail CI.** `npm run unused:test-only` lists them for the sweep.
4. **Deliberate keeps sit beside the code.** `@keep <reason>` on an export; a commented entry in `knip.jsonc` for a file or dependency. The baseline holds only backlog.
5. **Comment removals are proven.** `npm run check:comments-only` shows that only comments changed and that no comment that does something was lost. New since discovery, which described the idea but not a script.
6. **The one-time cleanup merges at most ten duplicate groups,** only where the copies behave identically. The rest are listed in the PR. Google Sheets and Excel stay separate.
7. **Everything fails closed.** A Knip crash, a bad config, a missing merge base or an unreadable baseline fails the step.
8. **`/maid` is not a merge-gate row** and has no phase number.

## Scope

### In scope

The check, the comment-only check, the skill's two modes, the one-time cleanup, the `/release` reminder, and the docs.

### Out of scope

- Schedules, database cleanup, dependency upgrades, behaviour changes.
- Undeclared dependencies (`@jest/globals` and others), and removing `export` from code used only in its own file.
- Knip's `--fix`. Removals are made with evidence, not in bulk.

## Surface

### `knip.jsonc` (new, repo root)

```jsonc
{
  "ignoreExportsUsedInFile": true,
  "include": ["files", "dependencies", "exports", "types"],
  "tags": ["-keep"],
  "workspaces": { /* one block per workspace: entry, includeEntryExports, ignoreDependencies */ }
}
```

- Every `packages/*` workspace sets `includeEntryExports: true`, except `admin-cli` and `devops-cli`: their indexes are a library for a planned customer CLI, so they aren't checked.
- `packages/core` ignores exports in `src/__tests__/environments/*.cjs`. Jest loads the default export itself, and Knip doesn't honour `@keep` on `module.exports`.
- These are entries, so they are never reported:

| Workspace | Entries |
|---|---|
| root | `scripts/*.mjs`, `.claude/hooks/*.mjs` |
| `apps/api` | `src/scripts/*.ts`, `src/db/schema/*.table.ts` |
| `apps/site` | `scripts/*.mjs` |
| `packages/core` | `src/__tests__/environments/*.cjs` |
| `packages/e2e` | `src/setup/*.ts` |

- `packages/demo-toolpack` needs no entry: its Lambda handler is exported from `src/index.ts` and carries a `@keep`.
- Each value under an `ignore…` key has a `//` comment on its line saying why. `big.js` in `apps/api` is the first: the API image has no copy of core's nested `node_modules`.

A prototype of this config cut reported unused files from 13 to 5, with no known false alarm among the 5. It reports 15 dependencies and 295 exports and types.

### `.knip-suppressions.json` (new, repo root)

Knip's own format, version 1. Every entry carries a non-empty `reason`:

```json
{ "version": 1, "suppressions": { "<file>": { "exports": { "<symbol>": { "reason": "…" } } } } }
```

### `scripts/check-unused.mjs` (new)

Follows the shape of `scripts/check-review-chain.mjs`: pure functions, embedded fixtures, `--self-test`, exit `0` or `1`.

```js
/** @returns {{rule: number, file: string, message: string}[]} */
export function findViolations({
  config, baseline, baseBaseline, sources, rootFiles, manifest,
}) {}
```

`config` is the text of `knip.jsonc`; `baseline` and `baseBaseline` are parsed suppressions files (`baseBaseline` is `null` when the merge base has none); `sources` maps each tracked source path to its text; `rootFiles` and `manifest` are the repo root's file names and parsed `package.json`.

| Rule | Fails when |
|---|---|
| 1 | A baseline entry has no `reason` |
| 2 | The baseline holds a finding the merge base's doesn't. Matched on finding type and symbol (a file by its basename), counting repeats, so a rename only needs its entry moved. Skipped when the merge base has no baseline |
| 3 | A `@keep` tag has no reason, or its export is mentioned elsewhere, so it isn't needed |
| 4 | `@public`, `@beta`, `@internal` or `@alias` appears anywhere in a comment, as Knip reads them. Knip treats these as exemptions, and they carry no reason |
| 5 | A value under any `ignore…` key has no comment on its line |
| 6 | An exported name appears nowhere else in the code, `@keep` aside. Knip counts every export of a module as used once a test imports it whole (`import * as contracts`), which hid most of core. A name in `export { … }` counts too, unless it is a re-export. Stories are exempt, and Astro pages count as users |
| 7 | Knip's settings are loosened: a config outside `knip.jsonc`, a changed `include` or `tags`, a package without `includeEntryExports` (the two CLIs aside), a setting this check doesn't know, or an `entry` with a wildcard folder or a whole source root |

It then runs Knip once and passes its output through, less the tag hints rule 3 decides from:

```
knip --no-progress --check-suppressions --treat-config-hints-as-errors
```

Any non-zero exit fails. Knip names each new finding with its file and line, and also fails on a stale suppression and a config entry no longer needed. On failure the wrapper prints:

```
✗ unused code: remove it, or keep it on purpose with `/** @keep <reason> */` on the export
  or a commented entry in knip.jsonc. Don't add to .knip-suppressions.json; it only shrinks.
  Details: docs/CI.md → "Unused code".
```

The merge base is `git merge-base HEAD origin/main`, as in `scripts/release-notes.mjs`. If it can't be found, the check fails with that script's advice about `fetch-depth: 0`.

### `scripts/check-comments-only.mjs` (new)

`node scripts/check-comments-only.mjs [<base-ref>]`, default `HEAD~1`. For every `.ts`, `.tsx`, `.mjs`, `.cjs` and `.js` file changed since the base:

1. **Same code.** The TypeScript syntax tokens are identical once comments are ignored, along with what Prettier changes when one goes: empty JSX braces, whitespace between JSX elements and trailing commas. Types are compared too, which comparing compiled output would miss.
2. **No working comment lost.** Every comment holding one of these has the same text, whitespace aside, and sits at the same code: `eslint-disable*`, `@ts-*`, `@openapi`, `@jest-environment`, `istanbul ignore`, `/// <reference`, `@keep`, `prettier-ignore`, `@vite-ignore`, `#__PURE__`, `@__PURE__`, `@type {`, `@typedef {`, `@satisfies {`. The text of each `@openapi` block is unchanged.

An added or deleted file, a changed file mode, or any other file type fails with "review by hand". It is run on comment commits, not in CI. A prototype of rule 1 parsed all 3,358 source files in 5 seconds.

### Root `package.json`

| Script | Runs |
|---|---|
| `lint:unused` | `node scripts/check-unused.mjs` |
| `unused:test-only` | `knip --production --exclude files,dependencies --no-exit-code`. Advisory: it over-reports |
| `check:comments-only` | `node scripts/check-comments-only.mjs` |

`knip` joins the root `devDependencies`.

### `.github/workflows/static-checks.yml`

- Checkout gains `fetch-depth: 0`.
- A step named `Unused code` runs `npm run lint:unused` after `Build`, since packages' `exports` point at `dist`. It is a step, not a job: CI is at its limit of 20 concurrent jobs.

### `.claude/skills/maid/SKILL.md` (new)

**Shared rules**

1. Each removal has evidence: the Knip finding plus a repo-wide search for the name as a string, covering workflows, Helm templates, Dockerfiles, CLIs and docs.
2. When unsure, leave it and list it. Always unsure: code that touches auth, org scoping, billing or job locks, and anything the HTTP API, custom-toolpack contract or Helm values expose.
3. A comment is removed only if it restates the code, describes code that is gone, or is commented-out code. Reasons, constraints, workarounds and issue references stay.
4. Behaviour doesn't change. Duplicates merge only when the copies behave identically, in their own commit.
5. Comment removals get their own commit, which passes `check:comments-only`.
6. A dependency is removed only after the app that declares it builds and starts, in its Docker image where it has one.
7. Never merge a PR, check a gate box, add to the baseline, touch migrations or phase docs, or delete anything untracked.

**Modes**

| | `/maid` | `/maid sweep` |
|---|---|---|
| When | After implementation, before `/code-review` | By hand; `/release` reminds |
| Where | The current branch. Refuses on `main` | A new `chore/maid-sweep-<date>` branch off `main` |
| Looks at | Files the branch changed, plus docs its change made stale | The baseline, `unused:test-only`, then a part of the repo it names |
| Stops if | Nothing to do: says so | Nothing to do, or a `chore/maid-sweep-*` PR is open: says so, opens nothing |
| Skips | Everything else | Files changed by any open PR, listed through the paginated API: `gh pr view --json files` stops at 100 |
| Size | No cap | 400 changed lines and 25 files, not counting `package-lock.json` |
| Ends with | Edits left uncommitted, plus a report | One draft PR, marked ready only when CI is green |

Both reports have two parts: **Removed** (item and evidence) and **Left alone** (item and why). In a sweep they go in the PR body, whose title is `chore: maid sweep <date>`. A sweep PR carries a `kind: none` release note when it changes shipped source, and the merge-gate checklist for a chore.

`/simplify` is separate: it improves how changed code is written, while `/maid` only makes the diff smaller.

### Docs and skills

| File | Change |
|---|---|
| `CLAUDE.md` | `/maid` in the skill chain and one line under the phase table; `lint:unused` in Key Scripts and CI gating; `@keep` in conventions |
| `docs/ISSUE_PR_WORKFLOW.md` | New "Cleaning up with `/maid`" section |
| `docs/CI.md` | New "Unused code" section: rules, how to keep something, how to shrink the baseline |
| `.claude/skills/plan/SKILL.md` | The hand-off names `/maid` before `/code-review` |
| `.claude/skills/release/SKILL.md` | A step 2 bullet: offer a sweep if none has merged since the last release. It never blocks a release |

### One-time cleanup

Lands in two PRs (see the plan): exports, files, dependencies and assets with the check and skill; comments, guidance and duplicates after it merges.

- Covers every category in the issue, across all workspaces, under the skill's shared rules but not its size cap.
- Commits, in order: exports and files by package; dependencies; assets and strays; comments by package; guidance; duplicates. A temporary baseline of every current finding lands with the check and shrinks with each commit; the last step leaves only entries with a real reason.
- Code used only by tests is removed with its tests when nothing plans to use it. Each one is listed in the PR for confirmation.
- `.claude/scheduled_tasks.lock` is deleted and gitignored. `AUTH0_CLI_OPS.md` and `AWS_MARKETPLACE.runbook.md` stay and gain links.
- The PR states files, lines and dependencies removed, and lists every duplicate group it left.

## Migration and seed

None. No schema change.

## TDD test plan

The two scripts test themselves with embedded fixtures, as the other check scripts do. `npm run lint:unused` always runs its fixtures first; `check:comments-only -- --self-test` runs only its own.

### `scripts/check-unused.mjs` — 34 cases

- Clean tree passes; missing merge-base baseline skips rule 2.
- Rule 1: missing reason; blank reason.
- Rule 2: new symbol fails; removed symbol passes; renamed file passes; same symbol added in a second file fails; same symbol under another finding type fails.
- Rule 3: bare `@keep` fails; with a reason passes; of two tags Knip calls unused, only the one mentioned elsewhere fails; one on an export list that rule 6 needs passes.
- Rule 4: `@public` fails; the word in a string passes.
- Rules 3 and 4 also fire on a tag after other text or in a line comment.
- Rule 5: uncommented ignore fails.
- Rule 6: an unmentioned export fails, behind a whole-module import too; a story, and an export only an Astro page uses, pass; one with a `@keep` passes. A name only declared and listed in `export { … }` fails, renamed too; one used elsewhere, a re-export and a default pass.
- Rule 7: a second config file, settings in `package.json`, a finding type left out, a changed tag, an unknown setting, a package whose index isn't checked and a broad entry each fail; an entry naming a folder passes.

### `scripts/check-comments-only.mjs` — 22 cases

- Pass: line comment, JSDoc and JSX comment removed; a call Prettier then joins onto one line; a directive Prettier re-indents.
- Fail: value changed; type changed; string containing `//` changed; `eslint-disable` removed, moved, or missing a rule; `@jest-environment` changed; `@__PURE__` removed; `@openapi` text edited; `@keep` removed; JSDoc `@type` removed; file mode changed; code removed at the end of a file; array hole removed; JSX text joined; file added; another file type.

### Existing checks

`lint:review-chain`, `lint:ci-cache` and `lint:doc-pointers` pass unchanged. After each cleanup commit: type-check, lint and the affected package's unit tests, through the npm scripts. The full suites run in CI.

**Totals: 56 cases.** No migration test is needed.

## Acceptance criteria

- [ ] A branch that adds an unused export, file or dependency fails Static Checks, and the output names it.
- [ ] Removing that addition, or marking it with a reason, makes the check pass.
- [ ] Adding an entry to the baseline fails. Removing the code behind an entry fails until the entry is removed too.
- [ ] None of the known indirect uses is reported: ECS scripts, migrations, stories, routes, hooks, test-spawned scripts.
- [ ] A broken `knip.jsonc` fails the check.
- [ ] `/maid` on a branch edits only files the branch changed and docs its change made stale, and reports evidence.
- [ ] `/maid sweep` opens one PR within the cap, and none when a sweep PR is open or there is nothing to do.
- [ ] Every finding reported on the starting commit is removed, kept with a reason, or in the baseline with a reason.
- [ ] Every comment commit passes `check:comments-only`.
- [ ] Static Checks, Unit Tests and Integration Tests pass. The web, API and marketing site apps build and start, and the API and web images build.
- [ ] The PR states what was removed and which duplicates were left.
- [ ] The merge gate still has five rows.

## Risks & rollback

- **Something in use is removed.** Type-check catches static uses. The string search and image builds cover the rest. Each commit covers one category and package, so it can be reverted alone; after a squash merge, revert the file from the branch.
- **False alarms annoy people into ignoring the check.** `@keep` is a one-line way out. If a whole kind of finding proves noisy, drop it from `include`.
- **A Knip upgrade changes what is reported.** The version is locked, so this shows up in the upgrade's own PR.
- **The check itself breaks.** It fails closed and would block PRs. Removing the `Unused code` step is a complete rollback.
- **Conflicts.** The cleanup touches many files. Land it while few PRs are open, and merge `main` in often.

## Files touched

**New:** `knip.jsonc`, `.knip-suppressions.json`, `scripts/check-unused.mjs`, `scripts/check-comments-only.mjs`, `scripts/source-comments.lib.mjs` (comment parsing both scripts share), `.claude/skills/maid/SKILL.md`, `release-notes/unreleased/1451-maid-skill.md` (`kind: none`).

**Edited:** root `package.json` and `package-lock.json`, `.gitignore`, `.github/workflows/static-checks.yml`, `CLAUDE.md`, `docs/CI.md`, `docs/ISSUE_PR_WORKFLOW.md`, the `plan` and `release` skills, and the source, `package.json` and doc files the cleanup touches.

**Deleted:** `.claude/scheduled_tasks.lock`, plus what the cleanup finds.

## Next step

`docs/MAID_SKILL.plan.md` sequences this in nine slices on this branch: the check with its CI step and a temporary baseline; the comment-only check; exports and files; dependencies, assets and strays; comments; guidance; duplicates; settling the baseline; then the skill and docs. The check runs from the first slice, so it guards every commit of the cleanup.
