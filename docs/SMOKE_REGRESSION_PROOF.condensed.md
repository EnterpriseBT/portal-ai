# Regression proof in /smoke — Condensed design (#1478)

**Issue:** [EnterpriseBT/portal-ai#1478](https://github.com/EnterpriseBT/portal-ai/issues/1478) · Feature · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** `/plan` says "Run; fail." but nothing keeps the failing run, so a bug fix's test that passes with or without the fix looks like a real regression test. On a bug-fix branch, `/smoke` will run the branch's new and changed tests against the merge-base source and paste the real failure into the smoke doc, for the human confirming smoke. Touches `.claude/skills/{smoke,plan,discovery}`, `scripts/`, the root `CLAUDE.md`, `docs/ISSUE_PR_WORKFLOW.md`, and one step in the Unit Tests `checks` job. No shipped source, so no release note (`release-notes.lib.mjs:33` `SHIPPED_ROOTS`).

## Current shape

| Piece | Location | Note |
|---|---|---|
| "Never a jest suite" rules | `.claude/skills/smoke/SKILL.md:8,85,97` | the rules this ticket carves one exception into |
| Prerequisite log | `.claude/skills/smoke/SKILL.md:21` | `git log main..HEAD`: wrong for an epic child |
| Test-first step | `.claude/skills/plan/SKILL.md:78` | "Run; fail." — no evidence kept |
| Condensed rules | `.claude/skills/discovery/SKILL.md:225` | where the one-line test guidance goes |
| Scoped-tests hook | `.claude/hooks/scoped-tests-only.mjs:14,53` | denies a Bash `npm … test:unit/test:integration` segment with no `--testPathPattern` |
| Gate drift guard | `scripts/check-review-chain.mjs:48,135,206` | rule 1 (four phases in "The merge gate"), 2 (five-row checklist), 4 (matrix rows) |
| Merge-base precedent | `scripts/release-notes.mjs:67` | `git merge-base HEAD origin/main`, fails closed |
| Test-path precedent | `scripts/release-notes.lib.mjs:41` | `NOT_SHIPPED`: `/__tests__/`, `.test.tsx?` |
| Script + self-test precedent | `scripts/worktree-stack.{mjs,lib.mjs,self-test.mjs}`, `.github/workflows/unit-test.yml:104` | `lint:worktree-stack` in the Unit Tests `checks` job; turbo build at `worktree-stack.mjs:354` |
| Test globs | `apps/api/jest.config.js:35`, `jest.integration.config.js:31`, `apps/web/jest.config.js:68`, `packages/*/jest.config.js` | api unit `__tests__/**/*.test.ts` minus `__integration__`; api integration `*.integration.test.ts`; web also `*.spec|test.ts(x)` anywhere. Jest 29.7, so `--testPathPattern` |
| Dist vs src resolution | `apps/api/jest.config.js:30`, `apps/web/jest.config.js:56`, `packages/core/jest.config.js:33` | api/web map `@portalai/core` to src; api reads `@portalai/spreadsheet-parsing` from dist; the CLIs read `cli-env`/`core` from dist |
| Integration DB | `apps/api/src/__tests__/__integration__/setup.ts` | migrates `INTEGRATION_TEST_DATABASE_URL`; `.env.test` in a worktree |

## Decisions

**1. A script, not skill prose.** Prose would have the agent hand-run revert, build, two jest runs and restore across separate Bash calls, where a timeout or a failed call leaves the tree half-reverted and nothing parses jest output consistently. Chosen: `scripts/regression-proof.mjs` (CLI), `regression-proof.lib.mjs` (pure logic), `regression-proof.self-test.mjs`, run as `npm run regression-proof [-- --base <ref>]`, self-tested by `npm run lint:regression-proof` in the Unit Tests `checks` job, where every root self-test runs (the `worktree-stack` pattern; `docs/CI.md` says `checks` holds every lint step). The self-test checks the script itself; nothing in CI checks a branch's proof, as the issue requires. `scripts/*.mjs` is already a Knip entry (`knip.jsonc`), so `lint:unused` covers the new files and their exports.

**2. Base branch and merge base, before any PR exists.** `--base <ref>` wins: the skill passes `origin/<baseRefName>` from `gh pr view --json baseRefName` when a PR exists. Otherwise the script fetches `origin main` and `origin 'epic/*'`. For each candidate it takes `git merge-base HEAD <ref>` and picks the one with the fewest commits from merge base to HEAD, preferring `main` on a tie. An epic child's merge base with its epic sits past main's, and a main branch never comes out closer to an epic than to main. It prints the ref, the merge-base sha and the reason. No merge base: fail closed (exit 3).

**3. Which files count as tests, and how the source is reverted.** `git diff --name-status --no-renames <mb> HEAD`, sorted into four groups:
- **Run:** test files the branch added or changed, by each package's jest globs. Files under `__tests__/__integration__/` ending `.integration.test.ts` go to `test:integration`; the rest go to `test:unit`.
- **Keep (branch version):** test support (anything under `__tests__/` or `__mocks__/`, i.e. setup, fixtures, `test-utils`), `jest*.config.js`, sequencers, stories, and everything outside `apps/*` and `packages/*`.
- **Keep, with a caveat:** `package.json` and `package-lock.json`. The old source runs on the branch's installed dependencies.
- **Revert:** all other changed paths under `apps/*` and `packages/*` (shipped source, `apps/api/drizzle/`, `apps/api/fixtures/`).

Revert works on the working tree only and never touches the index:
- files the branch added: `rm` first (and any folder that leaves empty), so a file ↔ folder swap works;
- then modified or deleted files: `git restore --source=<mb> --worktree -- <paths>`.

Restore reverses it in the same order: `rm` the files the branch deleted, then `git restore --source=HEAD --worktree -- <modified+added>`.

Guards (from the PR #1483 review):
- **Before reverting**, the script refuses when any path the swap touches is on disk as an untracked or ignored file, or sits under one (`git status --untracked-files=all --ignored=matching -- <paths>`), naming it. It also refuses while this checkout's API port answers (`PORT` in `apps/api/.env` read as dotenv reads it, with `node:util` `parseEnv`, else 3001: turbo's strict env mode keeps an exported `PORT` from `npm run dev`, so an exported `PORT` that differs is probed as well, for a workspace started on its own), since a running dev stack would reload onto the reverted source, unless `--allow-running-stack`.
- **The state file**, `.git/regression-proof.json`, records the base, head, the three path lists, each path's merge-base and branch `<mode> <blob>` (from `git ls-tree`, so a mode-only change and a symlink, dangling or not, compare and restore exactly; the file on disk is compared the way git sees it, content only under `core.fileMode=false` and a link entry as the plain file git writes under `core.symlinks=false`, except that a mode-only change is always restored, mode included), and a rebuild-pending marker that only a successful rebuild with every path back clears (`--restore` rebuilds whenever it's set, and with only the marker left it goes straight to the rebuild; a pending package that isn't a library in the checkout is dropped, or refused with "check out <head>" when HEAD has moved). A state with nothing left is removed, and a state file that can't be read is named as corrupt, with what to check before deleting it. Anything the restore throws exits 4, and no rebuild runs while a reverted path is still waiting. Git never shows that file. The revert runs inside the guarded block: a revert that fails partway is put back before the error is raised. A later run refuses while the file exists.
- **Restore touches only the reverted paths.** For each one it compares what's on disk with the blob it reverted to: a match is restored, the branch's blob is already back, anything else was edited during the run. An edited path is kept, named, and left in the state file, with the command to take the branch's version; nothing is overwritten. Unrelated files created during the run don't block it. It then checks `git status --porcelain -- <reverted paths>` and that HEAD hasn't moved, and removes the state file unless a rebuild is pending. The whole `git status` is snapshotted before the revert and compared at the end: anything new outside the reverted paths (a written snapshot, say) is named in the section, and the script says the tree is clean only when it is.
- **Restore runs** in `finally`, after an interrupt, and with `--restore` after a SIGKILL or container suspend. `npm run` forwards a terminal Ctrl-C, so a repeat signal within a second is ignored; a later one kills the running group and prints `--restore` and the exact build command. The script never uses `git stash` or a WIP commit: a stash pops other tickets' entries, and a commit can leak into the branch. A temporary worktree was rejected because it needs a fresh `npm ci`, builds and env files (`worktree:up`), which takes minutes.

**4. Rebuilds.** Every library package with reverted source (its `main` is under `dist/`: core, spreadsheet-parsing, cli-env, admin-cli, devops-cli, demo-toolpack) is rebuilt with `npx turbo run build --filter=<pkg>… --output-logs=errors-only`. That happens before the old run and again after the restore, including after an interrupt: the script says the source and builds are back only once both are, and prints the exact `npx turbo run build --filter=…` command when the rebuild fails (exit 4). `--restore` rebuilds the same way. Rebuilding every changed library is simpler than working out which consumer reads dist and which maps to src, and it is safe. The restore rebuild is usually a turbo cache hit.

**5. Runs and outcomes.** One run per (package, suite): `npm run <suite> --workspace <pkg> -- --ci --testPathPattern '<escaped alternation>' --json --outputFile <tmp>` (`--ci`: the old-source run never writes a snapshot), old source first, then the fix. Each test and build runs in its own process group and is waited on until it exits, not until its pipes close. A timeout or an interrupt sends the group SIGTERM, then SIGKILL after a grace period, and whatever a run leaves behind is killed when it exits. The script never spawns a test script with an empty pattern, because an empty pattern would match the whole suite. Each test case is classified from the jest JSON:

| Old source | Fix | Label | Proof? |
|---|---|---|---|
| an assertion failed: a jest expectation (`matcherResult`, or an `expect…` message from `rejects`/`resolves`/`expect.assertions`), a `TestingLibraryElementError` (getBy, findBy, waitFor), or supertest's status/body/header message | passed | **caught** (failure message pasted, ANSI stripped, repo-relative paths, ≤ 20 lines) | yes |
| crashed instead (TypeError, ReferenceError, SyntaxError, Cannot find module, ENOENT, another thrown error) | passed | **errored on old source** | no |
| suite failed to load (`testExecError`, or 0 assertion results: missing import, ts-jest type error) | passed | **could not load on old source** + first error line | no |
| passed | passed | **not caught** (named) | no |
| any | failed | **red on the fix**: stop | no |
| no JSON, globalSetup/DB error, build failure, timeout (`--timeout`, default 15 min) | — | **infrastructure**, re-run | no |

Verdicts and exit codes:
- **proven** (exit 0): at least one case was caught, nothing is red on the fix, and there was no infrastructure failure.
- **no proof** (exit 1): with the reason, which covers the "no new or changed tests" case.
- exit 3: a precondition failed (dirty tree, no base, a leftover state file) or an infrastructure failure.
- exit 4: the restore or the rebuild after it failed. The script prints what to do and the `--restore` command.
- exit 130: interrupted, after the source and builds are back.

The script prints a paste-ready markdown block. On a branch that adds a migration (a changed path under `apps/api/drizzle/`), the test database isn't reset. The integration results carry a schema caveat and count as **evidence only**: a caught integration case is labelled `caught (evidence only: schema caveat)` and never makes the verdict proven. Only a caught unit case can.

**6. The hook.** No change. `regression-proof` isn't in `FULL_SUITE_SCRIPTS`, and the script's own spawns never reach a PreToolUse hook, so the script enforces the same rule itself: it always passes a non-empty `--testPathPattern`.

**7. Skills and wording.**
- `/smoke` gets a new step 2a. It runs only when the issue's type is Bug (`gh issue view --json issueType`), or, with no type set, on a `fix/` branch. Feature branches are unchanged.
- The step runs the script in the background before writing the doc. It writes `## Regression proof` (or `### Regression proof` inside a condensed doc's `## Smoke`) with one unchecked `- [ ] Proof reviewed — backend` box, so `/smoke-walk` reports it `could-not-automate`.
- Step 1's `main..HEAD` becomes `<base>..HEAD`.
- The "not a jest suite" rules (`:8,85,97`) get one exception: the walkthrough never says to run a test file, and the Regression proof is the agent's one recorded run.
- `/plan :78` and `/discovery :225` each get one line: a bug fix's tests are rerun against the old source, so write them against an interface that exists before the fix, so they fail on an assertion rather than an import.
- `CLAUDE.md`:
  - phase table row 7 (`:212`) adds "on a bug fix, a regression proof";
  - the merge-gate bullet (`:254`) gets one sentence;
  - Key Scripts gets `npm run regression-proof`.

  The checklist and the coverage matrix stay as they are (no new gate row: `check-review-chain` rules 2 and 4).
- `ISSUE_PR_WORKFLOW.md:29` (the condensed path) gets the same clause.
- `EXAMPLE.smoke.md` gets a short `## Regression proof` example.

## Plan — 2 slices

1. **Script.**
   - Files, new: `scripts/regression-proof.{mjs,lib.mjs,self-test.mjs}`.
   - Files, edited: root `package.json` (`regression-proof` and `lint:regression-proof`), `.github/workflows/unit-test.yml` (one step after `lint:worktree-stack`).
   - Tests, written first in the self-test:
     - path sorting across all four groups, including `apps/web` `*.spec.tsx` and `__integration__`;
     - choosing the base between main and an epic, including the tie;
     - jest-JSON fixtures for each row of the outcome table;
     - an empty pattern is refused;
     - against a temp git repo: revert and restore of modified, added and deleted files, a throw during the run, and the state-file `--restore`.
   - Checks: `npm run lint:regression-proof`, `npm run lint:unused`, `npm run lint`, `npm run format:check`.
2. **Skills and docs.**
   - Files: `.claude/skills/smoke/SKILL.md`, `EXAMPLE.smoke.md`, `.claude/skills/plan/SKILL.md`, `.claude/skills/discovery/SKILL.md`, `CLAUDE.md`, `docs/ISSUE_PR_WORKFLOW.md`.
   - Checks: `npm run lint:review-chain`, `npm run lint:doc-pointers`.

## Smoke (manual, against your checkout)

Replay merged fixes on scratch branches, e.g. `git switch -c smoke/1478-a 4b2df67a`, with `--base 4b2df67a~1`. Delete the scratch branches afterwards.

1. **#1457, `4b2df67a`** (web unit). Run `npm run regression-proof -- --base 4b2df67a~1`. Expect: `SettingsRename.test.tsx` labelled caught, with the pasted assertion; passing on the fix; exit 0; `git status` empty.
2. **#1464, `1de4e837`** (core). Expect a core rebuild before the old-source run and after the restore. `useInfiniteOptions.test.ts` cases are caught; any case that imports a new export shows as could not load, not as proof.
3. **#1458, `bd0eb19f`** (api integration plus migration 0174). Expect separate unit and integration runs. Integration cases caught on the old source are labelled evidence only, with the schema caveat. The verdict is proven only if a unit case is caught (`jobs.worker.retry.test.ts`, `job-events.service.transition.test.ts`); otherwise it's no proof, exit 1.
4. **Not caught.** On a scratch branch off main, change a source comment and add `expect(1).toBe(1)` in a new `__tests__` file. Expect no proof, the test named as not caught, and exit 1.
5. **Could not load.** On a scratch branch, add a new export plus a test that imports it. Expect could not load on old source, and no proof.
6. **Infrastructure.** Repeat case 3 with `INTEGRATION_TEST_DATABASE_URL` pointed at a closed port. Expect an infrastructure failure, not proof, and a clean tree.
7. **No tests.** On a branch that changes source only, expect "no new or changed tests".
8. **Interrupted.** Press Ctrl-C during case 1's old-source run: the tree is restored. `kill -9` during the run: the next run refuses. `npm run regression-proof -- --restore` then leaves `git status` empty. `git stash list` is unchanged throughout.
9. **The skill.** Run `/smoke` on a recreated `fix/` condensed branch: `### Regression proof` appears inside `## Smoke` with its box unchecked. On a `feat/` branch no section appears, and the doc matches today's shape.

## Answers (confirmed by the user)

1. CI gets one `lint:regression-proof` step, in the Unit Tests `checks` job beside `lint:worktree-stack`. It tests the script and doesn't check any branch's proof. The PR isn't docs-only, so code review is required.
2. The test database is not reset on a branch that adds a migration. The schema caveat is recorded, and integration results on that branch count as evidence only, never as proof (see decision 5).
3. Pasted failure messages are capped at 20 lines with ANSI codes stripped.
4. When the issue type and the branch prefix disagree, the issue type wins. `--force` runs the step on request.
5. The doc stays condensed at its current length.

## Out of scope

- A CI check of the proof, a merge-gate row, trivial fixes, mutation and property-based testing, and making E2E required (all per the issue).
- Proofs for Playwright `test:e2e` specs. They need a running stack.
