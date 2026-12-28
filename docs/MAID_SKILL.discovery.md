# Maid skill and unused-code check — Discovery

**Issue:** [EnterpriseBT/portal-ai#1451](https://github.com/EnterpriseBT/portal-ai/issues/1451)

**Why this exists.** Unused code, comments that restate or outlive their code, orphaned files and stale guidance build up between features. They slow installs and builds, and the coding agent reads them as if they were current. Cleanup so far has been one-off tickets (#417, #419, #552, #812, #1118). ESLint's `no-unused-vars` sees one file at a time, and nothing looks across the monorepo.

This is the CI check that stops provably unused code from being added, the `/maid` skill that handles what needs judgment, and the one-time cleanup that lets both start from a clean repo.

## The current shape

### What is there today (measured 2026-12-28)

Measured with Knip 6.59.0 and jscpd, run from a scratch directory with almost no configuration. The counts are for sizing, not a removal list.

| Finding | Count | Notes |
|---|---|---|
| Unused exports and types, default settings | 181 | 146 in `apps/web` |
| Same, also checking what each package exposes | 294 | Adds 113 in the CLIs, `cli-env` and `demo-toolpack`; only 3 in total are in `packages/core` |
| Exports used only by tests | up to 426 more | 280 in `packages/core`. Rough upper bound: the config was approximate |
| Exports used only inside their own file | 375 more | The `export` keyword is unneeded; the code is live |
| Unused files | 13 | **8 are false alarms** (next table) |
| Unused dependencies | 15 | Some are false alarms, `big.js` among them |
| Duplicate code | 217 clones, 1.7% of lines | Largest groups: Google Sheets vs Excel, the delete and rename dialogs |
| Comment lines, non-test source | about 59,800 | web 13%, api 27% (includes OpenAPI JSDoc), core 19% |

A Knip run takes about 6 seconds.

### What a tool wrongly reports

| Hazard | Example |
|---|---|
| Scripts spawned by tests | `apps/api/src/scripts/row-async-memory-smoke.ts`, `rest-api-stream-memory-smoke.ts` |
| Scripts run by hand from docs | `postgis-benchmark.ts`, `scan-pinned-pipelines.ts`, `apps/site/scripts/generate-og-image.mjs` |
| Files named only in config or a docblock | `.claude/hooks/scoped-tests-only.mjs`, `packages/e2e/src/setup/session.setup.ts`, core's `new-york-jsdom.environment.cjs` |
| ECS one-offs named by string | `packages/devops-cli/src/ecs.ts:15-17`; the template literal at `packages/admin-cli/src/commands/org-deletion.ts:54`; the deploy workflows and Helm job templates |
| Schema and stories loaded by glob | `./src/db/schema/*.table.ts`, 178 stories |
| Exports read by enumeration | `Object.entries(contracts)` in `strict-request-bodies.test.ts:40` |
| Dependencies the image needs | `big.js` in `apps/api`: only core imports it (`decimal.util.ts:1`), but the image copies core's `dist` without its nested `node_modules` (`apps/api/Dockerfile:75-85`). No written reason exists |

`ToggleRow.component.tsx` is a true finding: nothing imports it. The other four reported files are `index.ts` barrels that callers bypass.

### Check scripts and CI

| Piece | Location | Note |
|---|---|---|
| Script shape | `scripts/check-review-chain.mjs:458-466` | Pure `findViolations`, fixtures, `--self-test` |
| Baseline precedent | `scripts/check-web-bundle.mjs:170-174, 455-478` | Committed JSON budget; review stops it growing, the script doesn't |
| Allow-list precedent | `apps/api/src/__tests__/outbound-fetch.guard.test.ts:16,72` | Path → reason, and fails on stale entries |
| Merge-base precedent | `scripts/release-notes.mjs:67` | Compares a branch with `main` |
| Static Checks | `.github/workflows/static-checks.yml:60-61, 79, 111` | Shallow checkout; runs the bundle and Helm checks |
| Job limit | `scripts/check-ci-cache.mjs:392-411` | CI is at its limit of 20 concurrent jobs, so this must be a step |

### Workflow and comments

| Piece | Location | Note |
|---|---|---|
| Review-chain check | `scripts/check-review-chain.mjs:38-40` | Pins exactly five merge-gate rows. A step outside the gate passes unchanged |
| Hard-coded phase numbers | `smoke` and `adversarial-review` SKILL.md | They say "Phase 7" and "phase 8", so a new numbered phase means renumbering |
| Release pre-checks | `.claude/skills/release/SKILL.md:29-39` | Where the sweep reminder fits |
| Comments that do something | `@openapi` (223 lines, 51 files), `eslint-disable` (118), `@ts-expect-error` (13), `@jest-environment`, `istanbul ignore` | Removing one changes behaviour or breaks a check |
| Commented-out code | `apps/api/src/routes/health.router.ts:86-88` | The only clear hit from a simple search |

## The design space

### Decision 1 — Detection tool

- **A. Knip.** Understands workspaces and finds files, exports and dependencies in one run. Its suppressions file names each symbol and preserves extra fields.
- **B. ESLint rule for unused exports.** Fits the current lint setup, but doesn't cover dependencies and runs per package.
- **C. Our own script on the TypeScript API.** No new dependency, but we would be maintaining a worse Knip.

| | A | B | C |
|---|---|---|---|
| Files, exports and dependencies | All | Exports | Whatever we write |
| Cross-package | Yes | Weak | Yes |
| Upkeep | Config | Config | High |

**Lean: A.** One tool covers all three finding types in about 6 seconds.

### Decision 2 — What fails CI

- **A. Default findings.** Misses exports a package exposes and nobody uses.
- **B. A, plus what each internal package exposes.** Adds 113 findings today. Nothing publishes these packages, so an unused export there is unused.
- **C. B, plus test-only exports.** Flags hundreds of exports that tests use on purpose.

**Lean: B.** The sweep lists test-only exports as candidates for judgment; they never fail CI. An export used only in its own file isn't reported, because the code is live. Undeclared dependencies are left out too: 1,184 of the 1,195 reported are `@jest/globals`, and the ticket is about unused ones.

### Decision 3 — Baseline and deliberate keeps

- **A. Knip's suppressions file for everything.** One place, but a deliberate keep looks the same as backlog.
- **B. Suppressions file for backlog, a mark in the code for keeps.** An export carries a `@keep <reason>` tag. A file or dependency goes in the Knip config with a comment.
- **C. Our own baseline file.** Full control, duplicating what Knip does.

Knip attaches no meaning to a reason and never blocks growth, so a thin wrapper (`scripts/check-unused.mjs`, `npm run lint:unused`) adds three rules: every baseline entry has a `reason`, stale entries fail, and the file has no entry that `main` lacks.

**Lean: B.** The reason sits beside the code it protects, where the coding agent will read it.

### Decision 4 — Where the check runs

- **A. A Static Checks step after Build.** What the issue asks for. Needs a full-history checkout for the comparison with `main`.
- **B. The `checks` job in Unit Tests.** Already has history, but contradicts the issue.

**Lean: A.** The packages' `exports` point at `dist`, so running after Build also avoids depending on Knip's fallback for unbuilt packages.

### Decision 5 — `/maid` on a branch, and `/simplify`

- **A. `/maid` wraps `/simplify`.** Less to write, but `/simplify` is built in, can change without notice, and also makes efficiency edits.
- **B. `/maid` stands alone.** It removes things and merges duplicate helpers. `/simplify` stays an optional tool for improving how code is written.

**Lean: B.** The boundary is one sentence: `/maid` makes the diff smaller without changing behaviour. It is an unnumbered step between implementation and `/code-review`, so no phase is renumbered.

### Decision 6 — How the one-time cleanup lands

- **A. One PR for everything.** Follows the one-ticket, one-PR rule. The diff is large.
- **B. Two PRs: check and provable removals, then comments and duplicates.** Easier to review, but breaks the rule and `Closes #1451` must go on the second.
- **C. An epic.** More process than the work needs.

What makes A reviewable is that most of the diff can be proven safe:

| Part | Proof | Human review |
|---|---|---|
| Unused exports, files, dependencies | Knip, build, type-check, suites | Skim |
| Comments | Compiled output is identical with comments stripped | Sample |
| Stale guidance | None | Read in full |
| Duplicates | Tests only | Read in full |

**Lean: A, with a limit on the unproven part.** The one-time pass merges only duplicates whose copies behave identically today, at most about ten groups, and lists the rest. Google Sheets vs Excel stays separate: it is the largest group, but the two follow different vendor APIs.

### Decision 7 — Sweep size cap

- **A. Findings count.** Easy to count, but one finding can be a line or a file.
- **B. Changed lines and files.** Matches what a reviewer sees.

**Lean: B, at 400 changed lines and 25 files,** excluding `package-lock.json`. The numbers are a judgment call, set in the skill file.

## Tradeoff comparison

| | Knip | Package exports checked | Baseline + `@keep` | Static Checks step | Standalone skill | One PR | Line cap |
|---|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Plan | Yes |
| New dependency | Yes | No | No | No | No | No | No |
| Easy to reverse | Yes | Yes | Yes | Yes | Yes | No | Yes |

## Recommendation

1. Add Knip as a root dev dependency, with entries for every hazard listed above.
2. Report unused files, dependencies, exports and types, including what each internal package exposes.
3. Add `npm run lint:unused` over a wrapper with a self-test. It names each new finding and says how to fix or keep it.
4. Hold backlog in Knip's suppressions file, each entry with a reason. Fail on stale entries and on growth against the merge base.
5. Mark deliberate keeps with `@keep <reason>` on an export, or a commented entry in the Knip config for a file or dependency.
6. Run it as a Static Checks step after Build, with full history checked out.
7. Write `.claude/skills/maid/SKILL.md` with a branch mode and a `sweep` mode sharing one set of rules on evidence, comments and what to leave alone.
8. Verify comment removals by comparing compiled output with comments stripped, and never touch a comment that does something.
9. Do the one-time cleanup in the same PR: provable removals by package, then comments by package, then guidance, then duplicates, then the baseline.
10. Before removing a dependency from `apps/api`, `apps/web` or `apps/site`, build and start that app, using its Docker image where it has one.
11. Leave the merge gate at five rows, and add the sweep reminder to `/release`'s pre-release checks.

## Open questions

1. **Renamed files.** Suppressions are keyed by path, so a rename looks like one stale entry and one new one. **Lean: match on finding type and symbol name when checking for growth,** so a rename only needs its entry moved.
2. **Where test-only code goes.** `wide-table-resync.service.ts`, `BadRequest.view.tsx` and `Unauthorized.view.tsx` appear to be imported only by tests or stories. **Lean: remove them with their tests in the one-time cleanup if nothing plans to use them,** and list each in the PR for you to confirm.
3. **How far the comment pass goes.** Reading about 59,800 lines is the largest part of the work. **Lean: read every file, but remove only three kinds:** restates the code, describes code that is gone, or is commented-out code. When unsure, keep it.
4. **Tracked local files.** `.claude/scheduled_tasks.lock` holds one session's process id. **Lean: delete and ignore it.** Leave `.claude/settings.local.json`, which #749 edited on purpose.
5. **Unlinked runbooks.** Nothing links to `AUTH0_CLI_OPS.md` or `AWS_MARKETPLACE.runbook.md`. **Lean: keep both and add links.**

## Enterprise-scale considerations

- **Concurrency & correctness:** two PRs can each pass and still leave something unused once both merge. **Lean: accept it.** `main` requires up-to-date branches, which covers most cases, and the next PR's check would name the rest.
- **Accuracy & auditability:** a wrong removal is the main risk. **Lean: evidence for every removal in the PR, one commit per category and package,** so a mistake can be reverted alone.
- **Failure modes:** if Knip crashes or its config breaks, the check could pass without looking. **Lean: fail closed.** Any exit other than a clean result fails the step.
- **Scale & unbounded growth:** 6 seconds today, and the baseline can't grow. Sweep PRs are capped and limited to one open at a time.
- **Multi-tenancy:** N/A because nothing reads tenant data. The one-time cleanup must not remove code that enforces org isolation because it looks redundant; anything touching auth or org scoping goes to the unsure list.
- **Contract stability:** the HTTP API, custom-toolpack contract and Helm values are used outside this repo. **Lean: treat them as entry points,** never as unused.
- **Data lifecycle:** N/A because tables, columns and migrations are out of scope.

## What this doesn't decide

- **Running on a schedule.** Cloud access isn't confirmed. A schedule could run `/maid sweep` later.
- **Merging the Google Sheets and Excel connectors.** That is a design change, not cleanup.
- **Declaring `@jest/globals` and other undeclared dependencies.** A different problem, and a wide change to `package.json` files.
- **Removing `export` from code used only in its own file.** It removes no code and touches hundreds of lines.
- **Database cleanup.** It needs migrations and its own review.

## Next step

`docs/MAID_SKILL.spec.md` fixes the contract: Knip config, wrapper rules and messages, `@keep`, and the skill's rules. `docs/MAID_SKILL.plan.md` then slices the work: the wrapper and config first, reporting without failing; the provable removals by package; comments; guidance; duplicates; then the baseline, the CI step, the skill and the docs. The cleanup should land quickly, while no other PRs are open.
