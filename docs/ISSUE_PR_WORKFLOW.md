# Issue → PR workflow — reference

The detail behind the root `CLAUDE.md` → "Issue → PR Workflow". The root keeps the essentials every session needs (the phase table, branch naming, commits, pull requests, release notes, the merge gate and the coverage matrix); the phase skills under `.claude/skills/` execute each step.

## One feature = one branch = one PR (notes)

- **Skip or condense artifacts when proportionate.** A one-line typo fix or a localized bug with a clear reproduction goes straight to implementation — no docs at all. A small-but-real ticket takes the **condensed path** (one combined doc — see below). Anything that touches more than one package, introduces a new pattern, or changes a contract produces the full artifact set and runs the full review chain. The call is made at ticket time (`## Sizing`) and revisited at discovery if it was wrong.
- **Phase = commit, not PR.** The phases exist to (a) break work into single testable units and (b) keep each commit reviewable on its own. They do **not** mean separate PRs.
- **When to split a feature across multiple PRs.** Only when context-window management forces it — features so large that a single AI-assisted session can't hold the implementation in context end-to-end. Each split PR ships a complete, testable slice (its own branch off `main`, its own ticket reference, `Closes #N` on the final slice). For human-driven work, "too big" is rarely the reason — prefer one PR.
- **Doc artifacts live in `docs/`** with the existing suffix convention (`.discovery.md`, `.spec.md`, `.plan.md`, `.smoke.md`, `.adversarial.md`, `.condensed.md`). For multi-PR features, the plan doc names the slices and the slice mapping appears in each PR's body.
- **Phase docs are ephemeral, and the suffix is what says so (#419).** Those six suffixes mark a per-ticket working artifact, and every one is swept; a doc with **no** suffix is a durable reference (the CLI operations charter, the custom-toolpack contract, `LOCAL_DEVELOPMENT.md`, the runbooks) and is maintained indefinitely. **Starting a feature ticket sweeps `docs/` of leftover phase docs** — `/discovery` does it as its first action when the Issue Type is `Feature`, so the tree never accumulates. Bugfixes don't sweep; their write-ups live until the next feature. Nothing is lost: `git log --diff-filter=D -- docs/` finds a deleted doc and `git show <sha>:<path>` reads it, with the ticket, branch and PR carrying the context. This is why **a stale `docs/` citation in a source comment is acceptable** and `lint:doc-pointers` exempts ephemeral suffixes — it gates the durable set only.
- **The issue body holds the index.** As each doc commits, edit the issue to append the link. The issue is the canonical entry point for anyone catching up on the work.
- **Project-board card movement.** `Todo` → `In Progress` when the first commit lands on the branch (whichever phase it is). `Done` is set automatically when the PR with `Closes #N` merges into `main`. An epic child goes `In Progress` → `In Epic` when its PR merges into the epic branch, and to `Done` at close-out (see "Epic branches").

## Ticket kinds & body templates

Every ticket is one of three kinds, each with a codified body shape (`/ticket` scaffolds them; `/epic` owns the third):

- **Feature** — a PRD: `## Why` → `## Deliverables` (checklist) → `## Acceptance criteria` (externally-observable) → `## Out of scope` → `## Sizing` → `## References`.
- **Bugfix** — a reproduction: `## Repro` (steps, Expected vs Got) → `## Impact` → `## Likely cause / fix direction` → `## Evidence` → `## Sizing` → `## References`.
- **Epic** — a parent tracking issue (Issue Type `Epic`) grouping feature/bugfix children as native sub-issues, with an overview, a `## Status` table, and a `## Children & dependencies` map. See "Epic branches".

The `## Sizing` section records the doc-path decision at creation time: **`full`** (the full artifact set) or **`condensed`** (one combined doc). Condensed is right only when the change is single-package, introduces no new pattern, and changes no contract.

Feature PRDs are elicited against the **PRD dimension checklist** in `.claude/skills/ticket/SKILL.md` (actors & roles, surfaces & placement, standard vs bespoke paths, lifecycle interactions, states & edge behavior — the single source is that file); `/discovery` gates on the PRD's completeness against the same checklist before surveying, and post-filing scope changes on any ticket kind (feature requirements, or a bug's repro/impact) follow `/ticket`'s amendment procedure — issue body and in-flight branch docs reconciled in one action (#212).

## Condensed path for small tickets

