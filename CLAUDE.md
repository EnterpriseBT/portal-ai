# Portals AI

## Overview

Portals AI is a Turborepo monorepo for displaying dynamic UI content from a Model-Controller-Presenter architecture. It consists of a React frontend, an Express API server, and a shared component/model library.

## Monorepo Structure

| Package | Path | Purpose |
|---------|------|---------|
| `@portalai/web` | `apps/web/` | Vite + React 19 frontend with Auth0, TanStack Router/Query, MUI |
| `@portalai/site` | `apps/site/` | Astro static public marketing site. No auth, no client JS beyond a theme toggle; prices and contact addresses are baked in at build time from `GET /api/public/site-config` |
| `@portalai/api` | `apps/api/` | Express + TypeScript API with Auth0 JWT, Drizzle ORM, PostgreSQL |
| `@portalai/core` | `packages/core/` | Shared UI components, MUI themes, Zod domain models, utilities |
| `@portalai/cli-env` | `packages/cli-env/` | Shared CLI environment-access layer: env registry, AWS-IAM + Auth0 device-flow authorization, `resolveEnvConnection`, and the two ways to run an apps/api script against an env: `runApiScript` (a local spawn with the env's database) and `runApiTask` (an ECS one-off in the env's API task, for a script that also touches its Redis, S3 or Stripe). Node-only — never imported by web/core |
| `@portalai/devops-cli` | `packages/devops-cli/` | `portalops` — infrastructure + business-config operator CLI (DB tunnels/psql/reset/seed, Secrets Manager + SSM config catalog, tier-catalog provisioning via `tier apply`, the encrypted Redis's `cache status`, and `service scale` + `jobs redispatch` for a lossless Redis replacement) over `cli-env`. Replaces `apps/api/scripts/api-cli.sh` |
| `@portalai/admin-cli` | `packages/admin-cli/` | `portalai` — customer-app-data operator CLI (org/user/member/tier management, full org provisioning and deletion, fixtures) over `cli-env`. Manages no infrastructure; its org deletes run as one-offs in the env's API task (#1088) |
| `@portalai/spreadsheet-parsing` | `packages/spreadsheet-parsing/` | Pure workbook layout interpretation (`interpret`) and replay, shared by the API and the region editor |
| `@portalai/e2e` | `packages/e2e/` | Playwright harness: the `E2E Tests` CI specs, the post-deploy `verify-login` check, and agent browser sessions (see `docs/ISSUE_PR_WORKFLOW.md` → "Agent-guided browser sessions") |
| `@portalai/demo-toolpack` | `packages/demo-toolpack/` | A deployable reference custom toolpack (AWS Lambda function URL), used by the demo org |

## Where the rules live

The root file holds what applies everywhere. Area rules live beside the code they govern, and Claude Code loads a nested `CLAUDE.md` only when it works on files under that directory, so read the app's file before changing code there (a core change that ripples into an app included).

| Area | File |
|---|---|
| `apps/web`: Form & Dialog Pattern, Toast Pattern, Accessibility Requirements, API Calls & SDK Helpers, Mutation Cache Invalidation, Action Affordances & Permissions, job-lock UI rules, Workflow and Module patterns, Routing, the Dialog & Form Test Checklist | [`apps/web/CLAUDE.md`](apps/web/CLAUDE.md) |
| `apps/api`: API Database Scripts, Async Job State & Data Locking (backend rules, adding a long-running job), Tool Cost Control, Database Schema Workflow, API Style Guide (incl. Include / Join Convention) | [`apps/api/CLAUDE.md`](apps/api/CLAUDE.md) |
| CI gating: Static Checks, sharded test suites, Turborepo remote caching, the container supply-chain gate | [`docs/CI.md`](docs/CI.md) |
| Issue → PR detail: phase notes, ticket kinds, the condensed path, enterprise-scale considerations, filing an issue (board ids), epic branches, agent-guided browser sessions, after merge, branch protection on `main` | [`docs/ISSUE_PR_WORKFLOW.md`](docs/ISSUE_PR_WORKFLOW.md) |

## Key Scripts

```bash
npm run dev              # Start all dev servers (web :3000, api :3001)
npm run build            # Build all packages
npm run lint / lint:fix   # ESLint across monorepo
npm run format           # Prettier across monorepo
npm run type-check       # TypeScript validation
npm run test             # Jest tests across monorepo
npm run storybook        # Storybook (core :7006, web :7007)
npm run lint:release-notes                         # This branch carries a release note (#1128)
npm run release-notes:compile -- --version vX.Y.Z  # Release-prep: compile the notes into core
```

### Formatting enforcement

Prettier is enforced, not advisory: a husky pre-commit hook (installed by `npm install` via the `prepare` script) runs lint-staged, formatting staged files over the same `src/**` globs the per-package `format` scripts cover, and CI runs `format:check` in the unit-test workflow. `apps/web/src/routeTree.gen.ts` is excluded (the TanStack Router generator owns its formatting — never hand-format it), and markdown (`docs/*.md`, skills) is deliberately unformatted. `--no-verify` is the escape hatch for the hook; CI still catches it.

### CI gating

`build`, `type-check` and `lint` (zero-warning in every package) gate every PR through **Static Checks**, alongside the required **Unit Tests** and **Integration Tests**; a local failure of any of them fails the PR. How the suites are sharded and cached, why they don't re-run on merge, and the deploy-time image gate: [`docs/CI.md`](docs/CI.md).

## File Naming Conventions

| Suffix | Purpose | Example |
|--------|---------|---------|
| `*.component.tsx` | Reusable UI components | `Header.component.tsx` |
| `*.view.tsx` | Page-level view components | `Dashboard.view.tsx` |
| `*.layout.tsx` | Layout wrappers | `Authorized.layout.tsx` |
| `*.stories.tsx` | Storybook stories | `Header.stories.tsx` |
| `*.test.ts(x)` | Jest tests | `Header.component.test.tsx` |
| `*.util.ts` | Utility functions / hooks | `api.util.ts` |
| `*.model.ts` | Zod domain models | `user.model.ts` |
| `*.router.ts` | Express route handlers | `health.router.ts` |
| `*.middleware.ts` | Express middleware | `auth.middleware.ts` |
| `*.table.ts` | Drizzle table definitions | `users.table.ts` |
| `*.repository.ts` | Database repository classes | `users.repository.ts` |

## Naming Conventions

- **Components / Views / Layouts / Interfaces / Types**: `PascalCase` — `LoginForm`, `UserProfile`
- **Functions / Hooks / Variables**: `camelCase` — `useAuthFetch`, `formatDate`
- **Constants**: `UPPER_SNAKE_CASE` — `API_BASE_URL`, `DEFAULT_THEME`
- **API Error Codes**: `<DOMAIN>_<FAILURE>` — `USER_NOT_FOUND`, `PROFILE_MISSING_TOKEN`

## Import Ordering

Organize imports in this order (separated by blank lines):

1. React and React-related libraries
2. Third-party libraries (`@mui`, `@tanstack`, `@auth0`, `zod`, etc.)
3. Monorepo packages (`@portalai/core`)
4. Local components and utilities (relative imports)
5. Types, interfaces, styles, and assets

## Component Structure Pattern

```tsx
// 1. Props interface
interface MyComponentProps {
  title: string;
  onAction?: () => void;
}

// 2. Component with hooks
export const MyComponent: React.FC<MyComponentProps> = ({ title, onAction }) => {
  const data = useCustomHook();

  // 3. Event handlers
  const handleClick = () => onAction?.();

  // 4. JSX
  return (
    <Box>
      <Typography>{title}</Typography>
    </Box>
  );
};
```

## Component File Policy (application-wide)

This rule applies to **every** `*.component.tsx`, `*.view.tsx`, and `*.layout.tsx` file across the monorepo (`apps/web`, `packages/core`, anywhere else React components live). It generalizes — and supersedes — the "container + pure UI" bullet in the Workflow Module Pattern and Module Pattern sections of `apps/web/CLAUDE.md`.

### One or two components per file

- A component file may define and export **at most two** components.
- **Inline helper components are not allowed.** If a JSX fragment is worth naming, it is worth its own file. A new component always goes in a new file.
- **Single-component file:** the component must be a **pure UI component** — it receives all data and callbacks via props and is free of data fetching, routing, context consumption, state machines, effects against external systems, or any other wiring. It renders from its props and nothing else.
- **Local UI state is not wiring.** A UI component may hold the state of its own interaction: field values, `touched`/`errors`, a toggled section, a selection. What disqualifies it is reaching outside itself (fetching, routing, contexts, mutations, external effects). A dialog's form state therefore lives in its `…UI` component, and its container wires the data and mutation.
- **Two-component file:** the second export is allowed **only** when it is the implementation (container) of the pure UI component also exported from the same file. The container wires hooks/state/contexts, then delegates rendering to the UI component. No other pairing (e.g. "UI + another unrelated UI", "UI + small header", "container + container") is permitted.

### Naming

- Pure UI component: `<ComponentName>UI` — props type `<ComponentName>UIProps`.
- Implementation component: `<ComponentName>` — props type `<ComponentName>Props`. Its render method is `<ComponentName>UI {...uiProps} />`.
- The file is named after the implementation: `<ComponentName>.component.tsx`. A file containing only a pure UI component is still named `<ComponentName>.component.tsx` (not `<ComponentName>UI.component.tsx`).

### Testing

- Unit tests render the pure UI component (`<ComponentName>UI`) so they can drive behavior through props and need no SDK, router, or provider mocks.
- Implementation components are exercised through higher-level integration tests (container/workflow/view level) where covering the wiring is genuinely the point.
- Storybook stories also render the pure UI component so stories need no context setup.

## Domain Model Pattern (packages/core)

Models follow a layered schema → class → factory pattern:

1. **Zod schema** — `CoreObjectSchema.extend({...})` defines fields and validation
2. **Model class** — `extends BaseModelClass<T>` with `toJSON()`, `validate()`, `update()`
3. **Model factory** — `extends ModelFactory<T, M>` with `create(createdBy)` method

Reference implementation: `packages/core/src/models/user.model.ts`

## Authentication

- **Frontend**: Auth0 React SDK — `useAuth0()` for login. All authenticated API calls go through the SDK (`sdk.<domain>.<action>()`) built on `useAuthMutation`/`useAuthQuery`; see *API Calls & SDK Helpers (apps/web)* in `apps/web/CLAUDE.md`.
- **Backend**: Auth0 JWT middleware — `Authorization: Bearer <token>` header on all `/api/*` routes
- **Protected routes**: Frontend routes wrapped in `AuthorizedLayout` require authentication

## Theming

Two themes via `@portalai/core`: Brand (default, light) and Brand Dark. Persisted in localStorage under `portalai-theme` (JSON-encoded `"brand"` / `"brand.dark"`). Fonts: **Exo 2** (body), **Fraunces** (headings), **Space Grotesk** (secondary sans), **Space Mono** (monospace) — shipped as WOFF2 with TTF fallbacks (`packages/core` `build:fonts`).

**A filled star always means a favorite, and it's always the brand yellow** (`palette.favorite`, held at 3:1 in both themes). Core's `Icon` renders `IconName.Star` in that colour by default, so a star needs no colour of its own; the unstarred outline (`StarBorder`) stays neutral. Don't use a star for anything else (Settings' subscription tier uses `Layers`).

