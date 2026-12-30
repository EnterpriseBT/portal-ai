---
name: smoke
description: Phase 7 of the Issue → PR workflow — scaffold the smoke-test checklist for a feature branch. Maps the spec's acceptance criteria to a docs/<SLUG>.smoke.md walkthrough, tagging each step agent-walkable or manual-only; automatable steps are then run by /smoke-walk in a real browser for evidence, manual steps the human walks. On a bug fix it also records a regression proof: the fix's tests run against the pre-fix source. The human's confirmation of the walkthrough is one of the review-chain phases the merge gate requires (with green CI). Invoke as /smoke [issue-number] [--force] after implementation.
---

# /smoke — scaffold the manual smoke-test checklist

You are scaffolding **phase 7** of the workflow in `CLAUDE.md` → "Issue → PR Workflow" — the acceptance gate before merge, alongside the adversarial phase (`/adversarial-review`). A smoke doc is a checklist verified against a **running dev stack**, and the human's confirmation is the point of the gate. Automatable steps can be walked by the agent in a real browser via **`/smoke-walk`** (Playwright MCP, reusing the `@portalai/e2e` fixture), which produces a per-step **evidence report** the human reviews; manual-only steps (third-party redirects, payments, visual judgment, real vendor accounts) the human walks. Its walkthrough is never a jest suite (the one recorded test run is a bug fix's **Regression proof**, step 2a), and **you never check a box or merge** — the agent produces evidence, the human confirms. The PR merges only after CI is green **and** the human has confirmed each required review-chain phase (`CLAUDE.md` → "The merge gate"), smoke among them.

## Arguments

Invoked as `/smoke [issue-number] [--force]`. The number is optional — derive it from the spec (or condensed doc) on the current branch. If you can't resolve exactly one, ask once and stop. `--force` runs the regression proof (step 2a) on a branch that isn't a bug fix, when the user asks for one.

## Steps

### 1. Check prerequisites on the current branch

```bash
git branch --show-current            # must be the feature branch, NOT main
ls docs/*.spec.md docs/*.condensed.md   # find the spec or condensed doc
git log --oneline <base>..HEAD       # implementation commits must exist
```

`<base>` is the PR's base branch: `origin/<baseRefName>` from `gh pr view --json baseRefName` when a PR exists, otherwise `origin/main`, or `origin/epic/<slug>` for an epic child.

- **Implementation must be present.** If the branch has only docs commits, stop — the smoke doc verifies built behavior; scaffolding it early produces fiction. Tell the user to finish the plan's slices first.
- **A spec (or condensed doc) must be present.** No spec → stop with the right next command (`/spec <N>`, or `/discovery <N> condensed` for small tickets).
- **Condensed branch?** If the branch carries `docs/<SLUG>.condensed.md`, do not create a `.smoke.md` — append or refresh that doc's `## Smoke (manual, against your dev stack)` section using the same rules below, and skip to the hand-off (after step 2a on a bug fix).

### 2. Collect the three inputs

1. **The spec's Acceptance criteria** — the contract. **Coverage rule: every acceptance criterion maps to at least one walkthrough step.** This is the assertion the doc is built around.
2. **The plan's slices** — the natural grouping for the `§` sections.
3. **The branch diff** (`git diff main...HEAD --stat`) — a sweep for user-visible surfaces the spec under-specified (a new dialog, a changed helper text, a new CLI flag). Anything user-facing in the diff that no criterion covers gets its own step.
4. **Automatability of each step** — decide whether the agent can drive it in a browser (navigate/click/read a rendered value) or it needs a human (third-party redirect, payment flow, visual/aesthetic judgment, real vendor account, email/SMS round-trip). Tag the human-only ones `— manual`; the rest are `/smoke-walk`-eligible. This tag is what `/smoke-walk` reads to know which steps to attempt vs. report `could-not-automate`.

### 2a. Regression proof (bug fixes only)

**When:** the issue's type is `Bug` (`gh issue view <N> --repo EnterpriseBT/portal-ai --json issueType`). With no type set, a `fix/` branch counts as a bug fix. When the type and the branch prefix disagree, the **issue type wins**. `--force` runs the step anyway on request. On any other branch skip this step: the smoke doc has no Regression proof, exactly as before.

**Run it before writing the doc and before the walk**, on a clean tree, with this checkout's dev stack stopped (a running stack reloads onto the reverted source; the script refuses while the checkout's API port answers, `PORT` in `apps/api/.env` or 3001, and an exported `PORT` too when it differs, unless `--allow-running-stack`). Run it in the background, since a run can take minutes, and **don't touch the checkout until it exits**: it reverts files in place.

```bash
git status --porcelain                 # must be empty: the script refuses otherwise
npm run regression-proof -- --base origin/<baseRefName>    # omit --base with no PR: it picks main or the epic
```

Start the dev stack for the smoke walk only after the script has exited.

`scripts/regression-proof.mjs` puts the branch's non-test source back to its merge-base version, rebuilds the library packages that changed, runs only the branch's new and changed test files (`test:unit` and `test:integration` separately, always with `--testPathPattern`, and `--ci` so no snapshot is written), restores the source, rebuilds, and runs them again on the fix. It never uses `git stash`. One Ctrl-C stops it and puts everything back (`npm run` delivers it twice; the repeat is ignored); a second one later gives up and prints the recovery command. It says `git status is clean` only when it is, and names anything a run left outside the reverted paths. Its stdout is the section to paste. Exit codes: `0` proven, `1` no proof (the reason is in the section), `3` precondition or infrastructure, `130` interrupted (the source and builds are back), `4` the restore or rebuild failed: do what the message says (a path edited during the run is kept and named, never overwritten), run `npm run regression-proof -- --restore` (it also retries a pending rebuild), and confirm `git status` is clean before anything else.

