# Portals AI

## Overview

Portals AI is a Turborepo monorepo for displaying dynamic UI content from a Model-Controller-Presenter architecture. It consists of a React frontend, an Express API server, and a shared component/model library.

## Monorepo Structure

| Package | Path | Purpose |
|---------|------|---------|
| `@portalai/web` | `apps/web/` | Vite + React 19 frontend with Auth0, TanStack Router/Query, MUI |
| `@portalai/site` | `apps/site/` | Astro static marketing site: no auth, no client JS beyond a theme toggle; prices and contact addresses baked in at build from `GET /api/public/site-config` |
| `@portalai/api` | `apps/api/` | Express + TypeScript API with Auth0 JWT, Drizzle ORM, PostgreSQL |
| `@portalai/core` | `packages/core/` | Shared UI components, MUI themes, Zod domain models, utilities |
| `@portalai/cli-env` | `packages/cli-env/` | Shared CLI env-access layer: env registry, AWS-IAM + Auth0 device-flow auth, `resolveEnvConnection`, and `runApiScript` (local spawn against the env's DB) / `runApiTask` (ECS one-off in the env's API task, when the script also touches Redis, S3 or Stripe). Node-only, never imported by web/core |
| `@portalai/devops-cli` | `packages/devops-cli/` | `portalops`: infra + business-config operator CLI (DB tunnels/psql/reset/seed, Secrets Manager + SSM config, `tier apply`, `cache status`, `service scale` + `jobs redispatch` for a lossless Redis replacement) over `cli-env` |
| `@portalai/admin-cli` | `packages/admin-cli/` | `portalai`: customer-app-data operator CLI (org/user/member/tier management, org provisioning and deletion, fixtures) over `cli-env`. No infrastructure; org deletes run as ECS one-offs (#1088) |
| `@portalai/spreadsheet-parsing` | `packages/spreadsheet-parsing/` | Pure workbook layout interpretation (`interpret`) and replay, shared by the API and the region editor |
| `@portalai/e2e` | `packages/e2e/` | Playwright harness: the `E2E Tests` CI specs, the post-deploy `verify-login` check, and agent browser sessions (`docs/ISSUE_PR_WORKFLOW.md`) |
| `@portalai/demo-toolpack` | `packages/demo-toolpack/` | A deployable reference custom toolpack (AWS Lambda function URL), used by the demo org |

## Where the rules live

This file holds what applies everywhere. A nested `CLAUDE.md` loads only when Claude Code works on files under its directory, so read the app's file before changing code there, a core change that ripples into it included.

| File | Holds |
|---|---|
| [`apps/web/CLAUDE.md`](apps/web/CLAUDE.md) | Form & Dialog Pattern, Toast Pattern, Accessibility Requirements, API Calls & SDK Helpers, Mutation Cache Invalidation, Action Affordances & Permissions, job-lock UI rules, Workflow and Module patterns, Routing, Dialog & Form Test Checklist, release notes notice |
| [`apps/api/CLAUDE.md`](apps/api/CLAUDE.md) | API Database Scripts, Async Job State & Data Locking, Tool Cost Control, Agent Prompt Prefix, Database Schema Workflow, API Style Guide (incl. Include / Join Convention) |
| [`docs/CI.md`](docs/CI.md) | CI gating: Static Checks, sharded suites, remote caching, the image supply-chain gate |
| [`docs/ISSUE_PR_WORKFLOW.md`](docs/ISSUE_PR_WORKFLOW.md) | Issue → PR detail: ticket kinds, condensed path, enterprise-scale lens, filing issues, epic branches, agent browser sessions, branch protection |
| [`packages/core/CLAUDE.md`](packages/core/CLAUDE.md) | Pointers to the rules in the app files that also govern core code |
| `apps/web`, `apps/api`, `packages/core` `README.md`s | Deeper package documentation |

## Key Scripts

```bash
npm run dev              # Start all dev servers (web :3000, api :3001)
npm run dev:agent        # The same, teeing all output to /tmp/portalai-dev.log (agent smoke walks read it)
npm run worktree:up      # In a git worktree: give it its own stack; also :status, :check, :down (docs/LOCAL_DEVELOPMENT.md)
npm run build            # Build all packages
npm run lint / lint:fix   # ESLint across monorepo
npm run format           # Prettier across monorepo
npm run type-check       # TypeScript validation
npm run test             # Jest tests across monorepo
npm run storybook        # Storybook (core :7006, web :7007)
npm run lint:release-notes                         # This branch carries a release note (#1128)
npm run lint:unused                                # No new unused files, exports or dependencies (#1451); needs a build
npm run regression-proof                           # A bug fix's new tests run against the pre-fix source (/smoke records it, #1478)
npm run release-notes:compile -- --version vX.Y.Z  # Release-prep: compile the notes into core
```

### Formatting enforcement

Prettier is enforced: a husky pre-commit hook (installed by `npm install`) runs lint-staged over the per-package `format` globs, and CI runs `format:check`. `apps/web/src/routeTree.gen.ts` is excluded (its generator owns the formatting; never hand-format it), and markdown is deliberately unformatted. `--no-verify` skips the hook; CI still catches it.

### CI gating

`build`, `type-check`, `lint` (zero-warning in every package), the web bundle budget (`lint:web-bundle`, #1131) and unused code (`lint:unused`, #1451) gate every PR through **Static Checks**, alongside the required **Unit Tests** and **Integration Tests**; a local failure of any of them fails the PR. How the suites are sharded and cached, why they don't re-run on merge, and the deploy-time image gate: [`docs/CI.md`](docs/CI.md).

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

## Unused Code

Remove code when its last use goes; `lint:unused` fails a PR that adds an unused file, export or dependency. To keep an unused export on purpose, put `/** @keep <reason> */` on it. `.knip-suppressions.json` only shrinks. Details: [`docs/CI.md`](docs/CI.md) → "Unused code".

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

Applies to **every** `*.component.tsx`, `*.view.tsx` and `*.layout.tsx` in the monorepo (`apps/web`, `packages/core`, anywhere React components live), and supersedes the "container + pure UI" bullet in `apps/web/CLAUDE.md`'s Workflow and Module patterns.

### One or two components per file

- A component file may define and export **at most two** components.
- **Inline helper components are not allowed.** If a JSX fragment is worth naming, it is worth its own file. A new component always goes in a new file.
- **Single-component file:** the component is **pure UI**: all data and callbacks come through props, with no fetching, routing, contexts, state machines, external effects or other wiring.
- **Local UI state is not wiring.** A UI component may hold its own interaction state (field values, `touched`/`errors`, a toggle, a selection); reaching outside itself is what disqualifies it. A dialog's form state lives in its `…UI` component, and its container wires the data and mutation.
- **Two-component file:** the second export is allowed **only** as the container of the pure UI component in the same file: it wires hooks/state/contexts and renders the UI component. No other pairing (UI + unrelated UI, UI + header, container + container).

### Naming

- Pure UI component: `<ComponentName>UI` — props type `<ComponentName>UIProps`.
- Implementation component: `<ComponentName>` — props type `<ComponentName>Props`. Its render method is `<ComponentName>UI {...uiProps} />`.
- The file is named after the implementation: `<ComponentName>.component.tsx`. A file containing only a pure UI component is still named `<ComponentName>.component.tsx` (not `<ComponentName>UI.component.tsx`).

### Testing

- Unit tests render the pure UI component (`<ComponentName>UI`) so they can drive behavior through props and need no SDK, router, or provider mocks.
- Implementation components are covered by higher-level (container/workflow/view) integration tests, where the wiring is the point.
- Storybook stories render the pure UI component too, so they need no context setup.

## Domain Model Pattern (packages/core)

Models follow a layered schema → class → factory pattern:

1. **Zod schema** — `CoreObjectSchema.extend({...})` defines fields and validation
2. **Model class** — `extends BaseModelClass<T>` with `toJSON()`, `validate()`, `update()`
3. **Model factory** — `extends ModelFactory<T, M>` with `create(createdBy)` method

Reference implementation: `packages/core/src/models/user.model.ts`

## Authentication

- **Frontend**: `useAuth()` (`apps/web/src/providers/Auth.provider.tsx`) over whichever provider the runtime config selects, Auth0 or a residency install's OIDC issuer (#607). No component imports a vendor auth SDK. All authenticated API calls go through the SDK (`sdk.<domain>.<action>()`) built on `useAuthMutation`/`useAuthQuery`; see *API Calls & SDK Helpers (apps/web)* in `apps/web/CLAUDE.md`.
- **Backend**: Auth0 JWT middleware — `Authorization: Bearer <token>` header on all `/api/*` routes
- **Protected routes**: Frontend routes wrapped in `AuthorizedLayout` require authentication

## Theming

Two themes via `@portalai/core`: Brand (default, light) and Brand Dark. Persisted in localStorage under `portalai-theme` (JSON-encoded `"brand"` / `"brand.dark"`). Fonts: **Exo 2** (body), **Fraunces** (headings), **Space Grotesk** (secondary sans), **Space Mono** (monospace) — shipped as WOFF2 with TTF fallbacks (`packages/core` `build:fonts`).

**A filled star always means a favorite, and it's always the brand yellow** (`palette.favorite`, held at 3:1 in both themes). Core's `Icon` renders `IconName.Star` in that colour by default; the unstarred `StarBorder` stays neutral. Don't use a star for anything else.

`apps/site` reads the same theme JSONs through a build-time bridge (`scripts/generate-tokens.mjs` → CSS custom properties) and the same localStorage key, so there is no second copy of the brand and a visitor's choice carries between site and app.

## Environment URLs

| Service | URL |
|---------|-----|
| Web App | http://localhost:3000 |
| Marketing Site | http://localhost:3002 |
| API Server | http://localhost:3001 |
| Swagger Docs | http://localhost:3001/api/docs |
| Core Storybook | http://localhost:7006 |
| Web Storybook | http://localhost:7007 |

A worktree's stack adds 10 × its slot to each port: slot 1 serves web on 3010 and the API on 3011.

## Operating the Portal CLIs (`portalops` / `portalai`)

The operator CLIs are **agent-operable by contract**. Runbooks: [`packages/devops-cli/COMMANDS.md`](packages/devops-cli/COMMANDS.md) (`portalops`) and [`packages/admin-cli/COMMANDS.md`](packages/admin-cli/COMMANDS.md) (`portalai`). The contract:

- **`--env <name>` is required on every command** (no default) — `local` · `app-dev` · `prod`. `--json` on every command for machine-readable output; the human banner goes to **stderr**, the payload/`{"error":{code,message}}` envelope to **stdout** (parse stdout only).
- **Exit codes are the contract** (`packages/cli-env/src/errors.ts`): `0` success · `2` usage · `3` env-not-configured · `4` env-not-authorized · `5` confirmation-required · `6` destructive-blocked · `7` infra-error · `8` not-found · `9` conflict (`portalai` throughout; `portalops` for `tier`, and for a database rule violation from any command: `DB_*` codes, #1255). Branch on the code, not on stderr text.
- **Guards are server-enforced, not prompted** (`packages/cli-env/src/guard.ts`, keyed on env `kind`): `local` unrestricted; `app-dev` (staging) mutations require **`--yes`**; `prod` destructive ops are **blocked outright** and non-destructive mutations require **`--yes --confirm-prod`**. The vendor CLIs (`aws`/`stripe`/`auth0`) have no such guard; their safety is a read-scoped credential (`docs/CLI_OPERATIONS_CHARTER.md`).
- **Auth:** AWS-IAM for infra/DB, Auth0 **device-flow** for the app API (`portalai login`, cached in `~/.portalai/credentials.json`). For `--env local`, DB ops read `DATABASE_URL` (and `AUTH0_*`) from the CLI's own git-ignored package `.env` (copy `.env.example`, #632); a shell export wins, and app-dev/prod resolve from AWS.
- **Audit:** every *mutating* op appends a best-effort JSONL line to `~/.portalai/audit.log`. It is write-only by design (centralized audit is #179).
- **`.claude` allowlist** covers only **reads** (`portalai org list`, `portalops vars describe`); mutations stay prompt-gated *and* `--yes`-guarded. Reads that expose secrets (`vars get`, `vars list --unmask`) or run arbitrary SQL (`db psql`) are deliberately **not** allowlisted.

The op→CLI index and overlap rules: [`docs/CLI_OPERATIONS_CHARTER.md`](docs/CLI_OPERATIONS_CHARTER.md).

## Issue → PR Workflow

Issues and PRs live on `EnterpriseBT/portal-ai`; use `gh` for all ticket/PR work.

### One feature = one branch = one PR

Every non-trivial change lives on **one branch** with **one PR**, opened early (often as draft). Each artifact below lands as its own commit, or as a gate confirmed on the PR.

| Artifact / phase | What lands | When it's needed |
|---|---|---|
| 1. Ticket | Issue with a PRD (feature) or repro + impact (bug); Issue Type and sizing set; board card in `Todo` | Always for non-trivial work |
| 2. Discovery | `docs/<SLUG>.discovery.md`: survey, design space, decisions | Touches more than one package, adds a pattern, or changes a contract |
| 3. Spec + plan | `docs/<SLUG>.spec.md` (contract), `docs/<SLUG>.plan.md` (TDD slices) | Whenever discovery is |
| 4. Implementation | Code + tests, one commit per testable slice | Always |
| 5. Code review | `/code-review` over the branch diff, findings in its native output, confirmed on the PR | Per the coverage matrix |
| 6. Security review | `/security-review` likewise | Per the coverage matrix |
| 7. Smoke | `docs/<SLUG>.smoke.md`: acceptance walkthrough from the spec's criteria; on a bug fix, a regression proof that its tests fail without the fix | Before merge; condensed tickets embed it in their single doc |
| 8. Adversarial | `docs/<SLUG>.adversarial.md`: edge-case and misuse probes | After smoke, per the coverage matrix |

Each phase has a skill: `/ticket` → `/discovery` → `/spec` → `/plan` → implementation → `/maid` → `/code-review` → `/security-review` → `/smoke` → `/adversarial-review` (`/smoke-walk` walks the smoke and adversarial checklists), with `/epic` for multi-ticket parents and `/release` for a prod release. `/maid` removes what the branch left unused; it isn't a gate row. **Implementation starts only after discovery/spec/plan are confirmed**: the skills draft, the user confirms.

The rest of the process (ticket kinds, sizing, filing, epics, branch protection) is in [`docs/ISSUE_PR_WORKFLOW.md`](docs/ISSUE_PR_WORKFLOW.md).

### Branching

- Name the branch after the work, not the artifact: `<type>/<issue-number>-<slug>`, e.g. `feat/123-some-feature`, `fix/789-some-bugfix`, or `chore/` / `docs/` / `test/`. The number is bare (no `#` or brackets, which the shell globs). Discovery, spec and plan commit to this same branch; there are no interim doc branches.
- Branch off `main`, except children of an open epic, which branch off and PR back into `epic/<slug>` (`docs/ISSUE_PR_WORKFLOW.md` → "Epic branches").

### Commits

- Conventional format: `type(scope): subject`
- Types: `feat`, `fix`, `test`, `docs`, `refactor`, `chore`
- Scopes: `web`, `api`, `core`, `db`, `smoke`, `infra` (CloudFormation templates, deploy workflows and the operator CLIs' infra side). Comma-separate for cross-cutting changes — e.g. `fix(web,api): …`
- Reference the issue in the subject when there is one: `fix(web): swap interpret loader in (#63)`

### Pull requests

- **Merge style**: squash. Exception: the final epic → `main` PR is rebase-preferred (`docs/ISSUE_PR_WORKFLOW.md` → "Epic branches").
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
- `deleteBranchOnMerge` is **off**: always pass `--delete-branch` to `gh pr merge`.
- **Every PR that changes shipped source carries a release note (#1128).** It adds `release-notes/unreleased/<issue>-<slug>.md` with `kind: feature | update | fix` and a sentence in the user's terms, or `kind: none` when nothing changes for users. `lint:release-notes` fails a branch whose non-test source under `apps/web/src`, `apps/api/src`, `packages/core/src` or `packages/spreadsheet-parsing/src` changed without one, or whose entry names an issue number, path, URL or role. Format and copy rules: `release-notes/unreleased/README.md`. Users read the notes under **Help → Version history**.
- **A release goes through `/release [vX.Y.Z]`** whenever you're asked to cut, tag or ship one: it runs the release-prep PR that compiles the notes, the tag and the preflight (`docs/PROD_DEPLOY.runbook.md`). How the notes ship and are marked seen: `apps/web/CLAUDE.md` → "Release notes notice".

### The merge gate

A PR merges only when **all** hold: CI is green, **and** the human has confirmed each *required* review-chain phase: **code-review**, **security**, **smoke** and **adversarial**.

- `/code-review` and `/security-review` (Claude Code built-ins) report through their native output, with no phase doc.
- `/smoke` and `/adversarial-review` scaffold `docs/<SLUG>.smoke.md` (acceptance) and `docs/<SLUG>.adversarial.md` (edge-case and misuse probes), every box unchecked and each step tagged *agent-walkable*, *manual-only* (`— manual`) or *backend* (`— backend`). On a bug fix, `/smoke` also records a **Regression proof** (`npm run regression-proof`): the branch's new and changed tests run against the merge-base source, with the real failure pasted; the human reviews it when confirming smoke.
- **`/smoke-walk` walks the automatable steps** in a real browser (Playwright MCP, `@portalai/e2e` fixture) and reports evidence per step: `verified` / `mismatch` / `could-not-automate`. Manual-only steps (third-party redirects, payments, real vendor accounts, visual judgment) are the human's walk.
- Findings are **fixed in-PR or waived-with-reason** on the PR's `## Merge gate` checklist; an unresolved, unwaived finding blocks merge. Bugs found in a walk go through the doc's bug-filing template.
- **The agent never checks a box and never merges.** It produces evidence; the human confirms (a false `verified` forges the gate as surely as a pre-checked box).

### Deployed browser sessions

Agent sessions against a deployed env (`playwright-app-dev` / `playwright-prod`) sign in as that env's QA identity. Setup and the rest of the harness: `docs/ISSUE_PR_WORKFLOW.md` → "Agent-guided browser sessions".

- **Boundary:** each QA identity's only membership is its env's QA org. That, enforced by the API, is the boundary, not the MCP server's `--allowed-origins`, which doesn't cover redirects.
- **Conduct:** stay in the QA org; reproduce a customer's bug by recreating its conditions there, never by entering their org; no billing checkout; label created data and clean it up.
- **Artifacts are public:** this repo is public, and so are its workflow artifacts. A CI or deployed run therefore records no trace, no HTML report, no page snapshot and no video, since each can hold a typed password. Uploads are failure screenshots and stack logs only, and a sign-in failure blanks the page before its screenshot (#963: a race typed the prod QA password into Auth0's email field, and the screenshot and video showed it). The sign-in helper submits only a form it has read back.

### Coverage by ticket kind

Which phases are required, by ticket kind and sizing:

| Ticket kind | code-review | security | smoke | adversarial |
|---|---|---|---|---|
| Feature (full) | required | required | required | required |
| Bug (full) | required | required¹ | required | required |
| Condensed (feature/bug) | required | required¹ / else waivable | required (embedded `## Smoke`) | waivable-with-reason |
| Chore / docs / test | required | waivable-with-reason | waivable-with-reason | waivable-with-reason |
| Docs-only PR (any kind)² | waivable-with-reason | waivable-with-reason | per its row above | waivable-with-reason |
| Trivial (no docs at all) | — | — | — | — |

¹ **`security` is required whenever the change touches auth, data access, multi-tenancy, secrets, or external egress**, waivable-with-reason otherwise. Epic children run the full chain on their own branch before merging into `epic/<slug>`, never deferred to close-out. A waiver is a **recorded reason** on the PR's `## Merge gate` checklist, never a silent skip.

² **A docs-only PR** changes only markdown (`*.md`), no code, config, workflow or skill file. The agent runs no code review and writes the waiver ("docs-only change"), unless the user asks for one. Smoke still follows the ticket's row. Anything else follows its ticket's row in full.

## Keeping Documentation in Sync with Capabilities

**Every feature or bugfix carries a standing check: is any documentation, user-facing *or* developer-facing, now out of sync with what the application does?** Update every affected surface **in the same PR**. Stale docs are a **bug in this PR**, not a follow-up, whether they misinform the user or the next contributor.

### Documentation surfaces (the inventory)

**User-facing Help** (`apps/web/src/views/Help.view.tsx`), all in `packages/core/src/content/` unless noted
- `glossary.util.ts` — terms; **also rendered on the marketing site** (#311). In-app routes aren't here: `apps/web/src/utils/glossary-routes.util.ts` re-attaches them by term via `withPageRoutes`, so a term renamed in core without updating that map silently loses its Help link (a test catches it).
- `faq.util.ts` — Q&A; also the marketing site's `FAQPage` JSON-LD.
- `troubleshooting.util.ts` (#1049) — symptom / cause / fix, in-app only. Name the permission a refusal needs, never a role.
- `help-search.util.ts` ranks all three for Help and `platform_help`; a phrasing that misses gets an `aliases` entry (`help-findability.test.ts`).
- `apps/web/src/utils/getting-started.util.ts` — onboarding steps and CTAs.
- `release-notes/unreleased/*.md` (#1128) — this PR's note: the user's words, no internal detail, no role names.

**Marketing site** (`apps/site/src/pages/*.astro`, `src/lib/use-cases.ts`) — a public promise: say what ships, never a roadmap item. `/security/` claims are checked by `security-controls.test.ts`.

**Agent / tool contract** (three places that drift independently)
- `apps/api/src/tools/<tool>.tool.ts` — the tool's `description`. A pack tool has a **hand-authored mirror** in `packages/core/src/registries/builtin-toolpacks.ts`; system tools (`current_time`, `station_context`) have none. `platform_help` is the `help` pack's tool (#1050; every tier is entitled to it through `ALWAYS_ENTITLED_PACKS`), so it is mirrored too. Its result renders as a `help` block quoting the matched entries verbatim (`resultKind: "help"`, built server-side; custom tools can't declare it), so the agent frames the block rather than restating it (#1049). `builtin-toolpack-schema-parity.test.ts` holds the mirror's fields (#615), not its wording.
- `apps/api/src/prompts/system.prompt.ts` — agent guidance. Prefer making a tool's **output** unambiguous over prose: a model can misread guidance, not a field it must echo.

**In-workflow examples and helper text** — `apps/web/src/workflows/FileUploadConnector/SampleFiles.component.tsx`, `EXAMPLE_TRANSFORM` in `apps/web/src/workflows/RestApiConnector/TransformEditor.component.tsx`, `apps/web/src/components/RegisterToolpackDialog.component.tsx` (webhook examples, `AUTH_HEADER_BOILERPLATES`), the connector workflows' placeholder / `helperText` copy, and the messages in `apps/web/src/utils/record-field-serialization.util.ts`.

**Developer-facing docs**
- The root and package `README.md`s, and the **durable** (unsuffixed) `docs/` set: `CI.md`, `ISSUE_PR_WORKFLOW.md`, `CLI_OPERATIONS_CHARTER.md`, `LOCAL_DEVELOPMENT.md`, `CUSTOM_TOOLPACK_INTEGRATION.md` (the custom-tool contract), `EXPRESSION_VOCABULARY.md` (tools vs. the SQL function library), the runbooks and vendor CLI guides. Phase docs are point-in-time records and are never updated.
- `deploy/helm/portalai/README.md` + `values.yaml` — the residency install contract (an example value the boot guard refuses breaks an install).
- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (#800) — the WCAG 2.2 ACR buyers receive, evidenced by `docs/A11Y_AUDIT.md`. A Partially Supports row names an open issue; the PR that closes it moves the row.
- `docs/DEPLOYMENT_SECURITY_REVIEW.md` (#582) — residency review template + SaaS baseline; its egress and subprocessor sections follow the code.
- `CLAUDE.md` itself (root, `apps/web/`, `apps/api/`), when a change alters a documented convention.

### What changed → what to check

| You changed… | Re-check… |
|---|---|
| a new/renamed domain concept | `glossary.util.ts` + `faq.util.ts` (+ `troubleshooting.util.ts`) |
| a user-visible error, refusal or failure mode | `troubleshooting.util.ts` — the symptom as the user sees it, its cause and fix |
| a workflow step, its inputs, or its order | that workflow's `helperText`/placeholder copy + `getting-started.util.ts` |
| an example's output, sample data, or boilerplate | `SampleFiles`, `EXAMPLE_TRANSFORM`, `RegisterToolpackDialog` |
| a validation rule or its message | `record-field-serialization.util.ts` (+ the field's `helperText`) |
| a tool (capability/input/semantics) | `.tool.ts` + the `builtin-toolpacks.ts` mirror + `system.prompt.ts` |
| a built-in function, or a tool that cites another tool | [`docs/EXPRESSION_VOCABULARY.md`](docs/EXPRESSION_VOCABULARY.md) (a computation lives in one layer), `FUNCTION_LIBRARY` in `packages/core/src/registries/function-library.ts`, and the citing tool's `companions` |
| the custom-tool wire/capability contract | `CUSTOM_TOOLPACK_INTEGRATION.md` + `RegisterToolpackDialog` |
| an **egress vector**: a third-party network call, its env var (`ANTHROPIC_BASE_URL`, `TAVILY_API_KEY`, `GEOCODING_API_KEY`, a new one), or subprocessor/telemetry behaviour | `docs/DEPLOYMENT_SECURITY_REVIEW.md` (§1–3 and the SaaS baseline) and `SUBPROCESSORS` in `packages/core/src/content/subprocessors.util.ts`, the public list (#613). `subprocessor-egress-parity.test.ts` (api) and `subprocessor-browser-egress.guard.test.ts` (web) fail until a new env var or external host is classified |
| a page or route, an interactive pattern, keyboard/focus/announcement behaviour, a third-party hosted step, the accessibility checks, or an issue an ACR row cites | `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md`'s affected rows, methods and date; walk it against `docs/A11Y_AUDIT.md` where a row's evidence is a walk |
| anything a user can see change | this PR's `release-notes/unreleased/` entry (`kind: none` only when nothing changes for users) |
| a convention, script, or setup step | the relevant `README.md` / `docs/*.md` / `CLAUDE.md` |

The pinning tests and the permission-copy guards (which also scan durable `docs/`) catch some drift, not semantic drift or most prose. The check is yours.
