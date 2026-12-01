# Split the root CLAUDE.md — Condensed design (#1159)

**Issue:** [EnterpriseBT/portal-ai#1159](https://github.com/EnterpriseBT/portal-ai/issues/1159) · Task · **small / condensed** (discovery + spec + plan + smoke in one doc).

**Why.** The root `CLAUDE.md` is 152,068 bytes, over Claude Code's ~150k memory-file limit, and loads into every session whatever the task. About two thirds of it governs one app or one process. Claude Code loads a nested `CLAUDE.md` only when it works on files under that directory, so per-app rules moved into `apps/web/CLAUDE.md` and `apps/api/CLAUDE.md` stay in force where they apply and nowhere else. Process detail moves to durable `docs/`. Docs-only: no code, config or behaviour changes.

## Current shape

| Piece | Location | Note |
|---|---|---|
| Root memory file | `CLAUDE.md` (152 KB, 30 `##` sections) | no nested `CLAUDE.md` exists under `apps/` or `packages/` |
| Largest sections | Issue → PR Workflow `:702` (27 KB), Key Scripts `:22` (18 KB, mostly CI gating `:40`), Async Job State `:359` (14 KB), API Style Guide `:558` (14 KB), DB Schema Workflow `:478` (12 KB), the ten `(apps/web)` sections (~43 KB) | measured per `##` heading |
| **Parses the root file** | `scripts/check-review-chain.mjs:134–225` (`lint:review-chain`, Unit Tests) | requires `### The merge gate`, the `## Merge gate` PR checklist and `### Coverage by ticket kind` **in root `CLAUDE.md`** |
| Reads the root file | `packages/devops-cli/src/__tests__/deploy-parity.test.ts:535`, `apps/site/src/lib/__tests__/security-controls.test.ts:40` | no-"future prod" check; root-exists check. Both keep passing |
| Durable-docs role-copy scan | `apps/api/src/__tests__/permission-copy.guard.test.ts:132` | scans every unsuffixed `docs/*.md`; none of the text bound for `docs/` matches `ROLE_FRAMED` (the two hits, `:567–568`, go to `apps/api/CLAUDE.md`, which it doesn't scan) |
| Section pointers | skills (`ticket`, `discovery`, `spec`, `plan`, `smoke`, `smoke-walk`, `adversarial-review`, `epic`), ~15 source comments (e.g. `apps/web/src/__tests__/sdk-only-api-calls.test.ts:4`) | cite `CLAUDE.md` → "<section>" by name |

## Decision — where each section lands

Options were (a) `@imports` (rejected by the ticket: imports load at startup), (b) move everything process-related into skills (they load only when invoked, so rules like branch naming would vanish from ordinary sessions), (c) nested per-app files plus durable docs, with the root keeping cross-cutting rules and an index. **Chosen: (c).**

| Destination | Sections (moved word for word) |
|---|---|
| `apps/web/CLAUDE.md` | Release notes notice (the delivery rules from root's Release notes, moved by the trim), Form & Dialog Pattern, Toast Pattern, Accessibility Requirements, API Calls & SDK Helpers, Mutation Cache Invalidation, Action Affordances & Permissions, Async Job State → *Frontend rules*, Workflow Module Pattern, Module Pattern, Routing (incl. Addressable sections), Dialog & Form Test Checklist |
| `apps/api/CLAUDE.md` | API Database Scripts, Async Job State (intro, *Backend rules*, *When you add a new long-running job*), Tool Cost Control, Database Schema Workflow, API Style Guide (incl. Include / Join Convention) |
| `docs/CI.md` (new, durable) | Key Scripts → CI gating: sharded suites, remote caching, supply-chain gate |
| `docs/ISSUE_PR_WORKFLOW.md` (new, durable) | One feature = one branch (detail), Ticket kinds & templates, Condensed path, Enterprise-scale considerations, Filing an issue (board ids), Epic branches, Agent-guided browser sessions, After merge, Branch protection on `main` |
| `packages/core/CLAUDE.md` (added after code review) | A pointer table to the app-file rules that also govern core code (axe tests, theme styling, strict contracts and name limits, the dual-schema model step, `job.model.ts`) |
| Root keeps | Overview, Monorepo, Key Scripts (commands + Formatting enforcement + a 3-line CI summary), naming/file/import/structure conventions, Component File Policy, Domain Model, Authentication, Theming, URLs, CLI contract, Issue → PR essentials (phase table, branch naming, Commits, Pull requests incl. the `## Merge gate` checklist, Release notes (as a Pull requests bullet pointing at `/release`), **The merge gate**, the deployed-browser-session safety rules (QA org boundary, conduct, public artifacts), **Coverage by ticket kind**: required in root by `lint:review-chain`), Keeping Documentation in Sync, Detailed Documentation, and a new **"Where the rules live"** index |

Rules for the move: a section split across files (Async Job State) keeps its heading in both, so a cross-file pointer still names it. Cross-references written as "above"/"below" or `CLAUDE.md` → "X" for a moved section are rewritten to the new file. A durable doc goes in the doc-sync inventory. `CLAUDE.md` gets no `@import`.

## Plan — 2 slices (the ticket requires separate commits)

**Slice 1: verbatim move** (`docs(claude): split root CLAUDE.md into per-app files (#1159)`)
- New: `apps/web/CLAUDE.md`, `apps/api/CLAUDE.md`, `docs/CI.md`, `docs/ISSUE_PR_WORKFLOW.md`. Edit: `CLAUDE.md` (cut + index + pointer stubs).
- Edit pointers only: the skills' `CLAUDE.md` → "<section>" references whose section moved (discovery, plan, epic, ticket) and `apps/web/README.md`'s "Sharded test suites" pointer. Source comments that cite a section by name stay as they are: the root's "Where the rules live" index names every moved section, so they still resolve, and editing them would put `apps/*/src` in a docs change (a release-note entry for a comment).
- Verbatim proof: a throwaway script in the job tmp dir asserts that every non-blank line of the old root appears in exactly one of the five new files, except pointer-rewritten lines, which it lists for review.
- Checks: `npm run lint:review-chain`, `npm run lint:doc-pointers`, the api + web `permission-copy.guard.test.ts` via `npm run test:unit -- --testPathPattern permission-copy`, devops-cli `deploy-parity`, site `security-controls`.

**Slice 2: trim** (`docs(claude): trim narrative from the split CLAUDE.md files (#1159)`)
- Keep each rule and cite its issue, but cut measurements and incident stories (e.g. #433's ms timings, #441/#460 incident detail, #454's minute counts). Aim: root 20–25 KB. After slice 1 it's ~30 KB, mostly doc-sync (9 KB) and the gate essentials.
- Same checks as slice 1.

**Slice 3: review fixes** (`docs(claude): address code review on the CLAUDE.md split (#1159)`): adds `packages/core/CLAUDE.md`, restores the deployed-session safety rules to the root and two rules the trim dropped (the `platform_help` help-block contract, the glossary `withPageRoutes` hazard), and fixes two pointers.

## Smoke (manual, against your dev stack)

1. `wc -c CLAUDE.md apps/*/CLAUDE.md docs/CI.md docs/ISSUE_PR_WORKFLOW.md` → root is 20–25 KB and no file is near 150k.
2. `git show <slice-1 sha> --color-moved=plain` → removed root sections show as moved lines, not rewritten ones (except the listed pointer edits).
3. Start a Claude Code session, open a file under `apps/web/src/`, run `/memory` → `apps/web/CLAUDE.md` is listed; repeat under `apps/api/src/` for `apps/api/CLAUDE.md`. A session that only touches root files lists neither.
4. `grep -n 'above\|below' apps/*/CLAUDE.md docs/CI.md docs/ISSUE_PR_WORKFLOW.md` → every hit refers to its own file.
5. Run `/ticket` or `/discovery` on a scratch ask and confirm the skill's section pointers resolve (open the cited file and find the heading).
6. CI green on the PR, including `lint:review-chain`, `lint:doc-pointers` and both permission-copy guards.

## Out of scope

- Changing any rule or convention. Wording changes are limited to pointers in slice 1 and narrative trims in slice 2.
- Nested files for `packages/*`. Domain Model (`packages/core`, 0.4 KB) stays in root.
- `MEMORY.md` restructuring.
- Moving `lint:review-chain`'s required sections out of root. That would change a guard's contract.