**Paste the section as printed**: `## Regression proof` in a `.smoke.md` just above `## Preflight` (its own section, so `/smoke-walk` never reads its box as a preflight item); inside a condensed doc's `## Smoke` with `--heading-level 3`. Its one box, `- [ ] Proof reviewed — backend`, stays unchecked. Then act on the verdict:

- **proven:** at least one test fails an assertion on the old source and passes on the fix: a jest expectation (`expect(…)`, `rejects`/`resolves`, `expect.assertions`), a Testing Library query that finds no element (`getBy…`, `findBy…`, `waitFor`), or a supertest status, body or header `.expect(…)`. The pasted failure is the evidence.
- **errored on old source:** the test crashed on the old source (TypeError, ReferenceError, SyntaxError, Cannot find module, ENOENT, another thrown error) instead of failing an assertion. Labelled, never proof: make the test assert the behaviour the bug breaks, and re-run.
- **no proof, not caught:** every test passes on the old source too. Improve the test so it fails there, then re-run; or record in the section why no automated test can reproduce the bug. Never report the proof as done.
- **could not load on old source:** a test imports something the fix added, or hits a type error. That is labelled, not proof; a test through an interface that exists before the fix is.
- **evidence only (schema caveat):** on a branch that adds a migration, the old-source integration run used the fix's schema, so its catches are evidence, never proof.
- **infrastructure** (database, install, build, timeout): fix the environment and re-run. Never present it as proof.
- **no new or changed tests:** the section says so; add the reason.
- **red on the fix:** a test fails on the fix itself. Stop and fix the branch first.

The scoped-tests hook doesn't see the script's own test runs; the script enforces the same rule itself (it never runs a test script without a non-empty `--testPathPattern`).

### 3. Read one reference smoke doc

Default to `.claude/skills/smoke/EXAMPLE.smoke.md` — preflight + sectioned walkthrough + sign-off + bug template, with sections independent after preflight. The exemplar lives beside this skill because phase docs in `docs/` are ephemeral — swept by the next feature ticket — so it can't be kept there.

### 4. Write `docs/<SLUG>.smoke.md`

```markdown
# <slug> — Smoke Suite

Manual smoke test for [#<N>](…) — <one line: what shipped>. **Branch under test:** `<branch>` (PR [#<P>](…)).

<on a bug fix: the step 2a `## Regression proof` section, pasted as printed>

## Preflight

### Environment

- [ ] `git checkout <branch> && git pull --ff-only`
- [ ] `npm install` <+ build/migrate steps ONLY if this branch needs them — name the migration; omit and say "no migration" when there is none>
- [ ] `npm run dev` boots cleanly (API :3001, web :3000) <adapt to what the ticket touches>

### Fixtures

- [ ] <the data/org/station the walkthrough assumes, and how to get it>

### Reset between runs

- [ ] <how to re-run cleanly; "no reset needed — read-only" when true>

## §1 — <feature area, usually plan slice 1>

- [ ] <action: the exact prompt / click / command>
- [ ] <expected: the externally-observable result. Where DB state is the truth, name the `db:studio` table + column to inspect>

## §2 — <…>

## §<n> — Error & edge cases

- [ ] <the failure modes the spec's Risks name>

## Sign-off

- [ ] Every section above verified
- [ ] <date + name> — confirmed against my own running stack

## Bug-filing template

Section: · Expected: · Got: · Repro: · Identifiers (org/job/entity ids):
```

**Hard rules:**

- **Verified against a running stack; automatable steps agent-walkable.** The doc targets a real dev stack (`npm run dev`, the Auth0 tenant, the DB). Steps a browser can drive are walked by the agent via `/smoke-walk` for evidence; steps that need a human are tagged `— manual`. Either way the walkthrough is not a jest suite — no "run this test file". The one exception is a bug fix's Regression proof (step 2a): the agent's single recorded run, pasted as evidence, not a step for the human to repeat.
- **Every box scaffolds unchecked, and you never check one** — not the agent, not `/smoke-walk`. The agent produces an evidence report; **checking boxes is the human's act of confirmation**, and a pre-checked box — or a `verified` the agent didn't truly observe — forges the gate.
- **Coverage is complete:** every spec acceptance criterion → ≥ 1 step; every user-visible diff surface → ≥ 1 step. If a criterion can't be verified in a browser at all, tag it `— manual` (or say so in the doc) rather than dropping it silently.
- **Steps are concrete:** exact prompts in quotes, exact commands, exact expected values or shapes — "works correctly" is not an expected result.
- **No commit, no push** — the user reviews the checklist, walks it, checks boxes, and confirms.

### 5. Hand off to the user

Stop. Report: the doc and its section/step counts, the acceptance-criteria → section mapping (so coverage is auditable at a glance), and the gate statement — the PR merges after CI is green **and** they've confirmed the walkthrough.

## What this skill is not

- It is not `/verify` or a test runner — `/smoke` scaffolds the checklist; **`/smoke-walk`** is the executor that drives the app in a browser for evidence. Neither runs jest/Playwright specs, apart from the Regression proof `/smoke` records on a bug fix (step 2a).
- It is not the place to *fix* what the walkthrough will find — bugs found during the walk go through the doc's bug-filing template.
- It does not merge the PR, check CI, or confirm anything on the user's behalf.