When sizing chose `condensed`, `/discovery <N> condensed` writes a single `docs/<SLUG>.condensed.md` covering discovery + spec + plan + smoke (exemplar: `.claude/skills/discovery/EXAMPLE.condensed.md`). The `.condensed.md` suffix is load-bearing — it is what makes the sweep above mechanical, since a bare `<SLUG>.md` is indistinguishable from a durable reference. Shape: `**Why.**` → `## Current shape` → `## Decision — <name>` → `## Plan — <n> slice(s)` → `## Smoke (manual, against your dev stack)` → `## Out of scope`, ≤ ~80 lines. `/spec` and `/plan` are not run on a condensed branch (they detect the single doc and defer to it); `/smoke` refreshes the embedded Smoke section, which is the ticket's merge gate (on a bug fix it also adds the Regression proof, the fix's tests run against the pre-fix source).

## Enterprise-scale considerations in discovery

Portals AI is an enterprise, multi-tenant, billing-facing product — a discovery doc's **default lens is enterprise-scale**, not prototype-grade. Every discovery (the `/discovery` skill scaffolds this section automatically) carries an **"Enterprise-scale considerations"** pass that weighs the design against these dimensions, each getting a `Lean:` or an explicit `N/A because …`:

- **Concurrency & correctness** — multi-instance/ECS races, atomicity of check-then-act, idempotency keys.
- **Accuracy & auditability** — a durable record-of-truth (ledger / event log) vs. an ephemeral counter; chargeback / dispute / compliance needs.
- **Failure modes** — fail-open vs. fail-closed and its *cost/safety* implication; graceful degradation when a dependency (Redis / DB / upstream provider) is down.
- **Scale & unbounded growth** — fan-out, cardinality ceilings, pagination, backpressure, runaway loops.
- **Multi-tenancy** — per-org isolation, noisy-neighbor protection, per-tenant limits.
- **Contract stability** — shaping the input so future paid/enterprise features (tiers, quotas, SSO, RBAC) plug in without re-plumbing call sites.
- **Data lifecycle** — windows/periods aligned to *business/contract* semantics (e.g. a billing period), retention — not arbitrary technical windows ("calendar UTC day because it's easy").

