# Maid skill and unused-code check — Plan

**TDD-sequenced implementation of the unused-code check, the comment-only check, the one-time cleanup and the `/maid` skill.**

Spec: `docs/MAID_SKILL.spec.md`. Discovery: `docs/MAID_SKILL.discovery.md`. Issue: #1451.

Nine slices, landing as commits in **two PRs**, split at the slice 4 checkpoint because the diff was already 165 files:

| PR | Slices | Branch | Issue |
|---|---|---|---|
| 1 (#1454) | 1–4, 8, 9 | `feat/1451-maid-skill` | `Refs #1451` |
| 2 | 5–7 | `chore/1451-cleanup`, off `main` once PR 1 merges | `Closes #1451` |

PR 1 leaves the baseline empty, so slice 8 had nothing to settle. Slices 3–7 are the cleanup and hold several commits each, because the spec asks for one commit per category and package. Every commit leaves the repo compilable and `lint:unused` green.

Run checks through the npm scripts, never jest directly, and test only affected files locally. CI runs the full suites.

```bash
npm run lint:unused
npm run check:comments-only            # after each comment commit
cd <pkg> && npm run test:unit -- --testPathPattern <affected>
```

Each slice: (1) write the failing test, or for cleanup take the findings as the failing list; (2) make the smallest change; (3) focused run; (4) `npm run lint && npm run type-check`; (5) next slice.

## Sequencing rationale

**The check goes live first, over a full temporary baseline.** Slice 1 records every current finding with the reason `cleanup backlog (#1451)`. Knip fails on a baseline entry that no longer applies, so each cleanup commit has to remove the entries it fixes. The shrinking file is the progress record, and the check guards the branch throughout. The baseline can't grow after merge; until then `main` has none, so the growth rule is skipped by design.

- **1–2** build the two checks the cleanup relies on.
- **3–4** remove what a tool can prove. Going first means no time is spent on comments in dead code.
- **5** removes comments, each commit proven by slice 2's check.
- **6–7** hold what needs reading in full: guidance, then duplicates.
- **8** settles the baseline: every leftover gets a real reason.
- **9** writes the skill last, from what the cleanup taught.

---

## Slice 1 — The unused-code check

**Files**

- New: `knip.jsonc`, `.knip-suppressions.json`, `scripts/check-unused.mjs`.
- Edit: root `package.json` and `package-lock.json` (`knip`, `lint:unused`, `unused:test-only`), `.github/workflows/static-checks.yml`.

**Steps**

1. **Tests (spec: `check-unused.mjs`, 14 cases).** Write the fixtures and `--self-test`; every rule fails.
2. **Implement `findViolations`,** rules 1–5. Self-test green.
3. **Config.** Add the entries from the spec. Check each hazard in the discovery's "wrongly reports" table is not reported, and add `big.js` with its reason.
4. **Runner.** Spawn Knip, pass its output through, fail on any non-zero exit, print the help text.
5. **Baseline.** `--suppress-all`, then set every reason to `cleanup backlog (#1451)`.
6. **CI.** Add `fetch-depth: 0` and the `Unused code` step after `Build`.
7. **Prove it fails.** On a scratch edit, add an unused export, file and dependency; each is named. Break `knip.jsonc`; it fails. Revert.
8. `npm run lint:ci-cache`, lint, type-check.

**Done when:** the 14 cases pass, `lint:unused` is green on the real tree, and step 7's four failures were seen.

**Risk:** the lockfile changes more than expected on install. Run `npm install` twice, check it is stable, and commit it.

---

## Slice 2 — The comment-only check

**Files**

- New: `scripts/check-comments-only.mjs`.
- Edit: root `package.json` (`check:comments-only`).

**Steps**

1. **Tests (spec: `check-comments-only.mjs`, 15 cases).** Fixtures first; fail.
2. **Implement** the token comparison and the working-comment counts. Green.
3. Try it on a real file: remove one comment and it passes; change one type and it fails. Revert.

**Done when:** the 15 cases pass and both trials behave.

**Risk:** a comment that does something is missing from the list. Adding one is a one-line change, so extend the list if slice 5 turns one up.

---

## Slice 3 — Unused exports and files

About 295 exports and types, and 5 files.

**Commits:** `apps/web` · `apps/api` and `apps/site` · `packages/core` and `spreadsheet-parsing` · the CLIs, `cli-env` and `demo-toolpack` · code used only by tests.

**Files:** the ones the baseline names, plus `release-notes/unreleased/1451-maid-skill.md` (`kind: none`) in the first commit.

**Steps, per commit**

1. **Failing list.** Delete that package's entries from the baseline; `lint:unused` names each one.
2. **Evidence.** Search the repo for each name as a string: workflows, Helm templates, Dockerfiles, CLIs, docs.
3. **Remove it,** or mark it `@keep <reason>`, or put its entry back when unsure. Unused barrels go, with callers left importing directly.
4. Check again: a removal can make something else unused.
5. Rebuild the package if others depend on it, then lint, type-check and affected tests.

For the last commit, start from `npm run unused:test-only`, which over-reports. Remove code and its tests only when nothing plans to use it, and list each for the PR.

**Done when:** no export, type or file entry remains except those deliberately left.

**Risk:** exports read by enumeration (`Object.entries(contracts)`) look unused. Treat anything in core's contracts as unsure until that test has been checked.

---

## Slice 4 — Dependencies, assets and strays

15 dependency findings.

**Commits:** dependencies · assets and strays.

**Steps**

1. **Failing list.** Drop the dependency entries from the baseline.
2. **Evidence, per dependency.** Search for config, CLI, plugin and peer uses. Expected keeps, with a reason in `knip.jsonc`: `big.js`, root `zod`, `prettier-plugin-astro`. Expected removals: `arquero`, `@storybook/blocks`, `@types/uuid`, and the unused `zod` entries.
3. **Prove the apps still run.** Build and start web, API and site; build the API and web images; start both Storybooks.
4. **Strays.** Delete and gitignore `.claude/scheduled_tasks.lock`. Remove the two unreachable `Exo2` font files after checking `build:fonts` and a rendered page. Check stories, fixtures and scripts for ones nothing uses.

**Done when:** no dependency entry remains except those deliberately left, and everything in step 3 worked.

**Risk:** the highest of the provable slices. A missing dependency can fail only in the image, so the image build and start are not optional.

---

## Slice 5 — Comments

About 60,000 comment lines in non-test source, and about 23,000 in tests. The largest slice.

**Commits, largest areas split:** API routes · API services · rest of the API · web components and modules · rest of web · core · spreadsheet-parsing, CLIs and site · `scripts/` · tests, by package.

**Steps, per commit**

1. Read each file. Remove only comments that restate the code, describe code that is gone, or are commented-out code. When unsure, keep it.
2. Leave every `@openapi` block alone; most of the 13,000 comment lines in API routes are these.
3. `npm run format`, then commit and run `npm run check:comments-only`. If it fails, amend before moving on.
4. Lint, and run any guard test that reads source text.

**Done when:** every area has been read and every commit passes `check:comments-only`.

**Risk:** losing a reason someone needed. Any comment with an issue number, a constraint or a "because" stays. Expect to remove a small share of the lines, and don't aim for a number.

---

## Slice 6 — Guidance

**Files:** the four `CLAUDE.md` files, `.claude/skills/*/SKILL.md`, and the durable docs in `docs/`.

**Steps**

1. **Failing list.** Check each path, script, command and symbol these files name against the repo; list the ones that don't exist.
2. Fix or remove those. Then read for contradictions and rules stated twice, keeping the copy in the file its scope calls for.
3. `npm run lint:doc-pointers`, `npm run lint:review-chain`, and the API and web `permission-copy` guards.

**Done when:** the list from step 1 is empty and the checks pass.

**Risk:** changing a rule while tidying it. Any edit that alters what a rule asks for goes to the unsure list instead.

---

## Slice 7 — Duplicates

At most ten groups, one commit each.

**Steps**

1. Rank the 217 groups by size and drop any whose copies behave differently. Google Sheets and Excel are out.
2. **Tests first.** Make sure both copies are covered; add a test where one isn't, and see it pass before merging.
3. Merge the copies. The same tests stay green, unchanged. A shared component follows the one-or-two-components-per-file rule.
4. List the groups left alone for the PR.

Starting candidates: `InfiniteScrollSelect` and its multi-select sibling, the rename dialogs, the delete dialogs, and the repeated block inside `layout-plan-draft.service.ts`.

**Done when:** each merged group's tests pass unchanged, and the rest are listed.

**Risk:** the only slice that changes working code. If a merge needs a flag to keep two behaviours apart, drop it.

---

## Slice 8 — Settle the baseline

**Steps**

1. Search `.knip-suppressions.json` for `cleanup backlog (#1451)`. Each one left is removed, kept in code, or given a real reason.
2. Re-run `lint:unused` and `unused:test-only`.

**Done when:** the temporary reason appears nowhere and `lint:unused` is green.

**Risk:** none.

---

## Slice 9 — The skill and the docs

**Files**

- New: `.claude/skills/maid/SKILL.md`.
- Edit: `CLAUDE.md`, `docs/CI.md`, `docs/ISSUE_PR_WORKFLOW.md`, the `plan` and `release` skills.

**Steps**

1. Write the skill from the spec's shared rules and mode table, adding any pattern the cleanup showed to be a false alarm.
2. **Try both modes.** Run `/maid` on this branch. Run `/maid sweep` up to the point of opening a PR, with its stop conditions checked against real `gh` output.
3. Update the docs in the spec's table.
4. `npm run lint:review-chain` still finds five gate rows; `npm run lint:doc-pointers` passes.

**Done when:** both trials follow the rules, and the docs describe what shipped.

**Risk:** opening a real sweep PR from a trial. Stop before `gh pr create`.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Unused-code check, full temporary baseline, CI step | 14 cases; seen to fail |
| 2 | Comment-only check | 15 cases |
| 3 | Unused exports and files removed | `lint:unused`, affected tests |
| 4 | Dependencies, assets and strays removed | Apps and images build and start |
| 5 | Comments removed | `check:comments-only` per commit |
| 6 | Guidance corrected | Doc and permission-copy checks |
| 7 | Up to ten duplicate groups merged | Unchanged tests |
| 8 | Baseline settled | No temporary reasons left |
| 9 | Skill and docs | Both modes tried |

## Cross-slice notes

- **Checkpoint after slice 4.** Open the draft PR by then, with removed lines, files and dependencies so far. If the diff is already too large to review, that is the moment to split comments, guidance and duplicates into a second PR.
- **Stale builds.** `exports` point at `dist`. Rebuild core, `spreadsheet-parsing` and `cli-env` after editing them, and run a full `npm run build` before pushing a core change.
- **Conflicts.** Merge `main` in at each slice boundary. A new finding from `main` is fixed, not added to the baseline.
- **Evidence.** Keep the "Removed" and "Left alone" lists as you go; the PR body needs both.
- **Order at the end of each PR:** `/code-review`, `/security-review`, `/smoke`, `/adversarial-review`. Security matters here because removals touch code near auth and org scoping.

## Next step

Once discovery, spec and plan are confirmed, implementation starts on this branch with slice 1, tests first.