`apps/site` consumes the same two theme JSONs through a build-time bridge (`scripts/generate-tokens.mjs` → CSS custom properties) rather than MUI, and honours the same localStorage key — so a visitor's choice survives the trip between the marketing site and the app. A palette change in `@portalai/core` reaches the site on its next build; there is no second copy of the brand.

## Environment URLs

| Service | URL |
|---------|-----|
| Web App | http://localhost:3000 |
| Marketing Site | http://localhost:3002 |
| API Server | http://localhost:3001 |
| Swagger Docs | http://localhost:3001/api/docs |
| Core Storybook | http://localhost:7006 |
| Web Storybook | http://localhost:7007 |

## Operating the Portal CLIs (`portalops` / `portalai`)

The native operator CLIs are **agent-operable by contract**. Full command runbooks live in [`packages/devops-cli/COMMANDS.md`](packages/devops-cli/COMMANDS.md) (`portalops` — infra/DB/config/tiers) and [`packages/admin-cli/COMMANDS.md`](packages/admin-cli/COMMANDS.md) (`portalai` — org/user/member/tier app-data); this section is the contract an agent needs before reaching for them.

- **`--env <name>` is required on every command** (no default) — `local` · `app-dev` · `prod`. `--json` on every command for machine-readable output; the human banner goes to **stderr**, the payload/`{"error":{code,message}}` envelope to **stdout** (parse stdout only).
- **Exit codes are the contract** (`packages/cli-env/src/errors.ts`): `0` success · `2` usage · `3` env-not-configured · `4` env-not-authorized · `5` confirmation-required · `6` destructive-blocked · `7` infra-error · `8` not-found · `9` conflict (`portalai` throughout; `portalops` for `tier`). Branch on the code, not on stderr text.
- **Guards are server-enforced, not prompted** (`packages/cli-env/src/guard.ts`, keyed on env `kind`): `local` unrestricted; `app-dev` (staging) mutations require **`--yes`**; `prod` destructive ops are **blocked outright** and non-destructive mutations require **`--yes --confirm-prod`**. This is real enforcement in the CLI — distinct from the vendor CLIs (`aws`/`stripe`/`auth0`), whose mutation safety rests on a read-scoped credential (see `docs/CLI_OPERATIONS_CHARTER.md` → guard convention).
- **Auth:** `cli-env` — AWS-IAM for infra/DB, Auth0 **device-flow** for the app API (`portalai login`; token cached `~/.portalai/credentials.json`, transparent refresh). For `--env local`, DB-touching ops read `DATABASE_URL` (and `AUTH0_*` for `login`) from the CLI's **own package `.env`** — `packages/admin-cli/.env` / `packages/devops-cli/.env`, git-ignored, auto-loaded for local only (#632); copy from the committed `.env.example`. An explicit shell export still wins; app-dev/prod ignore the file and resolve from AWS.
- **Audit:** every *mutating* op appends a best-effort JSONL line to `~/.portalai/audit.log` (`{ts,env,operator,command,args}`). The log is **write-only** by design — there is no query command (centralized audit is #179; AWS-side is CloudTrail).
- **`.claude` allowlist** covers only **read** invocations (e.g. `portalai org list`, `portalops vars describe`); mutations stay prompt-gated *and* `--yes`-guarded. Reads that can expose secrets (`vars get`, `vars list --unmask`) or run arbitrary SQL (`db psql`) are deliberately **not** allowlisted.

The full op→CLI index, coverage, and overlap rules are in [`docs/CLI_OPERATIONS_CHARTER.md`](docs/CLI_OPERATIONS_CHARTER.md).

## Issue → PR Workflow

Issues and PRs live on `EnterpriseBT/portal-ai`; use `gh` for all ticket/PR work.

### One feature = one branch = one PR

Every non-trivial change lives on **one branch** with **one PR**. The artifacts — discovery doc, spec doc, plan doc, implementation, and the review-chain gate (code-review, security, smoke, adversarial) — land as separate commits (and PR-confirmed gates) on that branch as the work progresses. The PR is opened early (often as draft) and grows commit-by-commit; reviewers track progress at the commit level, not across multiple PRs.

| Artifact / phase | What lands | When it's needed |
|---|---|---|
| 1. Ticket | GitHub issue with a PRD (feature) or repro + impact (bug). Issue Type set; sizing recorded; project board card in `Todo`. | Always for non-trivial work |
| 2. Discovery | `docs/<SLUG>.discovery.md` — survey + design space + decisions. | Anything that touches more than one package, introduces a new pattern, or changes a contract |
| 3. Spec + plan | `docs/<SLUG>.spec.md` (contract) and `docs/<SLUG>.plan.md` (phased TDD slices). | Same threshold as discovery — when discovery is warranted, spec + plan follow |
| 4. Implementation | Code + tests, one commit per testable slice from the plan. | Always |
| 5. Code review | `/code-review` over the branch diff — findings via the skill's **native output** (inline PR comments / applied fixes); confirmed on the PR. | Per the coverage matrix (see "The merge gate") |
| 6. Security review | `/security-review` over the branch diff — findings via **native output**; confirmed on the PR. | Per the coverage matrix |
| 7. Smoke | `docs/<SLUG>.smoke.md` — acceptance walkthrough mapped from the spec's criteria; automatable steps agent-walked via `/smoke-walk`, the rest manual (see "The merge gate"). | After implementation, before merge. Condensed tickets embed it in the single doc |
| 8. Adversarial | `docs/<SLUG>.adversarial.md` — edge-case / misuse probes; automatable probes walked via `/smoke-walk`, the rest manual. | After smoke, before merge (per the coverage matrix) |

Each phase has a skill that executes it deterministically: `/ticket` → `/discovery` → `/spec` → `/plan` → implementation → `/code-review` → `/security-review` → `/smoke` → `/adversarial-review` (`/code-review` and `/security-review` are Claude Code built-ins; `/smoke-walk` walks both the smoke and adversarial checklists), with `/epic` coordinating multi-ticket parents and `/release` cutting a prod release (it compiles the users' release notes first, #1128). **Implementation only starts after discovery/spec/plan are reviewed and confirmed** — the skills draft, the user confirms, then code lands.

Branch naming follows the work, not the artifact, and carries the ticket number for at-a-glance readability: `<type>/<issue-number>-<slug>` — `feat/123-some-feature` for new functionality, `fix/789-some-bugfix` for bug fixes, `chore/<n>-<slug>` / `docs/<n>-<slug>` / `test/<n>-<slug>` for everything else. The number is bare — no `#`, no brackets (brackets are a glob to the shell). The discovery/spec/plan commits live on this same branch — there is **no** `docs/<n>-<slug>-discovery` or `docs/<n>-<slug>-spec` interim branch.

The process detail (the notes on phase artifacts, ticket kinds and templates, the condensed path, the enterprise-scale lens, filing an issue and the board ids, epic branches, agent-guided browser sessions, after merge, branch protection on `main`) is in [`docs/ISSUE_PR_WORKFLOW.md`](docs/ISSUE_PR_WORKFLOW.md).

### Branching

- Branch off `main`, naming the branch `<type>/<issue-number>-<slug>` (bare number, no `#` or brackets): `fix/789-some-bugfix` for bug fixes, `feat/123-some-feature` for new functionality; use `chore/`, `docs/`, `test/` prefixes for other types.
- **Exception:** children of an open epic branch off — and PR back into — `epic/<slug>`, not `main`. See `docs/ISSUE_PR_WORKFLOW.md` → "Epic branches".

### Commits

- Conventional format: `type(scope): subject`
- Types: `feat`, `fix`, `test`, `docs`, `refactor`, `chore`
- Scopes: `web`, `api`, `core`, `db`, `smoke`. Comma-separate for cross-cutting changes — e.g. `fix(web,api): …`
- Reference the issue in the subject when there is one: `fix(web): swap interpret loader in (#63)`

### Pull requests

- **Merge style**: squash (matches existing history). The repo allows merge / rebase / squash but squash is the convention. Exception: the final epic → `main` PR is rebase-preferred (see `docs/ISSUE_PR_WORKFLOW.md` → "Epic branches").
- **Title**: short imperative, mirrors the lead commit.
- **Body**: two sections — `## Summary` (1–3 bullets) and `## Test plan`. The `## Test plan` carries the **merge-gate checklist** (see "The merge gate"), each row human-confirmed:
  ```
  ## Merge gate
  - [ ] CI green
  - [ ] code-review confirmed (or waived: <reason>)
  - [ ] security confirmed (or waived: <reason>)
  - [ ] smoke confirmed
  - [ ] adversarial confirmed (or waived: <reason>)
  ```
  Reference the originating issue with `Closes #N` so it auto-closes on merge.
- `deleteBranchOnMerge` is **off** on the repo — always pass `--delete-branch` to `gh pr merge` so the remote branch is removed.
- **Every PR that changes shipped source carries a release note (#1128).** It adds `release-notes/unreleased/<issue>-<slug>.md` with `kind: feature | update | fix` and a sentence in the user's terms, or `kind: none` when nothing changes for users. `lint:release-notes` (in `Unit Tests`) fails a branch whose non-test source under `apps/web/src`, `apps/api/src`, `packages/core/src` or `packages/spreadsheet-parsing/src` changed without one, and an entry naming an issue number, a path, a URL or a role. The format and the copy rules are in `release-notes/unreleased/README.md`.

### Release notes (#1128)

Users read what changed under **Help → Version history**, and the update banner tells each signed-in user once per release that a version has new notes.

- **Per PR:** the entry above. It's part of the change and reviewed in its diff.
- **Per release: `/release [vX.Y.Z]`** (`.claude/skills/release/SKILL.md`) runs the whole procedure, and an agent asked to cut, tag or ship a release uses it. Before tagging, a **release-prep PR** runs `npm run release-notes:compile -- --version vX.Y.Z`. That writes the version's record into `packages/core/src/content/release-notes.data.ts` (generated, never hand-edited) and deletes the entries. Edit the copy in that PR, merge it, then tag. A note that merges after the prep PR but before the tag goes in with `--amend` (same version, never a tagged one). A release whose entries are all `none` gets no record and no notice. `deploy-prod`'s `release-notes-preflight` job refuses a tag whose tree still holds user-visible entries, or whose compiled notes are for a newer version than the tag. Runbook: `docs/PROD_DEPLOY.runbook.md`.
- **Bundled, not served:** the records ship in the web bundle and the API image from one commit, so a residency install shows notes up to its own version and calls nothing.
- **Seen once:** `users.release_notes_seen_version` only rises (`UsersRepository.raiseReleaseNotesSeen`). The notice reads it through `GET /api/profile/release-notes`, a DB-only read, never `GET /api/profile`, which calls Auth0's rate-limited `/userinfo` on every request. With no mark, the user's `created` date stands in, so a new user isn't shown releases from before they joined. The banner's arrival lives in the root route, which never remounts.

### The merge gate

A PR merges only when **all** hold: CI is green, **and** the human has confirmed each *required* review-chain phase — **code-review**, **security**, **smoke**, and **adversarial**. `/code-review` and `/security-review` (Claude Code built-ins) run over the branch diff and surface findings via their **native output** (no phase doc); `/smoke` and `/adversarial-review` scaffold `.md` checklists (`docs/<SLUG>.smoke.md` — acceptance; `docs/<SLUG>.adversarial.md` — edge-case / misuse probes) with every box unchecked, tagging each step *agent-walkable*, *manual-only* (`— manual`), or *backend* (`— backend`). **Automatable steps are walked by the agent in a real browser via `/smoke-walk`** (Playwright MCP against the running dev stack, reusing the `@portalai/e2e` auth fixture + seeded org), which produces a per-step **evidence report** — screenshots + observed values, each step marked `verified` / `mismatch` / `could-not-automate`; the same engine walks both the smoke and adversarial checklists. The **human reviews that evidence and confirms**; **manual-only** steps (third-party redirects, payment flows, real vendor accounts, visual judgment) stay a human walk against their own stack. Findings in any phase are **fixed in-PR or waived-with-reason** on the PR's `## Merge gate` checklist; an unresolved, unwaived finding blocks merge. Checking boxes and confirming the merge remain the human's act — the agent produces evidence, it **never checks a box and never merges on the user's behalf** (a false `verified`, like a pre-checked box, forges the gate). Which phases are required is set by the **coverage matrix** below. Bugs found during a walk go through the smoke/adversarial doc's bug-filing template, not ad-hoc fixes.

### Coverage by ticket kind

Which review-chain phases are *required* scales by ticket kind and sizing — heavier for cross-cutting features, proportionate for small work:

| Ticket kind | code-review | security | smoke | adversarial |
|---|---|---|---|---|
| Feature (full) | required | required | required | required |
| Bug (full) | required | required¹ | required | required |
| Condensed (feature/bug) | required | required¹ / else waivable | required (embedded `## Smoke`) | waivable-with-reason |
| Chore / docs / test | required | waivable-with-reason | waivable-with-reason | waivable-with-reason |
| Docs-only PR (any kind)² | waivable-with-reason | waivable-with-reason | per its row above | waivable-with-reason |
| Trivial (no docs at all) | — | — | — | — |

¹ **`security` is required whenever the change touches auth, data access, multi-tenancy, secrets, or external egress** — waivable-with-reason otherwise. Epic **children run the full chain independently** on their own branch before merging to `epic/<slug>` (see `docs/ISSUE_PR_WORKFLOW.md` → "Epic branches"), never deferred to close-out. A waiver is a **recorded reason** in the PR's `## Merge gate` checklist, never a silent skip.

² **A docs-only PR** changes only markdown (`*.md`), with no code, config, workflow or skill file. It needs no code review: the agent doesn't run one and writes the waiver ("docs-only change") on the code-review row, and the user can still ask for a review. Smoke still follows the ticket's own row, because a doc that records a walk or a decision is only as true as that walk. A PR that also touches anything else follows its ticket's row in full.

## Keeping Documentation in Sync with Capabilities

**Every feature or bugfix carries a standing check: is any documentation — user-facing *or* developer-facing — now out of sync with the application's actual capabilities?** A change anywhere (a renamed step, a changed validation rule, a new field, altered example output, a new script, a changed convention) can invalidate docs that describe the old behavior. Update every affected surface **in the same PR**. Stale docs are a **bug in this PR**, not a follow-up — wrong instructions to the *user* (user-facing copy) and wrong instructions to the *next contributor* (developer-facing docs) are equally bugs. Tools/toolpacks are one category below, not the framing.

### Documentation surfaces (the inventory)

**Structured user-facing Help** (surfaced in `apps/web/src/views/Help.view.tsx`)
- `packages/core/src/content/glossary.util.ts` — term definitions, examples, related terms. **Shared with the public marketing site** (#311), so a change here is user-facing in two places. In-app routes are NOT here: `apps/web/src/utils/glossary-routes.util.ts` re-attaches them via `withPageRoutes`, and a term renamed in core without updating that map silently loses its Help link (a test catches it).
- `packages/core/src/content/faq.util.ts` — Q&A pairs. Also rendered as `FAQPage` JSON-LD on the marketing site.
- `packages/core/src/content/troubleshooting.util.ts` (#1049) — symptom / cause / fix entries for when something goes wrong, on Help's Troubleshooting tab. **In-app only**: the marketing site doesn't render them. Name the permission a refusal needs, never a role.
- **Help search** (`packages/core/src/content/help-search.util.ts`, #1049) ranks all three for both Help's search box and the `platform_help` tool, so an entry is findable by the words people use. A phrasing that misses gets an `aliases` entry (a content edit), and the findability tests (`help-findability.test.ts`: every entry first for its own title, the paraphrase set in the top 3) prove it. A new entry is covered automatically.
- `apps/web/src/utils/getting-started.util.ts` — onboarding steps + CTAs
- `release-notes/unreleased/*.md` (#1128) — this PR's user-facing release note, compiled at release into Help's Version history tab. Same copy rules as the rest of Help: the user's words, no internal detail, no role names

**Customer-facing marketing site** (`apps/site`)
- `src/pages/*.astro` and `src/lib/use-cases.ts` — what the product does, plans, terms and privacy. A claim here is a public promise: say what ships, never a roadmap item. The `/security/` page's claims carry code evidence checked by `security-controls.test.ts`; pricing reads the public site-config snapshot

**Agent / tool contract** (three places that drift independently)
- `apps/api/src/tools/<tool>.tool.ts` — the `description` field on the `Tool` subclass (the agent-facing contract). For pack tools, keep the **hand-authored mirror** in `packages/core/src/registries/builtin-toolpacks.ts` in sync (else the modal + `tools.service.ts` disagree); system tools (`current_time`, `station_context`) live only in the tool file — nothing to mirror. `platform_help` is the `help` pack's tool since #1050 (every tier is entitled to it through `ALWAYS_ENTITLED_PACKS`), so it is mirrored like any pack tool. Since #1049 its result renders as a `help` block quoting the matched entries verbatim (`resultKind: "help"`, built server-side; custom tools can't declare it), so the agent frames the block rather than restating it. `builtin-toolpack-schema-parity.test.ts` (api) fails CI when a mirror's `parameterSchema` names different fields or `required` keys than the tool's Zod schema (#615); descriptions may still summarise, so wording stays your check.
- `apps/api/src/prompts/system.prompt.ts` — agent guidance (which tool to reach for, how to read a result, workflow ordering). Prefer making a tool's **output** unambiguous over prose alone — an LLM can misread guidance; it can't misread a field it must echo.

**In-workflow examples, helper text & sample references**
- `apps/web/src/workflows/FileUploadConnector/SampleFiles.component.tsx` — sample CSV/XLSX + descriptions
- `apps/web/src/workflows/RestApiConnector/TransformEditor.component.tsx` — `EXAMPLE_TRANSFORM`
- `apps/web/src/components/RegisterToolpackDialog.component.tsx` — webhook code examples (TS/Python/C#) + `AUTH_HEADER_BOILERPLATES`
- placeholder / `helperText` copy across the RestApi / FileUpload / GoogleSheets / MicrosoftExcel workflows
- validation messages in `apps/web/src/utils/record-field-serialization.util.ts`

**Developer-facing docs**
- `README.md` (root), `apps/web/README.md`, `apps/api/README.md`, `packages/core/README.md`, `packages/spreadsheet-parsing/README.md`
- The **durable** (unsuffixed) `docs/` set — `CI.md`, `ISSUE_PR_WORKFLOW.md`, `CLI_OPERATIONS_CHARTER.md`, `LOCAL_DEVELOPMENT.md`, the `*.runbook.md` files, the vendor CLI ops guides. Phase docs (`.discovery`/`.spec`/`.plan`/`.smoke`/`.adversarial`/`.condensed`) are **not** on this list: they describe a decision at a point in time and get swept, so they are never updated to match later behavior
- `docs/CUSTOM_TOOLPACK_INTEGRATION.md` — the custom-tool author contract
- `deploy/helm/portalai/README.md` + `values.yaml` — the residency install contract a customer follows (an example value that the boot guard refuses breaks an install)
- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (#800): the WCAG 2.2 A/AA Accessibility Conformance Report (VPAT WCAG edition) buyers receive, with `docs/A11Y_AUDIT.md` as its evidence log. Each Partially Supports row names an open issue; when that issue closes, the row moves in the same PR
- `docs/DEPLOYMENT_SECURITY_REVIEW.md` (#582) — the residency review-record template + SaaS baseline. Its **egress and subprocessor sections are code-derived** (the third-party-calling tools + their egress env vars), so a change to what the app sends off-box drifts it. Keep it in sync — see the table row below
- `CLAUDE.md` itself (the root and the nested `apps/web/CLAUDE.md` and `apps/api/CLAUDE.md`), when a change alters a documented convention

### What changed → what to check

| You changed… | Re-check… |
|---|---|
| a new/renamed domain concept | `glossary.util.ts` + `faq.util.ts` (+ `troubleshooting.util.ts` if it changes what goes wrong or how to fix it) |
| a user-visible error, refusal or failure mode | `troubleshooting.util.ts` — the symptom as the user sees it, its cause and fix |
| a workflow step, its inputs, or its order | that workflow's `helperText`/placeholder copy + `getting-started.util.ts` |
| an example's output, sample data, or boilerplate | the example/sample components (`SampleFiles`, `TransformEditor` `EXAMPLE_TRANSFORM`, `RegisterToolpackDialog`) |
| a validation rule or its message | `record-field-serialization.util.ts` (+ the field's `helperText`) |
| a tool (capability/input/semantics) | the three tool surfaces above (`.tool.ts` + `builtin-toolpacks.ts` mirror + `system.prompt.ts`) |
| the custom-tool wire/capability contract | `CUSTOM_TOOLPACK_INTEGRATION.md` + `RegisterToolpackDialog` |
| an **egress vector** — a tool that makes a third-party network call, its egress env var (`ANTHROPIC_BASE_URL`/`TAVILY_API_KEY`/`GEOCODING_API_KEY`/a new one), or a subprocessor/telemetry behavior | `docs/DEPLOYMENT_SECURITY_REVIEW.md` (egress §1 + subprocessor §2 + telemetry §3, and the SaaS baseline), and `SUBPROCESSORS` in `packages/core/src/content/subprocessors.util.ts` — the public list the marketing site's `/security/` and privacy pages render (#613). `subprocessor-egress-parity.test.ts` (api) fails CI until every env var the API reads is classified as a subprocessor or internal, and `subprocessor-browser-egress.guard.test.ts` (web) does the same for every external host and `VITE_*` var the browser app uses (map tiles, Google's picker, Auth0), so a new one forces the question |
| a new page or route, a new interactive pattern, a change to keyboard/focus/announcement behavior, a new third-party hosted step, a change to the accessibility checks, or a fix to an issue an ACR row cites | `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`: the affected criteria rows, its evaluation methods and its report date; walk the change against `docs/A11Y_AUDIT.md`'s scripts where a row's evidence is a walk |
| anything a user can see change: a feature, a behaviour, a fix | this PR's `release-notes/unreleased/` entry (`kind: none` only when nothing changes for users) |
| a convention, script, or setup step | the relevant `README.md` / `docs/*.md` / `CLAUDE.md` |

The pinning tests (`builtin-toolpacks.test.ts`, `builtin-toolpack-schema-parity.test.ts`, `system.prompt.test.ts`, `glossary.util.test.ts`, `faq.util.test.ts`) and the permission-copy guards (which also scan the durable `docs/`) catch some drift — but not semantic drift or most prose. The check is yours, not the test suite's.

## Detailed Documentation

Each package has its own README with deeper documentation:
- `apps/web/README.md` — routing, auth flow, theming, testing, storybook
- `apps/api/README.md` — DB schema workflow, repositories, transactions, API style guide
- `packages/core/README.md` — model architecture, component library, theme system