**This is a lens, not bureaucracy.** Proportionate to the ticket: a localized single-package change marks dimensions `N/A` in a line; a cross-cutting, contract, or billing ticket engages each. Prototype-grade choices (in-process-only state, non-atomic counters, blanket fail-open) are allowed **only** as a *conscious, recorded* downgrade — "prototype-grade acceptable because X" — never as a silent default. The tool cost gate (#169) is the cautionary example: it first defaulted to flat counting, ±1-slop increments, blanket fail-open, and calendar-day windows, and every one was wrong for a per-org billing feature — the correction (units meter, atomic check-and-charge, split fail policy, contract-aligned periods) and the split-out tier contract (#172) is what this lens exists to catch up front.

## Filing an issue

- File on GitHub (`gh issue create --repo EnterpriseBT/portal-ai`), not in `docs/`. The `docs/` tree carries durable references plus the in-flight ticket's phase docs — nothing else.
- Set the **Issue Type** (`Bug` / `Feature` / `Task` / `Epic`) — this is GitHub's structured type field, not a label. There's no `gh issue edit --type` shortcut yet; set it via GraphQL:
  ```bash
  gh api graphql -f query='mutation($id:ID!,$typeId:ID!){updateIssue(input:{id:$id,issueTypeId:$typeId}){issue{number}}}' -f id=<issueNodeId> -f typeId=<IT_…>
  ```
  Fetch the issue node id and the type ids via `repository.issue(number:N){id}` and `repository.issueTypes(first:10){nodes{id name}}`. `Epic` = `IT_kwDODs25Bc4CFje_` (org-level type; parents get it via `/epic`).
- Optional labels (`documentation`, `question`, `help wanted`, etc.) layer on top of the type.
- Project board: the **Portal AI** Projects v2 board (project #1) auto-adds new issues to `Todo` and auto-moves them to `Done` when the linked PR merges. Move the card to `In Progress` manually when work starts on it — the snippet below sets that. The token needs `project` scope (`gh auth refresh -s read:project,project`). IDs:
  - Project id: `PVT_kwDODs25Bc4BUMsm`
  - Status field id: `PVTSSF_lADODs25Bc4BUMsmzhBWfpk`
  - Status options: `Backlog` = `931720e6`, `Todo` = `f75ad846`, `In Progress` = `47fc9ee4`, `In Epic` = `41ef2491`, `Done` = `98236657`. `Backlog` holds work that's kept but not planned; nothing moves items into it automatically. `In Epic` means merged into its epic branch, not on `main` yet, issue still open (#1246). **Never set an epic child to `Done` by hand:** the board's built-in workflow closes the issue when its card reaches `Done`, which closed four #1175 children early
  - One-liner to move issue `<N>` to In Progress:
    ```bash
    ITEM_ID=$(gh project item-list 1 --owner EnterpriseBT --format json --limit 100 \
      | jq -r '.items[] | select(.content.number==<N>) | .id')
    gh project item-edit --id "$ITEM_ID" \
      --project-id PVT_kwDODs25Bc4BUMsm \
      --field-id PVTSSF_lADODs25Bc4BUMsmzhBWfpk \
      --single-select-option-id 47fc9ee4
    ```
  - The same with `--single-select-option-id 41ef2491` sets `In Epic`.
- Closing: `gh issue close <N> --reason completed` / `--reason "not planned"` (the reason value contains a space). PRs containing `Closes #N` in the body auto-close the issue with `reason: completed` on merge — no manual close needed. Auto-close only fires on merges to the **default branch** — child PRs merging into an epic branch close nothing (see "Epic branches").

## Epic branches

`main` auto-deploys to the app-dev environment, so a multi-ticket epic must not land there half-finished as child PRs merge. The epic branch is that **deployment gate** (`/epic` automates all of this):

- The parent issue (Issue Type `Epic`) carries the overview, a `## Status` table (`Todo` → `In progress` → `Merged into epic` → `Closed`), and the dependency map; children are native GitHub sub-issues. The Status table is the record of truth — update it with every child state change.
- `epic/<slug>` is created from `main` and pushed at epic creation. Children branch from it and PR back into it (base: `epic/<slug>`, squash, review + CI per child — workflows run on all non-`main` pushes).
- **Keep-pace rule:** before each child PR merges, merge `main` into the epic branch (`git checkout epic/<slug> && git merge main && git push`) so the final integration is never a big bang. Merge commits on the epic branch are fine — they vanish at the final merge.
- **Child issues stay open at child-merge** (auto-close doesn't fire off-default-branch); their Status row flips to `Merged into epic` and, in the same action, their board card moves to `In Epic` (`41ef2491`). Never to `Done`, which closes the issue.
- **Close-out:** all children merged + epic CI green + user-confirmed epic smoke → one final PR `epic/<slug>` → `main` whose body carries `Closes #<parent>` and `Closes #<child>` for every child (the single closing event; closing the children moves their cards from `In Epic` to `Done`). Merge it **rebase-preferred** (keeps one commit per child on `main`; linear history) with squash as the conflict fallback, and pass `--delete-branch`.
- Branch protection for `epic/**` (require PRs + checks) is an optional manual settings step, not automated.

## Agent-guided browser sessions

The gate's agent walk runs on a shared harness (`@portalai/e2e`, #304): Playwright browsers baked into the devcontainer image, a reusable Auth0 session (`npm run --workspace @portalai/e2e e2e:auth` → git-ignored `storageState`, via a twice-guarded dev-only login affordance since the app is Google-only), a deterministic seeded org (`e2e:seed` → `db:seed:org`), and the **Playwright MCP** server (repo-root `.mcp.json`) that gives an in-container Claude session `mcp__playwright__*` tools — navigate, click, screenshot, read console/network. The same session serves day-to-day troubleshooting (reproduce a reported bug, inspect a broken render, confirm a fix in the real app), not only smoke and adversarial walks. Setup + usage: `packages/e2e/README.md`.

**In a worktree** (#1237), run `npm run worktree:up -- --e2e` there first: it signs in the test users for that slot's address. The walk drives that worktree's own stack, and `/smoke-walk` refuses another checkout's. The Playwright server loads a sign-in only when it starts, from the folder the session started in, so a walk of another checkout loads that checkout's sign-in into the running browser at preflight (#1523). One session can then walk several worktrees, with no new session and no `/mcp` restart; its screenshots and report go in the session's own checkout's `packages/e2e/test-results/`. Details: `docs/LOCAL_DEVELOPMENT.md` → "Worktree stacks".

Three automated and deployed tiers build on it (#489):
- **`E2E Tests`** (`e2e-test.yml`) runs on every branch push. It is **not a required check** until it has a flake record. It boots an ephemeral stack (`packages/e2e/scripts/e2e-stack.sh`: fresh DB, s3mock, an Anthropic stub so no live LLM runs) and walks a freshly provisioned org: login, the core loop (CSV import → records → station → portal) and the owner / admin / member split. Each hidden affordance is checked against its server 403.
- **`verify-login`** is the last job of `deploy-dev.yml` / `deploy-prod.yml`. It signs in to the env just deployed as its QA owner, and goes red (never rolls back) if login breaks — #873's prod login loop is what it would have caught.
- **Deployed agent sessions** go through `playwright-app-dev` / `playwright-prod` in `.mcp.json`, as that env's QA owner, admin or member (`e2e:auth:<env>[:admin|:member]`, switched with `e2e:use <role> --env <env>`).

**Deployed sign-in.** The boundary, conduct and public-artifact rules are in the root `CLAUDE.md` → "Deployed browser sessions".
- **Sign-in:** every deployed tier signs in through the **QA sign-in** (`/login?qa=1`). It renders only in a build that bakes `VITE_AUTH0_QA_CONNECTION`, an Auth0 Database connection with sign-ups disabled, and a normal user's `/login` is unchanged.
- **Runbook:** setup, rotation and incidents are in `docs/E2E_DEPLOYED_QA.runbook.md`.
- **Prod releases:** a prod release that first carries a new vendor-side step needs that step done first (#854).

## Cleaning up with `/maid`

`lint:unused` stops new unused code at the PR (`docs/CI.md` → "Unused code"). The `/maid` skill covers what takes judgment: needless comments, code only tests use, unused assets, stale guidance and duplicates.

- **`/maid`, on a branch:** after implementation, before `/code-review`, so the review reads the smaller diff. It edits only files the branch changed and docs the change made stale, and leaves the edits uncommitted for you to check. It isn't a merge-gate row.
- **`/maid sweep [area]`, on the whole repo:** run by hand; `/release` offers it. It opens one draft PR of at most 400 changed lines and 25 files, skips files other open PRs change, and opens nothing while an earlier sweep PR is open. The PR takes the chore row of the coverage matrix.

Both report what was removed, with evidence, and what was left alone and why. Read the second list: an unused limit or validator can be a missing call.

## After merge

- For a worktree: stop its stack, run `npm run worktree:down` in it, then `git worktree remove <path>` from the main checkout. In the other order, `npm run worktree:down -- <slot>` still clears it.
- `git checkout main && git pull --ff-only origin main`
- `git remote prune origin` to drop tracking refs for deleted remote branches
- Local branches that were squash-merged need `git branch -D` (squash rewrites the SHA, so `-d` refuses)
- Run `git branch -vv` after pruning — anything still listed with a `gone` upstream or `ahead/behind` divergence is intentional kept work; confirm before deleting

## Branch protection on `main`

These are the protection rules `main` should carry. They are settings on the repo, not code in this branch — apply them via **Settings → Branches → Branch protection rules** on GitHub, or through the API. Listing them here so the convention is documented and the rules can be re-applied if the repo is ever recreated.

To read the live rules, or change just the required checks without disturbing the rest:

```bash
gh api repos/EnterpriseBT/portal-ai/branches/main/protection
gh api --method PATCH repos/EnterpriseBT/portal-ai/branches/main/protection/required_status_checks \
  --input - <<< '{"strict": true, "contexts": ["Unit Tests", "Integration Tests", "Static Checks"]}'
```

Use that `required_status_checks` sub-resource, **not** `PUT …/protection`: the latter replaces the entire protection object, so every rule you do not resend is silently dropped. Resend `strict` with the contexts — omitting it would clear "require branches to be up to date", which `deploy-dev`'s skipped test suites depend on.

- **Require a pull request before merging.** Direct pushes to `main` blocked.
- **Require status checks to pass before merging** — currently `Unit Tests`, `Integration Tests`, `Static Checks`. These are **job names** (the `name:` on the job), not workflow filenames: the context GitHub matches is what the job reports as. `Integration Tests` is the summary job over the shards (#857); the `Integration Tests (shard i/N)` contexts are never required, since N varies run to run. Renaming a job silently un-gates it *and* wedges every PR, which then waits forever on a context that never reports. Add new required checks as they're added to CI.
- **Require branches to be up to date before merging.** Prevents merging a PR that hasn't seen the latest `main`.
- **Require linear history.** Matches the squash convention; no merge commits on `main`.
- **Do not allow bypassing the above settings** — applies to administrators too. Force-push and deletion are off by default once protection is enabled.
- **Restrict who can push** is not needed if PR-required is on; everyone goes through PRs.
