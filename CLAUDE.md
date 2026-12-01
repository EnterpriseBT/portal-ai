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
| `@portalai/e2e` | `packages/e2e/` | Playwright harness: the `E2E Tests` CI specs, the post-deploy `verify-login` check, and agent browser sessions (see "Agent-guided browser sessions") |
| `@portalai/demo-toolpack` | `packages/demo-toolpack/` | A deployable reference custom toolpack (AWS Lambda function URL), used by the demo org |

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

`build`, `type-check` and `lint` gate every PR through the **Static Checks** workflow (#427). Before it existed none of the three ran in CI at all — the only build lived inside the API Docker image at deploy time, so a type error could not fail a PR: it landed on `main` and broke the app-dev deploy instead. If `npm run build`, `npm run type-check` or `npm run lint` fails locally, it will fail the PR.

`lint` is a **zero-warning** gate in every package: `apps/web` and `apps/site` always were, and `apps/api` + `packages/core` joined them (`--report-unused-disable-directives --max-warnings 0`). A warning is a failure, so suppressing one is a deliberate act — an `eslint-disable` **carries its reason in-file**, or the finding gets fixed.

The suites do **not** re-run when a PR merges. `main` requires branches to be up to date and the convention is squash, so the merged commit's *tree* is identical to the branch tree the checks just passed against — re-running it tests nothing. `deploy-dev` therefore runs the suites only for `workflow_dispatch`, which has no PR behind it. **This depends on "require branches to be up to date" staying on**; if it is ever disabled, `deploy-dev.yml`'s test jobs must go back to unconditional (the file says so too).

A push to a branch cancels that branch's in-flight run, and a push that is docs-only **since the branch's last successful Integration Tests run** skips the integration suite while still reporting its check (#663: measured from the previous push, a docs push went green after a code push's run was cancelled or failed; the decision lives in `scripts/integration-skip-base.mjs`, self-tested by `npm run lint:integration-skip`). Filtering happens *inside* the workflow, never via `paths-ignore`, because a required check that never runs never reports and GitHub blocks the PR forever waiting for it.

#### Sharded test suites (#857, #1091)

Two suites run as **N shards behind one required check**: the integration suite (`Integration Tests`, about 3–6 min instead of ~20) and the web unit suite (`Unit Tests`, about 2.5 min instead of ~8.5). Both run on one lib, `scripts/test-shards.lib.mjs`, whose `SUITES` record holds each suite's specifics: budget, caps, durations file, shard var, artifact prefix and title. Every CLI subcommand takes `--suite integration|web`.

- **Integration: runners, not workers.** Its suites can't share a database: `teardownOrg()` deletes every row, and the queue suites obliterate shared BullMQ queues. So each shard runs serially on its own runner with its own Postgres + Redis.
- **Web: workers inside each runner.** Each web shard runs Jest's default 3 workers, so its budget is in **file-seconds** (300 per shard, about 100–110s of Jest wall time).
- **Shape.**
  - `integration-test.yml`: `changes` (the docs-only skip) → `plan` → `shard` × N, named `Integration Tests (shard i/N)` → `summary`, named exactly **`Integration Tests`**.
  - `unit-test.yml`: `checks` (every lint step, plus every package's unit suite but web's) and `plan` → `web` × N, named `Unit Tests (web shard i/N)` → `summary`, named exactly **`Unit Tests`**.
  - Each summary alone is the required context. `deploy-dev`/`deploy-prod` call both workflows unchanged.
- **The summary fails closed.** It runs `if: ${{ !cancelled() }}`, so it still runs when a shard fails but stands down when a newer push cancels the run, leaving no red check on the old commit. It goes red on:
  - any failed or cancelled shard;
  - a missing shard report;
  - a failed suite;
  - for `Unit Tests`, a failed `checks` job;
  - any test file (by the suite's path rule) that ran in no shard or in more than one. This is checked by name, since counts could cancel out.
- **N is planned, not fixed.** N = ⌈Σ durations ÷ the suite's budget⌉, clamped:
  - integration: 150s, 2–10. The 150s leaves room for runner variance of up to ~30%;
  - web: 300 file-seconds, 2–6.
- **The caps are a budget, not guesses.** One branch push can run at most integration's 10 shards, web's 6 plus `checks`, and Static Checks, E2E Tests and npm audit: exactly GitHub Free's **20 concurrent jobs**. `lint:ci-cache` rule 8 holds the sum. A new push workflow or job, or a raised cap, fails until something else gives.
- **Durations.**
  - Each suite's file drives both N and the split: `apps/api/src/__tests__/__integration__/durations.json` and `apps/web/src/__tests__/durations.json`.
  - Each file's entry is its **median over the last 5 runs** (`SAMPLE_RUNS`), not one run's time: a heavy file measured 21–46s across runs of one commit, and a single-run sample left one shard ~60% slower than the rest. Turbo-cached repeats count once, and a new file uses the samples it has (the median of the known ones until then).
  - The split is each package's Jest sequencer (`jest.integration.sequencer.mjs`, `jest.unit.sequencer.mjs`), both the lib's shared `durationSequencer` over `assignShards`: longest-first bin packing, used only when `--shard` is passed.
  - N counts every test file in the checkout, with an unrecorded one at the median, so tests added between refreshes still raise it.
- **The shard reaches Jest and turbo** as `INTEGRATION_SHARD` / `WEB_UNIT_SHARD` = `i/N`.
  - Each package's script (`test:integration` / `test:unit`) appends `--shard` plus a JSON report only when it's set, so a local run is unchanged.
  - The task that runs it hashes the var and caches the report as an output: `turbo.json`'s `test:integration`, and `apps/web/turbo.json`'s `test:unit`.
  - Both tasks list `$TURBO_ROOT$/scripts/test-shards.lib.mjs` in `inputs`, so a change to the shared packer misses the cache. A cached "pass" can never be restored for a shard whose files moved.
- **Guards:**
  - `npm run lint:test-shards`: self-test of `scripts/test-shards.mjs`, above all that every file lands in exactly one shard.
  - `npm run lint:test-durations`: no file may exceed **120s**, and a missing or malformed durations file fails rather than quietly reading as empty. A file can't be split across shards, so it sets the floor. Split it by concern (as demo-seed was), or allowlist it with a reason in its suite's `ceilingAllowlist`.
  - `npm run lint:test-files`: each suite's path rule picks exactly the files `jest --listTests` lists. The summaries run without `node_modules`, so they find the expected files by the rule.
  - `lint:ci-cache` rules 3, 6 and 8 (below).
- **Freshness.** `refresh-test-durations.yml` runs weekly, once per suite. For each, it takes the shard reports of the newest green runs on **merged PRs' heads** (the trees that became `main`; squash merges keep branch commits off `main`), up to 5, and recomputes the medians. It **opens or updates one issue per suite** when planning would act on the change: a file added or removed, the total moving >10%, or one file moving >30s and >50%. The issue carries the result and the command that applies it, and a person lands that in a normal PR.
  - Per-file times swing between identical runs, because the first suite on each runner pays the module compile, so smaller moves don't count.
  - It's an issue rather than a PR because a `GITHUB_TOKEN` PR needs "Allow GitHub Actions to create and approve pull requests", which would also let any workflow approve PRs. The job needs only `issues: write` and pushes nothing.
- **Warnings, not failures.** The summary warns when a shard runs >25% over budget (refresh durations) or when the planner hit the cap.
- **The cap warning is the trigger** for the next step.
  - Integration: one database per Jest worker inside each shard, rather than more runners or a paid plan.
  - Web: split its heaviest suites, or rebalance the caps within rule 8.

#### Turborepo remote caching (#454)

Every turbo invocation in CI reads and writes a shared **Vercel Remote Cache**, so a suite skips work an earlier run already did. Measured on the implementing branch: Static Checks 3.8m → 1.6m, Unit Tests 5–7m → 1.1m, Integration Tests 6.4m → 1.5m, with the remaining time dominated by `npm ci` rather than by builds. Since #857 the shared setup action (`.github/actions/setup`) restores `node_modules` itself from an exact-key cache: OS, runner image (`ImageOS`, so a `runs-on` move misses, #904), arch, Node major, and the lockfile + every `package.json`, with no restore-keys, so a hit is always the tree that lockfile installs. That took setup from ~65s to ~8s per job. Any dependency change misses and runs `npm ci` as before, with npm's download cache on for that miss only, and the tree is saved straight after `npm ci`, before any job writes tool caches into it.

The wiring is **guarded, not documented-and-hoped**: `npm run lint:ci-cache` (`scripts/check-ci-cache.mjs`, run in `unit-test.yml`) fails the build on eight rules, and self-tests those rules against embedded fixtures before checking the real tree. It exists because every failure mode here is silent:

- **Credentials (rules 1–2).** A workflow that runs turbo carries `TURBO_TOKEN` + `TURBO_TEAM` + `TURBO_REMOTE_CACHE_SIGNATURE_KEY` in scope, and a `workflow_call` site passes every secret the callee declares. **Without the token turbo caches nothing and still reports success** — there is no error to notice, and an unpassed secret is simply empty inside a reusable workflow.
- **Required-check names and concurrency literals (rules 3–4).** Pre-existing invariants that previously lived only in comments.
- **A sharded check's name sits on its aggregator (rule 3, #857).** When a required check's workflow has a matrix, the job carrying the required name must be a non-matrix summary that `needs` every matrix job with `if: always()`. Otherwise a leg could report the name, or a red shard could leave the check skipped.
- **Each suite's shard is hashed (rule 6, #857, #1091).** A workflow that sets a suite's shard var (`INTEGRATION_SHARD`, `WEB_UNIT_SHARD`) requires that suite's turbo task (`turbo.json`'s `test:integration`, `apps/web/turbo.json`'s `test:unit`) to list it in `env` and never in `passThroughEnv`. The suites and their tasks come from `SUITES`. Unhashed, every shard shares one cache entry and restores another shard's result without running its own files.
- **One push fits in 20 concurrent jobs (rule 8, #1091).** Over every workflow a branch push starts, it sums each workflow's peak: the heaviest set of jobs with no `needs` path between any two, with a literal matrix at its leg count and a dynamic matrix at the cap of the suite its `test-shards.mjs plan --suite` step names. A dynamic matrix nothing bounds is a violation. Over 20 (GitHub Free's per-account limit) fails, since jobs past the limit queue silently rather than fail. The real-tree run prints each workflow's peak.
- **Runner images are pinned (rule 7, #904).** No job runs on a floating `*-latest` label. `ubuntu-latest` moves to a new OS on GitHub's schedule, changing every job's toolchain (and the deploy's aws CLI, zip and buildx) with no commit to review; a pinned `ubuntu-26.04` makes the next move a reviewed one-line change, and the image in the cache keys makes that move a clean miss.
- **`apps/site` stays uncached (rule 5).** Its build bakes live prices into static HTML, and its env vars are `passThroughEnv` — they reach the build but are *deliberately* absent from the task hash. Flipping `cache: true` there would let a prod deploy restore dev's artifact, with nothing to indicate it happened.

Two properties worth internalising: the policy is **fail-open on cache availability, fail-closed on cache integrity** (artifacts are HMAC-signed via `remoteCache.signature`; an unreachable cache just runs the work), and **a cache hit can never turn a red check green** — a failing task is never written to the cache at all. One nuance: "fail-closed" describes *verification*. A **missing** signature key does not fail — turbo warns and uploads unsigned — so rule 1 requiring the key in scope is what actually holds that guarantee, not the flag. `apps/web#build` misses on every new commit by design, because the commit SHA reaches its hash through `VITE_APP_SHA`.

`globalDependencies` includes `docker-compose.yml` (the test services' image tags live there), so editing it — including for devcontainer reasons — invalidates every cached task. That is a performance event, not a correctness one.

**Developer machines do not write to this cache.** `turbo` is on the devcontainer PATH as a symlink to `node_modules/.bin/turbo` (never `npm install -g`, since a different CLI version computes different hashes), and the container is not linked to the remote cache — see `docs/LOCAL_DEVELOPMENT.md`.

#### Supply-chain gate on the container images (#573, #909)

Both images (the API image and the residency web image) are built only at deploy (`deploy-dev.yml` / `deploy-prod.yml`), and each deploy **scans before it pushes**: build (load, no push) → **Trivy gate** (fails the deploy on any fixable `CRITICAL`/`HIGH` in the **whole image**, `--ignore-unfixed`) → push with an **SBOM + SLSA provenance** attestation → **cosign keyless** signature on the digest. A failing image never reaches ECR. The build-and-scan policy lives in **one composite action**, `.github/actions/image-gate`, called once per platform an image ships (the web image is multi-arch, so it's gated for `linux/amd64` and `linux/arm64`), and the push reuses the same build args from one step output so it publishes the scanned layers. The web image's base is **pinned by digest** for the same reason; bump the tag and digest together. The web image's signature is on its multi-arch index digest. Both images sign through `.github/actions/cosign-sign`, which retries transient Sigstore failures (3 attempts with backoff) so a dropped request can't stop a deploy between push and ECS update. ECR keeps the last 60 manifests per repo, since one gated push writes several (#909). The API runtime image is **minimized so the whole-image gate stays clean**: the runtime stage `apk upgrade`s the OS layer and `rm`s the base image's bundled `npm`/`npx`/`corepack`, and `drizzle-kit` is a **devDependency** (the prod migrate uses `drizzle-orm`'s migrator, not drizzle-kit, so moving it drops the `esbuild` binaries) — the one-off migrate/seed ECS tasks therefore run `node dist/...` directly, not `npm run`. The web runtime stage `apk upgrade`s too (60 fixable findings without it). **The gate now sees nginx too** (#1096: Trivy matches nginx.org's apk package by name), and a weekly check tracks it separately as well (#918), since advisories land before Trivy's data and before a fixed image exists. A fix that can't ship yet gets a **time-boxed exception** in `.github/actions/image-gate/trivyignore.yaml` (CVE id, reason it's unreachable, expiry within the SLA); an expired entry fails the gate again. The web image runs the **official `nginx` image's stable** line in its `-alpine-slim` variant (no dynamic modules), with a tag naming the exact version, and its Dockerfile makes it unprivileged itself (uid 101, port 8080, pid and temp paths in `/tmp`) rather than waiting on `nginx-unprivileged`'s releases (#1096). The weekly `nginx-advisories.yml` checks that version against nginx.org's advisories and the current stable release, then opens or updates one issue. It fails closed when it can't parse, and `npm run lint:nginx-advisories` self-tests it. `npm audit` stays the **non-gating** source-tree check (#545); the image gate enforces the shipped artifact. Policy, patch SLA (Critical 7d / High 30d), and the `cosign verify` / SBOM-download runbook live in the durable `docs/SUPPLY_CHAIN.md`. This runs at deploy, not on PRs — a PR does not build the image.

### API Database Scripts (run from `apps/api/`)

```bash
npm run db:generate -- --name <descriptive-name>  # Generate named SQL migration from schema changes
npm run db:migrate                                # Apply pending migrations (db-migrate.ts, the deploy runner; #952)
npm run db:push          # Push schema directly (dev only)
npm run db:studio        # Open Drizzle Studio GUI
npm run db:seed          # Seed the database
npm run db:upgrade       # Deploy-time upgrade: advisory-locked migrate + seed, one signal (#581)
```

**`db:upgrade` is the per-install upgrade path (#581).** It runs migrations + the idempotent global seed as one operation under a session-scoped advisory lock (`SyncLockService.withAdvisoryLock`), so two concurrent passes never both migrate; it prints `UPGRADE COMPLETE` / `UPGRADE FAILED` and exits accordingly. The Helm chart runs it as a `pre-upgrade` hook; `portalops db upgrade --env <env>` runs the same entrypoint on our SaaS/ECS channel (env-shape routing, no deploy-mode branch). Migrations stay **forward-only, expand-only** — a mistake is undone by a new forward migration, and a failed upgrade under `helm upgrade --atomic` rolls the workloads back while the schema stays valid. Two CI guards protect it: **`npm run lint:migrations`** fails a new migration (indexed > 95) carrying destructive DDL (`DROP`/`TRUNCATE`/type change) unless it carries `-- destructive-ok: <reason>`; and a backfill-coverage test fails a new per-org seed entry that lacks a paired backfill migration (see "Adding a system column definition" below).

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

This rule applies to **every** `*.component.tsx`, `*.view.tsx`, and `*.layout.tsx` file across the monorepo (`apps/web`, `packages/core`, anywhere else React components live). It generalizes — and supersedes — the "container + pure UI" bullet in the Workflow Module Pattern and Module Pattern sections below.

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

## Form & Dialog Pattern (apps/web)

Every data-submission dialog must follow this structure:

### Form Wrapping

- **Every dialog is a `Modal`** (`@portalai/core/ui`). Nothing in `apps/web` imports MUI's raw `Dialog`: a raw one was invisible to every check below (PinnedResultDetail's rename submitted on Enter while its Save was disabled).
- **A dialog that submits passes `onSubmit`, `submitDisabled` and `pending` to `Modal`** (#789). `onSubmit` makes the dialog's body a form (a `<form>` inside the dialog, since `role="dialog"` isn't allowed on a form, #793); `ModalProps` requires the other two alongside it, so tsc fails a form dialog that leaves either out. `submitDisabled` is the visible submit's `disabled` expression and `pending` is "its request is in flight". Wire the visible submit's `onClick` to the same handler as `onSubmit`. There is no other way to make a dialog a form: `slotProps.paper.component` is gone.
- Action buttons must use `type="button"` to prevent double-firing with form submission
- **Every dialog has a name and keeps focus (#793).** `ModalProps` requires a `title` or, with no visible title, an `aria-label`. A confirm dialog whose content is only its message passes `describeContent`, so the message is read with the title (`aria-describedby`); leave it off where the content holds fields or long lists. A dialog's action buttons render through `GatedButton` with `gate={pendingGate(pending)}`, never `disabled={pending}`: a natively disabled button drops focus to the page when the request starts, while the gated one stays focused and reads as unavailable with "Saving…". Keep any other condition (an invalid form) on `disabled`; the gate wins while pending
- **Enter submits exactly when the submit button could.** A form with no submit button and more than one text field doesn't submit on Enter (HTML implicit submission), and the `type="button"` rule leaves dialogs without one. A form `Modal` therefore renders a hidden `FormDefaultButton`, and its submit handler runs `onSubmit` only when neither `submitDisabled` nor `pending` holds, so Enter can't submit during a pending request or an incomplete form (a double Enter made duplicates). `submitDisabled` lands a render after `mutate()` (react-query notifies on a timeout), so it can't stop a second activation inside that lag; that's the request layer's job (see "API Calls & SDK Helpers": `useAuthMutation` sends one request per submit intent, #751). **A focused control that isn't a text field owns Enter:** on a button Enter clicks that button and never submits, and on a checkbox or radio (which browsers otherwise treat as implicit submission) `Modal` swallows it. Any other form passes `onKeyDown={preventToggleEnterSubmit}` (`@portalai/core/ui`) for the same rule. Never call `onSubmit` from a key handler instead
- **Nothing dismisses a dialog while `pending`.** Escape, the backdrop and the close button are blocked until the request settles, and `onClose` is never called meanwhile, so a dialog always shows how its save ended. History navigation isn't blocked (#970): a route change unmounts the dialog, and its call's `toast` and `invalidate` still run (see API Calls & SDK Helpers). An error shown only in the dialog's `FormAlert` is lost that way. That relies on **every write being bounded**: a non-`GET` through `useAuthMutation` times out after `WRITE_TIMEOUT_MS` (30s) with `REQUEST_TIMEOUT`, whose message says the write **may still finish** (a timed-out write isn't known to have failed). A known-slow endpoint (an AI interpret, a commit, a remote probe) declares `timeoutMs: LONG_WRITE_TIMEOUT_MS` (5 min) on its SDK definition. Both live in `utils/api.util.ts`.
- **Escape that a step already handled is its own.** `Modal` ignores an Escape whose event is `defaultPrevented`, so a step that uses Escape (RegionDrawingStep deselecting a region) listens in the **capture** phase and calls `preventDefault`. A spreadsheet wizard holding drawn regions asks before Escape or its close button discards them (`useConfirmDiscard` + `DiscardImportDialogUI` in `workflows/_shared/spreadsheet/`), and its steps never leave focus on the wizard itself, where one Escape would close it (`modules/RegionEditor/utils/focus-recovery.util.ts`).
- **Wizards: Enter runs the step's primary**, gated exactly like its button. Either the wizard's `Modal` is the form (RestApi: Next, or Commit on the last step), or the step is, where the step owns its primary (RegionEditor's Interpret and Commit plan, in EditLayoutPlan too). A step form's `onSubmit` goes through `handleOwnSubmit` (`@portalai/core/ui`): React bubbles a submit through portals, so a nested form (a popover, an embedded `ApiEndpointForm`) would otherwise also fire its ancestors' actions. A wizard that commits passes `pending` while it does, even with no `onSubmit`, so closing can't drop a running commit.
- **`dialog-contract.guard.test.ts`** parses each `<Modal>` and fails CI on: **R1** a `Modal` rendering `<FormAlert>` (the marker for a dialog that triggers a mutation) without `onSubmit` (#758: Rename Portal had no form, so Enter did nothing), unless its file is in `EXEMPT` with a reason (only `EndpointTestDialog`, a result viewer); **R2** a `Modal` passing `slotProps` with a `component`; **R3** an import of MUI's raw `Dialog`; **R4** a mutation error shown in a dialog without that mutation's `reset()` (see Server Error Display); **R5** a test calling `fireEvent.submit` (see the Test Checklist). R5's one allowed file is `dialog-single-flight.integration.test.tsx`, which needs two activations in one tick to reproduce #751's race; **R6** a component rendering a `Modal` without a test file of its own (`<Name>.test.tsx`) that runs `expectNoAxeViolations` on the open dialog (#793); **R7** a `Button`/`IconButton` in a dialog's file whose `disabled` reads its `Modal`'s `pending` flag (#793). R6 and R7 have empty allowlists
- The first interactive field must receive auto-focus via `useDialogAutoFocus(open)` from `utils/use-dialog-autofocus.util.ts` (or `autoFocus` prop for simple text fields outside Modal)

### Server Error Display

Every dialog that triggers a mutation must:

- Accept a `serverError?: ServerError | null` prop (type from `utils/api.util.ts`)
- Render `<FormAlert serverError={serverError} />` (from `components/FormAlert.component.tsx`) inside the dialog content
- The parent view must pass `toServerError(mutation.error)` from `utils/api.util.ts`
- **The parent resets the mutation where the dialog opens or closes** (`mutation.reset()`, #789), in its `onClose` when the container owns the dialog, or on the open callback when a UI component opens it. Otherwise a failed attempt's alert greets the next one after Cancel and reopen. R4 fails CI on a file that hands `toServerError(X.error)` (or a `…ServerError` prop) to a dialog and never calls `X.reset()`

### Zod Validation

Every form with user input must:

- Validate via `validateWithSchema(Schema, data)` from `utils/form-validation.util.ts` using the matching `@portalai/core/contracts` schema
- **User-authored text has a length limit (#801).** A name, label or title is at most 120 characters, a description 2000, a key 58 (it becomes a `c_<key>` column, and Postgres truncates identifiers past 63 bytes), an email 254 (RFC 5321, #1101). A schema composes `nameField` / `descriptionField` / `keyField` / `emailField` from `@portalai/core/contracts` rather than spelling `.max()` or "Name is required" inline, so the API's 400 and the inline error read the same. The limit shows as a field error after blur or submit; never set a `maxLength` attribute, which silently truncates a paste. The limits live on request contracts only, never on models or `LayoutPlanSchema` (stored rows and replayed plans stay readable). `name-length.guard.test.ts` (core) fails CI on a request-body name, label, description, key or email without a max
- Maintain `touched` and `errors` state (`FormErrors` type from `form-validation.util.ts`); show errors only after blur or submit
- **A blur toward the dialog's own controls isn't a blur.** Wrap a field's `onBlur` in `blurUnlessDialogControl(…)` (or check `isDialogControlBlur(event)`), from `utils/dialog-blur.util.ts`. It skips marking the field touched when focus moves to an action button or a header control (`Modal` marks those regions `data-dialog-controls`), so clicking Cancel on an empty required field closes the dialog without flashing "Name is required". Save still validates, because submit marks every field touched
- **Recorded exception:** `CreateEntityRecordDialog` and `EditEntityRecordDialog` validate with `validateRequiredFields`, not `validateWithSchema`, because their schema is built at runtime from the entity's column definitions. They still keep touched/errors, `aria-invalid` and `focusFirstInvalidField`
- Block submission when validation fails (never call `onSubmit` with invalid data)
- Call `focusFirstInvalidField()` from `utils/form-validation.util.ts` after setting errors — this finds the first `[aria-invalid="true"]` element, scrolls it into view, and focuses it

### Utility Reference

| Utility | Path | Purpose |
|---------|------|---------|
| `ServerError` | `utils/api.util.ts` | Structured error type with `message` and `code` |
| `toServerError()` | `utils/api.util.ts` | Converts `ApiError \| null` to `ServerError \| null` |
| `FormAlert` | `components/FormAlert.component.tsx` | Renders `<Alert>` with error message and code |
| `validateWithSchema()` | `utils/form-validation.util.ts` | Zod `safeParse` wrapper returning `FormErrors` |
| `focusFirstInvalidField()` | `utils/form-validation.util.ts` | Focuses and scrolls to first invalid field |
| `FormErrors` | `utils/form-validation.util.ts` | `Record<string, string>` type for field-level errors |
| `useDialogAutoFocus()` | `utils/use-dialog-autofocus.util.ts` | Returns a ref that auto-focuses after dialog open |

## Toast Pattern (apps/web)

Feedback that has **no form to attach to** raises a toast. This is the counterpart to the Form & Dialog Pattern above, and the split is the rule:

- **Inside a dialog** — render `<FormAlert serverError={…} />`. The dialog stays open so the user can retry (#285).
- **Anywhere else** — `const toast = useToast()` from `utils/toast.context.tsx`, then `toast.error(msg, { action })` / `toast.success(msg)` / `.info` / `.warning`. No component holds its own `Snackbar` or open/close state.

The provider (`providers/Toast.provider.tsx`) is mounted once in `Application.provider.tsx`, inside `ThemeProvider` and outside the router, so toasts are themed and survive navigation. Policy, all deliberate:

| Rule | Behavior |
|---|---|
| Timing | `error`, `info` and `warning` **persist until dismissed**; only `success` hides itself, after 4s (#1021, WCAG 2.2.1: a success confirms what the page already shows, the others carry something the user must read). Each visible toast runs its own timer, and no success timer runs while the pointer or keyboard focus is in the stack: when that hold ends, each restarts in full. A notice whose relevance has a known end passes `autoHideMs` (the API rate-limit warning stays up for the wait it names, #747), which the hold doesn't extend; an `error` ignores it. |
| Stacking | Up to 3 visible, bottom-right. Beyond that a `+N more` row appears carrying **Dismiss all**. While keyboard focus would sit under the stack, the stack moves to the top right, so it never hides focus (#1024, WCAG 2.4.11; `utils/use-toast-stack-edge.util.ts`). |
| Dedupe | A raise matching a **currently visible** `(message, severity)` is dropped. |
| Never | The **system** never auto-dismisses an error to make room. Only the user may discard an unread one. |
| No provider | `useToast()` returns no-ops rather than throwing — a missing notification must never break the feature that raised it. |

**Polling and progress are not toast surfaces.** A toast reports the outcome of an action the user just took. `UpdateBanner.component.tsx` (the app's version changed: a polled "new version available", or #1128's once-per-user "Version X has new release notes"; no action behind either) and `ConnectorInstanceSyncFeedback.component.tsx` (progress through phases) keep their own `Snackbar` and say so in-file. They are **recorded exceptions, not precedents** — a new local `Snackbar` is a bug, not a style choice.

## Accessibility Requirements (apps/web)

- All `<TextField>` with validation must include `error={touched[field] && !!errors[field]}` and `helperText={touched[field] && errors[field]}` — MUI auto-links `aria-describedby` when `helperText` is set
- All validated `<TextField>` must include `slotProps={{ htmlInput: { "aria-invalid": touched[field] && !!errors[field] } }}`
- All icon-only `<IconButton>` components must have a descriptive `aria-label`
- `<FormAlert>` uses MUI `<Alert>` which provides `role="alert"` automatically — do not add custom alert roles
- Searchable select components (`AsyncSearchableSelect`, `SearchableSelect`, etc.) accept `inputRef` for focus management
- **The shell owns landmarks, titles and focus (#797).** Every layout renders a skip link, the "Primary" `nav` (signed in) and `main#main-content`, and calls `useRouteAnnouncer()` (`utils/route-announcer.util.ts`). That hook titles the tab from the page's first `h1` (`"<h1> · Portals AI"`, never the org name) and moves focus to that `h1` after a client-side navigation. So **every page renders exactly one `h1`**, through `PageHeader`. A detail page whose header waits on data passes `pageTitle` to `DataResult`, which keeps a hidden `h1` while loading or failing. Nothing above a page's `h1` is a heading
- **Navigation is a link, an action is a button.** Anything that changes the route renders a router `Link` (sidebar items do, with `aria-current="page"`), never an `onClick` calling `navigate`
- **Tables, grids and card lists (#794).**
  - **Tables are named.** A `DataTable` takes a `label` (a hidden caption) or `aria-labelledby`, and tsc fails a table with neither. The sorted column's header reports `aria-sort`.
  - **Navigation goes through links.** A row that opens something passes `rowHref`. A card that does passes `href` to `DetailCard`. Both take `linkComponent={RouterLink}` (`components/RouterLink.component.tsx`), because core can't import the router. A click elsewhere on the row or card follows that link.
  - **Grids only for interactive cells.** A table whose cells hold several controls or inline edits uses `variant="grid"`, the APG grid (core's `useGridNavigation`). Read-only tables stay native tables.
  - **A virtualized grid keeps its tab stop rendered (#795).** The RegionEditor's sheet (`modules/RegionEditor/utils/use-sheet-keyboard.util.ts`) is the reference: the virtualizer's `rangeExtractor` always includes the active cell's row, a key press focuses the cell on the first render that has it, and the grid element holds only rows (overlays sit beside it, since a button can't be a grid's child). Anything a pointer gesture does there has a keyboard path: a typed range or Shift-selection plus Enter creates a region.
  - **Card lists render through `CardList`.** Each card is named by its title, a heading at the page's level (`headingLevel={2}` directly under the page's `h1`).
  - **Row actions name their row.** An icon-only row action's `aria-label` names its row ("Delete {name}"), never one name repeated down the table.
  - **The toolbar announces list state.** `PaginationToolbar` announces a list's results after a search, filter, sort or page change. Its `loading` defaults to React Query's fetching count, so a list adds nothing.
- **Charts and maps are figures with their data one click away (#796).**
  - **Named and described.** Every chart and map renders through `VisualFigure` (`components/VisualFigure.component.tsx`): a figure named by its title and described by a visible summary. The summary is the block's `summary`, which `visualize_d3` and `visualize_map` require, or `deriveVisualSummary`'s fallback from the counts and fields (`@portalai/core/utils`). Never describe a chart by its colours.
  - **"Show data" reads what the widget draws.** It opens `VisualDataTable` over the same rows or query handle the widget renders. A handle pages by offset through `DataTableBlock`'s `paging` mode, which has no search or sort over a partial result. It's offered in every state, a failed render included.
  - **A map has a keyboard route.** MapLibre's focusable canvas is named through its `locale` and described by a visible key hint, and "Features in view" (`MapFeatureList`) lists what the map draws. Picking an item opens its details and highlights it through feature state.
  - **The chart iframe is out of axe's reach.** Its `title` names the chart, and everything around it carries the contract.
  - **Data colours come from the theme (#1022).** `palette.dataViz` (eight categorical colours and `other`) is held at 3:1 against both surfaces and the CARTO basemaps by `theme-contrast.test.ts`. A chart program reads it as `api.theme.categorical`, with `dashes` and `symbols` for a second cue, and may not write colours of its own: `validateProgram` rejects them and the codegen retries. Unfilled chart text takes `api.theme.text` from the frame. A categorical or step map stores only `colorBy.categories`; the web colours them from the viewer's theme, values past the eighth share `other`, a gradient (`scale: "interpolate"`) spreads `dataViz.sequential` across its value range, and a layer without `colorBy` takes the palette colour at its index. No author-supplied map colour (`palette`, stop colours, `color`, `outlineColor`) is drawn. `visualize_map` refuses a layer style's `color` and `outlineColor`, and the renderer ignores them on older blocks.
- **Markdown renders only through core's `Markdown`** (#1138): CommonMark + GFM through themed MUI elements, raw HTML off. Its headings start at `h2` (pass `headingBase` where it sits under a section heading), external links open in a new tab and say so, images are links (nothing loads), tables and code blocks scroll in named focusable regions, and footnote ids are unique per instance. Web registers syntax highlighting with `registerMarkdownCodeRenderer` (`utils/markdown-code-renderer.util.tsx`). Its styling is the theme's `[data-markdown]` rules (both JSONs, plus `markdownRules` in `a11yComponents()`), never an `sx`. `markdown-renderer.guard.test.ts` fails CI on a `react-markdown` import in web source
- **Status goes through `StatusMessage` or a toast, never a local live region.** `StatusMessage` is `role="alert"` for an error and `role="status"` otherwise. Toasts and the update notice portal into the one Notifications region (`utils/notifications-root.util.ts`), which the skip links offer while it holds something. A notice never takes focus
- **The theme owns the focus ring and contrast.** Every `ButtonBase` and `Link` gets a 2px `primary.main` ring from `a11yComponents` (`packages/core/src/ui/ThemeProvider.tsx`), so don't remove `outline` in a component. `theme-contrast.test.ts` holds the palettes at AA, so a palette edit that fails it is a contrast regression. Every `CircularProgress` is named "Loading" by default; pass `aria-label` for something more specific. The same layer styles any `aria-disabled` `Button`, `IconButton` or `MenuItem` (#793), so a gated or pending control never carries its own disabled `sx`. **Styling lives in the theme:** literal values in both theme JSONs, palette-derived rules in `a11yComponents()` (object-form, so they merge with the JSON's own `root`); never an ad hoc `sx` in `apps/web`. `subtitle1`/`subtitle2` render as `p`, not `h6`; a real section heading passes `component="hN"`
- **WCAG 2.2 AA is the target (epic #791), and two checks gate it (#799):**
  - **`lint`** carries jsx-a11y's strict rules in web, core and site, under the zero-warning rule. Web and core allow a `tabIndex` on `role="region"`, since a scrollable region needs a tab stop.
  - **`component-axe.guard.test.ts`** (web and core, in Unit Tests) fails on a component whose own test doesn't call `expectNoAxeViolations` (web `test-utils`, core `__tests__/axe.util`). Its `AXE_EXEMPT` is empty. So **every new component's test asserts axe** on its primary state, and on an open menu, popover or dialog via `document.body` / the dialog, since they portal.

  There is no browser-based axe run: the Storybook sweep and the Playwright route walks were removed as too slow and flaky for what they caught. jsdom can't measure colour contrast or landmarks (both rules are off there), so `theme-contrast.test.ts` holds the palettes at AA and the shell's landmark contract is held by its own tests. `docs/A11Y_AUDIT.md` keeps the hand-walked keyboard, screen-reader and resize/reflow passes, and `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (#800) is the WCAG 2.2 conformance report buyers receive, built from them (see "Keeping Documentation in Sync")

## API Calls & SDK Helpers (apps/web)

All API calls route through the SDK. No component — view, workflow, module, or primitive — may call `fetch`, `useAuthFetch`, or `fetchWithAuth` directly. The SDK is the only path.

- **Where**: `apps/web/src/api/<domain>.api.ts` defines the endpoints; `apps/web/src/api/sdk.ts` exposes them as `sdk.<domain>.<action>()`. Every network call originates here.
- **What to use**: SDK endpoints are built on the helpers in `utils/api.util.ts`:
  - `useAuthMutation` — write calls AND imperative reads. For GET endpoints that must fire per-invocation (e.g. viewport-driven fetches), use `method: "GET"`, `body: () => undefined`, and build the URL from variables via `url: (vars) => string`. Consumers get `mutateAsync` for imperative use.
  - **One request per submit intent (#751).** `useAuthMutation` drops a call whose request (method, resolved URL, serialized body) is already in flight from the same hook: `mutate` is a no-op and `mutateAsync` returns the in-flight promise. It's checked synchronously, so a double-click, a double Enter, click then Enter, or a twice-pressed Confirm sends once, before `isPending` has rendered. Different URLs or bodies still run in parallel, `FormData`/`Blob` bodies aren't deduped, and `dedupeInFlight: false` opts out. A workflow action that chains several requests wraps itself in `useSingleFlight` (`utils/use-single-flight.util.ts`) so a duplicate run can't repeat the steps the hook can't see. Never guard a submit with UI timers or click throttles instead: #747's hold and the first #751 swallow both blocked legitimate input and missed paths.
  - **A call's toast and cache refresh go in its `toast` / `invalidate` options (#970).** React Query runs a per-call `onSuccess` / `onError` / `onSettled` only while the caller is mounted, so a toast raised there is lost when the user navigates away mid-request (browser Back during an invite). `mutate(vars, { toast: { success, error, successSeverity }, invalidate: [keys] })` runs both from the request's promise, above the page; `error` is a `serverErrorMessage` fallback or a function. Keep page-local work (closing a dialog, `navigate`, local state) in `onSuccess`, which never runs on a page the user has left. A deduped duplicate reports nothing. `mutation-toast.guard.test.ts` fails CI on a `toast.*` call inside a per-call callback, and `mutation-invalidate.guard.test.ts` on an `invalidateQueries` (#985); a toast or refresh after `await mutateAsync(…)` is fine.
  - **A mutation fired from an effect reads its promise (#783).** Call `mutateAsync` and act on what it resolves to; don't call `mutate` with per-call callbacks, and don't render from the hook's `isPending`/`data`/`error`. In development StrictMode runs the effect twice, the second call joins the first's promise, and React Query's observer has dropped that mutation, so the hook's state never settles. It's dev-only, and `useAuthMutation` deliberately isn't patched for it. `effect-mutation.guard.test.ts` fails CI on `.mutate(`, on a call through a name destructured from `mutate`, and on `mutateAsync` with per-call options, inside any `useEffect`/`useLayoutEffect`.
  - `useAuthQuery` — declarative reads keyed by a stable `queryKeys.*` entry. React Query handles caching + invalidation.
  - `usePublicMutation` — the only way to call an anonymous `/api/public` route, for a caller who may be signed out (#916: the sign-in page's SSO lookup, `sdk.auth.ssoDiscovery`). It is `useAuthMutation` with no token and no `handleAuthError`, sharing its unwrapping, `ApiError` mapping, write timeout and in-flight dedupe. Never use it for a route behind `jwtCheck`.
- **What to avoid**: hand-rolled `useAuthFetch` + `useCallback` wrappers are the exception, not the rule — reserved for search hooks that populate a bespoke label-map cache. Every other endpoint uses the helpers above so auth-error handling, response unwrapping, and react-query integration stay uniform.
- **Consumption pattern**: containers destructure the imperative handle (`const { mutateAsync: fooMutate } = sdk.foo.bar()`) and hand a narrow callback down as a prop. Pure UI components in `modules/` and `components/` stay context-agnostic — they accept callbacks, they never import `sdk`.

## Mutation Cache Invalidation (apps/web)

- Every mutation invalidates at minimum its own entity's `.root` query key, **through the call's `invalidate` option** (`mutate(vars, { invalidate: [queryKeys.<entity>.root] })`, or a function of the response and variables), which still runs after the caller unmounts (#970). Never call `invalidateQueries` in a per-call `onSuccess`/`onError`/`onSettled`: React Query runs those only while the caller is mounted, so the refresh is lost when the user leaves mid-request (#985: browser Back during a rename left the dashboard on the old name). `mutation-invalidate.guard.test.ts` fails CI on one (or a `refetchQueries`/`resetQueries`), including through a same-file function the callback passes or calls by name; its only allowance is EntityDetail's clear-records job follow-up, which tracks the job over the page's own SSE connection. It can't follow a prop or an imported function, so a dialog that saves refreshes through its own call, and the parent's `onSaved` only closes. A save that chains writes runs them on `mutateAsync` promises, not from a per-call `onSuccess` (GroupEditorDialog). An invalidation after `await mutateAsync(…)` is fine
- Delete operations that cascade on the backend must also invalidate downstream entity query keys on the frontend:
  - Station delete → `stations.root`, `portals.root`, `portalResults.root`, `connectorInstances.root` (it unlinks the station's connectors). Both station delete calls pass `invalidate: stationDeleteKeys()`
  - Connector instance delete → `connectorInstances.root`, `connectorEntities.root`, `stations.root`, `fieldMappings.root`, `curatedViews.root` (its entities' views are deleted and detached from their stations, #802)
  - Entity delete → `connectorEntities.root`, `entityRecords.root`, `fieldMappings.root`, `entityGroups.root`, `stations.root`, `curatedViews.root` (#802)
  - Both entity-level deletes pass `invalidate: connectorInstanceDeleteKeys()` / `connectorEntityDeleteKeys()` from `utils/delete-invalidation.util.ts`, so the four views that run them can't drift apart
  - Portal delete → `portals.root`, `portalResults.root`, and the station lists (`[...stations.root, "list"]`, whose `include=lastPortal` rows read the caller's latest portal, #1080). Every portal delete passes `invalidate: portalDeleteKeys()`
- Never manually remove or update cache entries — always use `invalidateQueries`
- Query keys are defined in `api/keys.ts` and re-exported from `api/sdk.ts`
- A mutation on a per-object resource declares `onPermissionDenied: { invalidate: (vars) => [queryKeys.<entity>.root] }` on its `useAuthMutation` (#688). A 403 means the caller's capabilities changed under them, and a 404 that the object is gone for them (#713: an unreadable object answers 404 on every verb), so on either the payloads refetch and the affordances re-render. It only invalidates: feedback stays the caller's (`FormAlert` in a dialog, a toast elsewhere), and the caller's `onError` still runs. `permission-denied-invalidation.guard.test.ts` fails CI on a mutation in a per-object SDK file whose URL targets an existing object but declares no `onPermissionDenied` (#711: the #688 sweep had missed every station, pin and toolpack mutation, so a refused Edit stayed on screen). Creates (a fixed collection URL) are exempt; its `EXEMPT` list is empty and only shrinks.

## Action Affordances & Permissions (apps/web)

The server is the boundary (#685/#692); the UI's job is to **be honest about it**. A button that 403s, or a dead button with no reason, is a bug (#684). Every action affordance is decided **per object** and rendered through an `ActionGate` (#688):

- **Decide from the object's `capabilities`.** Every list and GET row of the 10 per-object types (station, pin, curated view, portal, connector instance, entity, column definition, tag, group, toolpack) carries the caller's `capabilities: { read, write, delete }`, plus `share` on station, pin and curated view. Records and field mappings carry their entity's (#829: they're parts of it), with `delete` = `write`; an entity's `delete` also needs write on its connector. They're computed server-side by `ObjectCapabilitiesService` with the same `PermissionSet.can` the mutation routes check, and an agreement integration test holds the two together. It never comes from the class-level `resourcePermissions`: those `read`/`write`/`delete` are **any-grant** signals (`canPerformAny`), true for a member who may write *their own* rows, which is how Edit once showed on rows shared Read with them.
- **A create reads `canOnResource(type, "create")`** (#708), where there's no object yet. The server computes `create` per type from a `CREATE_RULES` table with each create route's own check (`class`: an unconditional grant; `owned`: the caller's own; `none`: system-created), and `create-capability.agreement.integration.test.ts` drives every real create route to hold them together. An index page's Create uses `useCreateGate(type, grantHint)`. **Never gate on `canOnResource(type, "write" | "delete")`**: an owned-only, `created_by_system`-only or instance-only grant makes them true while the route refuses (every member once saw an enabled Create View that 403'd). The guard enforces it.
- **An org-level action reads the caller's capability map** (`can("org.write")`, `can("member.invite")`): each entry is a policy verb, computed server-side by `PermissionService.capabilityMap` with the same `set.can` its route runs. Record create, import, revalidate and clear follow the entity's own `capabilities.write` (#829).
- **`decideActionGate` / `useActionGate`** (`utils/action-gate.util.ts`, `utils/use-action-gate.util.ts`) turn that into an `ActionGate` (`allow | hide | disable{reason} | upsell{reason, onUpgrade}`), with precedence **permission → tier → state**, so the caller hears the most durable reason:
  - not permitted → **`hide`**, except a page's primary action the caller could plausibly be granted (Create on an index page they can read), which is **`disable`** with the grant hint. The hint says what access is needed ("Ask for access to create views"), never who by role (#711);
  - the plan excludes it → **`upsell`**, which `useActionGate` sends to Settings → Billing (`entitled(key)` fails closed);
  - transient state blocks it (a running job, a pending save) → **`disable`**, naming the state.
- **A read-only caller gets a read-only view.** No Edit/Share/Delete on what they can't change, and an editor dialog never opens without `write`.
- **Render through the gated core components**: `GatedButton`, `GatedIconButton`, and the `gate` on `ActionMenuItem` / `ActionSuiteItem` (`DetailCard`, `PageHeader`, `PageSection`). `disable` renders `aria-disabled` and stays focusable, with its reason as the control's permanent description (`aria-describedby` to a hidden element) and its tooltip (#793); there's no `disabled` on menu or suite items. Every visible gate renders the same tree, so a gate change (a Save turning `disable` while it saves) keeps focus on the button.
- **A raw `disabled={!canX}` on a `Button`/`IconButton` is a bug.** `action-gate.guard.test.ts` fails CI on a `disabled` expression that reads a permission (`can(`, `canOnResource`, `capabilities.`, a `can<Name>` or `…Entitled` flag). Its `KNOWN_VIOLATIONS` list is empty since #691 and only shrinks, so there are no exceptions: fix the button. The same guard fails CI on any `canOnResource(…, "write" | "delete")` in web code (#708).
- **Mutations declare `onPermissionDenied`** (see Mutation Cache Invalidation).
- **Show a server error through `serverErrorMessage(error, fallback)`** (`utils/permission-denied.util.ts`), in a toast and in `FormAlert` alike, so a refusal reads the same everywhere (#711). A raw `.message` in `toast.error` fails `toast-error-message.guard.test.ts`.

The Views list and page (`CuratedViews.view.tsx`, `CuratedViewDetail.view.tsx`) are the reference adoption.

## Async Job State & Data Locking

Long-running work runs on the shared `jobs` queue (`apps/api/src/queues/`) — file-upload parse, layout-plan commit, connector sync, revalidation, etc. While a job is in flight, **the entities it owns must be treated as read-only across the entire stack**. This keeps the user from racing the worker (e.g., editing a record mid-import, deleting a connector instance whose plan is mid-commit, kicking off a sync against an instance that's still syncing).

### Backend rules

- **One lock model (#769).** A job locks **scopes**, declared per type in `JOB_LOCK_SCOPES` (`packages/core/src/models/job.model.ts`, exhaustive over `JobType`). A scope is one connector entity or a whole connector instance. Sync, import and clear lock their instance; revalidation and bulk geocode their entity; a bulk transform its targets **and its source** (read-dependencies count). The scopes are stored on the row as `jobs.lock_scopes` when it's created. While any **non-terminal** job (`pending` / `active` / `awaiting_confirmation` / `stalled`) holds a scope, everything resolving into it is read-only: the entity's records, field mappings and the entity itself; for an instance, everything under it; for a column definition, every entity that maps it. Lock the scope, not the object classes the job happens to touch: an unlisted dependency (a mapping deleted mid-geocode) is exactly the failure this prevents.
- **Every write goes through `JobLockService`** (`apps/api/src/services/job-lock.service.ts`):
  - **`withUnlocked(target, ctx, tx => …)`** wraps a write. It takes shared transaction-scoped advisory locks on the target's scope keys, checks, and runs the write on that transaction, so a job can't start between the check and the write.
  - **`enqueueExclusive`** is the only way to start a job that locks scopes. It takes exclusive locks, refuses on overlap (`onSameJob: "reuse"` returns an identical running job instead), inserts the row in the transaction and queues it after commit. `JobsService.create` throws for such a type.
  - **`assertNoneRunning`** is a non-atomic pre-check for work worth skipping first (a model call, a remote fetch); the write still re-checks.
  - **`findRunning`** feeds the running-jobs endpoints.
- **The refusal is one `409 ENTITY_LOCKED_BY_JOB`**, with `details.runningJobs` (each with `lockScopes`) and a message naming the job and where it runs ("Revalidation is running on this entity."). There are no per-job-type lock codes; a guard test fails if the retired `BULK_JOB_TARGET_LOCKED` / `REVALIDATION_ACTIVE` reappear. The check is fail-closed by construction: it runs in the write's transaction.
- **Coverage is enforced.** Every non-GET route in `route-authorization.map.ts` declares `locks`: a `target`, the scoped job it `enqueues`, or `none` with a reason. The guard fails one without it. Every agent write tool declares `TOOL_AUTHORIZATION.lock`, and `wrapWithLockGate` runs it under `withUnlocked` (or, for a tool that `enqueues` a job, pre-checks the entities its `entityIdArgs` name), so a refusal is a typed tool result. The gate sits inside the permission gate and **outside the cost gate** (#811): the cost gate is applied first so it wraps innermost, and a refusal is never admitted, charged or counted against the rate window. A race between a running job and a write is a missing lock, not something to guard per row.
- **A delete that outlasts a request goes two-phase (#802).** Entity and connector deletes tombstone everything user-visible in their request (the entity, mappings, tags, group members, curated views) and insert an `entity_data_delete` job row in the same transaction, dispatched after commit (`EntityDataDeleteService`); the job soft-deletes the records in batches and drops the `er__<id>` tables. It locks no scopes: its entities are deleted before it's enqueued, nothing can target them, and lock resolution skips deleted entities. A job that is never queued or runs out of retries is backstopped by the record retention purge's `stranded` scope, which reclaims live records under an entity deleted longer ago than the orphan window.
- **A curated view's columns are pinned while it uses them (#802).** A field mapping a live view projects or filters on can't be deleted (`409 FIELD_MAPPING_DELETE_IN_VIEW`, also for a layout-plan commit that would drop it), and its key can't be renamed while a filter names it (`409 FIELD_MAPPING_KEY_IN_VIEW`); cascading instead would break the view, or widen it to every column when its last projected one went. Each check is only sound under the per-entity **view-dependency lock** (`CuratedViewDependencyService.lockEntities`, namespace `VIEW_DEPS_LOCK_NAMESPACE`): a view create or edit, a mapping delete or rename, and each commit target's reconcile take it, then check, then write, in one transaction. A new path that changes what a view depends on takes it too.
- Worker code itself must not write to the entity through a path that bypasses the lock — the worker IS the holder, so its own writes are fine, but unrelated mutations triggered while the worker runs must be rejected.
- Locks release when the job reaches a terminal status (`completed` / `failed` / `cancelled` — see `TERMINAL_JOB_STATUSES` in `job.model.ts`). No manual unlock paths — but jobs stranded non-terminal by a Redis keyspace loss are reaped to `failed` by the reconciliation sweep (#391, `JobReconciliationService`: BullMQ absence ∧ heartbeat staleness, at boot + every `JOB_STRANDED_SWEEP_INTERVAL_MS`), and `POST /api/jobs/:id/cancel` remains the user's escape hatch.
- **The job-level lock does not cover two passes of the *same* job (#460).** Everything above keys on the job *row*, so it cannot see a BullMQ **stall re-delivery** — which starts a second pass of one job without incrementing `attemptsMade`. Two passes then reap by their own watermarks and the later deletes the earlier's in-flight writes: measured at 34,000 records lost from a 397,960-record layer, on a job reporting `completed` with internally consistent counts. Any operation that reaps by watermark must therefore take `SyncLockService.withInstanceLock(connectorInstanceId, …)` first — a **session-scoped Postgres advisory lock**, chosen over a TTL lease because BullMQ re-delivered precisely *because it guessed wrong* about liveness, and a lease answers that with the same kind of timer. A pass that cannot acquire does no work and reports `superseded` rather than failing. **No reap predicate is an alternative**: "rows this pass did not touch" is correct from each pass's own point of view; the premise that one pass is the only writer is what is wrong.
- **A failed attempt is not a terminal status while BullMQ still holds retry budget (#441).** The worker writes the row and then rethrows so BullMQ can retry; both halves used to run unconditionally, so the row went `failed` with two attempts left — which released the lock on an entity whose worker then wrote ~400K more rows. `statusForFailedAttempt` in `jobs.worker.ts` now writes the non-terminal `pending` when `attemptsMade + 1 < opts.attempts`, and `failed` only when the budget is spent. `UnrecoverableError` is exempt: BullMQ throws it on stall-limit exhaustion, which *voids* the remaining budget rather than consuming an attempt, so it is final on arrival. A processor throws it too, for a condition no retry can change (#774: a sync whose connector, definition or adapter is gone), so the job fails on its first attempt and releases its lock instead of holding it through the budget. A failing read stays a plain error and retries.
- **A job that wrote its data has not failed.** Terminal status reflects whether the *work* succeeded, not whether every best-effort side task did. A sync whose records all landed but whose `er__<id>` mirror cascade failed reports `completed` with `mirrorDegraded: true` on the result (#441/#456) — status describes the data, the result payload describes the degradation. Guard such side tasks in the repository, not per-caller, and keep the degradation on a field something renders: a log line alone is not a surface anyone reads.
- **An attempt that dies without reaching the worker's `catch` still records why — from two complementary hooks (#441, #464).** `worker.on("failed")` catches deaths where a *live* worker receives a failed event, but it runs *inside* a worker process, so a `SIGKILL`ed process cannot run its own, and BullMQ **re-delivers** a stalled job rather than failing it until `maxStalledCount` is exceeded — emitting no failed event at all on the first stall (measured before #464: a worker killed mid-reap left `error` null and `attempts` at 1 across two full executions). That re-delivery case is caught at the *other* end (#464): the resuming execution reads its row before the opening `active` transition and, finding it **still `active`** — a prior execution set it active and died without a terminal/`pending` transition — increments a `lost_executions` column. That start is the one place a re-delivery is knowable, since it neither increments `attempts` nor fires a failed event; the pre-read is **fail-open** (an unreadable row skips the increment rather than sinking a real execution). `attempts` stays the BullMQ attempt count (rendered `N / max` in `JobDetail`); executions get their own field rather than overloading it, and `JobDetail` shows `lost_executions` only when nonzero. The `failed` handler fires for *every* failure, including ones the `catch` already handled, so it must read the row and write only when the status shows the `catch` did not run — otherwise it overwrites a specific error with a vaguer one. Attempt starts also clear the previous attempt's `error` explicitly (`error: null`; Drizzle drops `undefined` from a `SET`, so omitting it keeps the stale text) and record `attempts` 1-based.

- **A job's `metadata` and `result` are its creator's (#692).** Every member may read every job in the org (the Jobs list, lock alerts and job streams on shared objects depend on it), but payloads carry data other rules own (an upload's preview cells, a per-user portal's sample rows). `JobPayloadRedactionService` returns them only to the creator or a caller with unconditional job control (owner/admin, the same rule as cancel); others get the row with `metadata: {}` and `result: null`, and the job-events SSE drops custom payload events for them. A new job type's payload follows this automatically. Don't put data in a job's id/type/status/progress/error that its readers mustn't see.

### Frontend rules (apps/web)

- Every entity-detail view that has running-job exposure must surface the lock state inline. The connector-instance view is the canonical example: render an MUI `<Alert severity="info">` (or a `<Chip>` in tight headers) listing each running job's type + a "started X ago" timestamp, with copy that names the blocked actions ("Sync, edit fields, and delete are paused until the import finishes.").
- Mutations that target a locked entity must be disabled at the UI layer — the action stays visible (so the affordance doesn't disappear) with a **`disable` gate whose reason points at the running job** (see Action Affordances & Permissions). The gate is driven from the same `useAuthQuery` that powers the alert, not from the mutation's own state. The reason comes from `jobLockReason(runningJobs, here)` (`utils/running-job-label.util.ts`), which names the job by core's `JOB_TYPE_LABELS` and says where it runs: this entity, this connector, one of its entities, or an entity using the column definition. The running-jobs endpoints exist for connectors, entities and column definitions; a view whose rows belong to different entities gates each row by the jobs on its own entity (`ColumnDefinitionDetail`'s field mappings).
- The alert auto-dismisses on the SSE terminal event for the job (or via an automatic refetch when the entity's `.root` query invalidates after job completion). Don't poll; the existing `/api/sse/jobs/:id/events` channel is the source of truth.
- Workflows that enqueue a long-running job (commit, sync, parse) own the user's expectations *before* the job starts: the action button should already say "Importing…" / "Syncing…" while the SSE stream is open, and the post-202 navigation should land on a view that shows the lock alert so the user immediately understands what they can't do yet. **The exception is a job that creates its own target** (a file upload's commit creates its connector instance, and a failed job's rollback deletes it). That workflow waits for the job before navigating, and on failure keeps the user in the dialog with the job's error and their input intact (#887). A post-202 navigation would land on a page that no longer exists.

### When you add a new long-running job

1. Add the JobType + per-type metadata/result schemas to `packages/core/src/models/job.model.ts`, its `JOB_TYPE_LABELS` name, its `JOB_LOCK_SCOPES` entry (`[]` when it writes no entity data), and its processor in `apps/api/src/queues/processors/index.ts`; type-check fails until all three exist (#777). The metadata's JSDoc states the scopes. A processor throws `UnrecoverableError` for a condition no retry can change (missing metadata, a missing row), and a plain error for anything a retry could fix.
2. A job with scopes starts through `JobLockService.enqueueExclusive` (the 409 path); its enqueue route declares `locks: { enqueues: … }` in the route map.
3. Every entity-detail view that could surface this job adds it to its lock-state query (or extends an existing aggregate query that returns "running jobs for this entity").
4. The processor's terminal payload (the `result` field) carries enough information for the SSE consumer to refresh its caches without a full refetch loop — same as `file_upload_parse` does today.

## Tool Cost Control (apps/api)

Tool spend is **server-enforced**, never prompt-enforced (a cost gate the agent can't opt out of — per the standing "safety/confirmation gates get server enforcement, not prompt instructions" rule). Every tool call routes through a build-time wrap in `ToolService.buildAnalyticsTools` (`wrapWithCostGate`), which decorates each tool's `execute` with a two-phase charge (#183): `CostGateService.checkAdmission` runs pre-flight (no charge — a denial returns before the tool runs) and `CostGateService.commitCharge` runs only **after** `execute` resolves successfully, so a thrown call is never charged. Both phases are keyed by the tool's declared `costHint` (`free | metered | expensive` on `ToolCapability`) and the org's `TierPolicy` (#172). Async-job tools (`resultKind: "progress"`) defer the commit to their job processor, charging on job success.

- **Who-pays rule.** Units meter *application*-incurred cost only. **Built-in** tools that hit a Portal-paid third party or heavy compute (`web_search`→Tavily, GIS `geocode`) are charged against the org's per-cost-class allocation. **Custom/webhook** tools are org-hosted → **`resolveCallCost` returns 0, never charged**; their `costHint` is surfaced to the agent as *advisory* description text only (there's no Portal cost to enforce). See `docs/CUSTOM_TOOLPACK_INTEGRATION.md`.
- **`free` is immune** — never charged, never denied, never rate-limited (even under an exhausted quota).
- **Where state lives.** The durable per-org usage balance + Settings display are #172 (`usage` table, `UsageService`). The gate *charges* it (`UsageService.tryCharge`, an atomic conditional UPSERT — quota) and a Redis fixed-window counter (rate). Denials return a **typed tool result** (`TOOL_USAGE_RATE_LIMITED` / `TOOL_USAGE_QUOTA_EXCEEDED`), never a throw, so the agent relays them. Infra errors **fail open**. See `docs/TOOL_COST_GATE.spec.md` (#169).
- **A guard test asserts every tool (built-in and custom) is wrapped** — a new tool-construction path that bypasses the gate fails CI.

## Workflow Module Pattern (apps/web)

Multi-step user workflows (e.g., file upload, data import wizards) live in `apps/web/src/workflows/<WorkflowName>/`. Each workflow is a self-contained module with a strict internal structure:

```
workflows/
  <WorkflowName>/
    index.ts                            # Barrel exports
    <WorkflowName>.component.tsx        # Container (hooks + state) and pure UI component
    <StepName>Step.component.tsx         # Per-step presentational components
    utils/
      <feature>.util.ts                 # Hooks, state machines, helpers
    __tests__/
      <WorkflowName>.test.tsx           # Unit tests for the workflow
      <StepName>Step.test.tsx           # Unit tests for individual step components
    stories/
      <WorkflowName>.stories.tsx        # Storybook stories for the workflow UI
```

### Rules

- **Components** (`*.component.tsx`) go in the workflow root — these are the UI pieces (container, step panels)
- **Hooks and helpers** (`*.util.ts`) go in the `utils/` subfolder — these are the data-fetching, state management, and business logic pieces
- **Tests** (`*.test.tsx`) go in the `__tests__/` subfolder — co-located with the workflow, not in the top-level `src/__tests__/`
- **Stories** (`*.stories.tsx`) go in the `stories/` subfolder — co-located with the workflow, not in the top-level `src/stories/`
- **Container vs. UI**: Each workflow exports both a container component (wires hooks) and a pure `*UI` component (props-only, no hooks) for Storybook and testing. Naming and file-shape follow the [Component File Policy](#component-file-policy-application-wide): the pair lives in one file, UI is suffixed `UI`, implementation is unsuffixed.
- **Barrel export** (`index.ts`) re-exports the public API: container, UI component, UI props type, and hooks

### Stepper Validation

- Each step that collects user input must define a Zod schema in `utils/<feature>.util.ts`
- The container must call the step's validation function before advancing to the next step (`onNext`)
- If validation fails, the step must display per-field errors and block navigation
- Reference implementation: `workflows/CSVConnector/utils/csv-validation.util.ts`

### Reference Implementation

`workflows/CSVConnector/` — CSV file upload workflow with 4-step stepper

## Module Pattern (apps/web)

Large-scale reusable building blocks live in `apps/web/src/modules/<ModuleName>/`. A module is **structurally identical to a workflow** but is **context-agnostic**: it is intended for reuse across multiple components and/or workflows rather than owning a single end-to-end user flow. Apply all the rules below from the Workflow Module Pattern — same folder layout, same container + pure-UI split, same test and story co-location, same barrel `index.ts` — substituting "module" for "workflow".

```
modules/
  <ModuleName>/
    index.ts                            # Barrel exports — the public surface consumers embed
    <ModuleName>.component.tsx          # Container + pure UI component
    <StepName>Step.component.tsx         # Sub-panels (if multi-step)
    utils/
      <feature>.util.ts                 # Hooks, state machines, helpers
    __tests__/
      <ModuleName>.test.tsx
      <StepName>Step.test.tsx
    stories/
      <ModuleName>.stories.tsx
      <StepName>Step.stories.tsx
```

### When to use a module vs. a workflow vs. a component

- **`components/`** — small, general-purpose UI primitives (button variant, form alert, chip).
- **`modules/`** — large, self-contained, reusable building blocks. Context-agnostic: no knowledge of connectors, routes, or specific features. Consumers seed them with inputs and read back emitted state. May be multi-step internally but do not own a user journey.
- **`workflows/`** — end-to-end, context-specific user flows (e.g., `FileUploadConnector`). Own routing, entry/exit, commit actions. May embed one or more modules.

**Promote to a module when**: the block is shared by two or more consumers (workflows, views, or other modules), or is planned to be; it has no single "owning" user flow; it knows nothing connector- or feature-specific.

### Reference Implementation

`modules/RegionEditor/` — spreadsheet region-drawing editor embedded by file-upload and cloud-spreadsheet connector workflows.

## Database Schema Workflow (Dual-Schema)

This project enforces a dual-schema approach — Zod models in `@portalai/core` and Drizzle tables in the API. Compile-time type assertions prevent drift.

### Adding a new table

1. **Define Zod model** in `packages/core/src/models/<entity>.model.ts` — extend `CoreObjectSchema`
2. **Define Drizzle table** in `apps/api/src/db/schema/<entity>.table.ts` — use `baseColumns`
3. **Generate drizzle-zod schemas** in `apps/api/src/db/schema/zod.ts` — `createSelectSchema` / `createInsertSchema`
4. **Add type guards** in `apps/api/src/db/schema/type-checks.ts` — bidirectional `IsAssignable` checks
5. **Generate & apply migration** — `npm run db:generate -- --name <descriptive-name>` then `npm run db:migrate`

If either side is updated without the other, **the build fails**.

### Adding a system column definition (or any per-org seeded row)

`SYSTEM_COLUMN_DEFINITIONS` (`apps/api/src/services/seed.service.ts`) is seeded by `SeedService.seedSystemColumnDefinitions`, which runs **only at org provisioning and after a reset**. Nothing re-runs it for an organization that already exists, so **an entry added to that array reaches new orgs only** — every existing org keeps the catalog it was provisioned with.

A new entry therefore ships with **two** things:

1. The array entry, and
2. a **data migration that inserts it for every existing organization** — `apps/api/drizzle/0080_backfill-geospatial-column-definitions.sql` is the template. Cross-join `organizations`, and repeat the partial unique index's `WHERE deleted IS NULL` inside the `ON CONFLICT` (a partial index is only matched by an `ON CONFLICT` that restates its predicate) so the migration is a safe no-op on orgs that already hold the key. Mark the backfill with a `-- backfill:system-column:<key>` comment per key (as `0080` now does). Write `created_by` as **`portalai_system_id()`**, never 0080's literal `'SYSTEM'` (#952): the principal is the environment's `SYSTEM_ID` (prod's is a UUID), which every migration runner passes as the `portalai.system_id` setting. `lint:migrations` fails a new migration with a literal `'SYSTEM'`/`'system'`; a `'system'` that isn't a principal (a policy `kind`) carries `-- principal-literal-ok: <reason>`.

**This is now mechanically enforced (#581).** A backfill-coverage test (`apps/api/src/__tests__/services/seed-backfill-coverage.test.ts`) fails CI if a `SYSTEM_COLUMN_DEFINITIONS` key is neither in the pre-guard baseline nor proven by a `-- backfill:system-column:<key>` marker in some `drizzle/*.sql`. Adding a key without the paired backfill therefore fails the build — it cannot silently strand existing orgs on upgrade the way #316 did. This is not hypothetical bookkeeping: #316 added three geospatial definitions with a schema-only migration and stranded four app-dev orgs, which is what #414 had to repair. The same rule applies to any table seeded per-organization rather than globally — global seeds (tiers, connector definitions) are covered by `SeedService.seed()` and `portalops db seed`, which are safe to re-run.

### Ownership & provenance (#641)

Ownership is `createdBy`, and authorization reads nothing else. Every object falls into one of three categories:

- **Platform seed or provisioned default.** `createdBy = SystemUtilities.id.system`, which members read through the `created_by_system` condition. This covers tiers, connector definitions, system column definitions, system roles and policies, and the defaults provisioned into a new org (the Sandbox connector, the Administrate and Playground stations). Housekeeping writes (seats, billing, tier grants) and platform materializations (wide-table columns, dissolve geometries) use it too.
- **Session-generated.** An object the agent creates in a portal session is owned by the **prompting user** (`createdBy = caller`) and records the session as `sourcePortalId`, on `connector_entities`, `field_mappings`, `entity_records`, `roles`, `permission_policies` and `groups`. It is provenance only: it never changes who owns, sees or can share the object. The web derives the "Created in a portal session" chip with `isSessionGenerated` from `@portalai/core` (a record the agent created before #641 counts through `origin = 'portal'`).
- **User-created.** `createdBy = caller`, `sourcePortalId = null`.

Never reach for the system principal on an object a user or an agent session created: it makes the object system-owned, so its creator loses `created_by_caller` and can't share it. A job acts as its creator (`resolveJobActor`), never a phantom `"SYSTEM"`.

`system-principal.guard.test.ts` enforces this:
- the system principal appears only in its `ALLOWED_SYSTEM` files, each with a reason, and the list only shrinks;
- every tool in `SESSION_CREATING_TOOLS` is built with the session's `portalId`;
- the authorization files never read `sourcePortalId`.

A new tool that creates one of these types joins `SESSION_CREATING_TOOLS` and writes `sourcePortalId`. A new type a session can produce gets the column, the model field, and a chip.

### Indexing and ordering a table that will grow (#433)

`created` is the default `sortBy` for **every** paginated list in the app (`usePagination`'s `defaultSortBy`), and before #433 **no table in the schema indexed it**. Every list endpoint was doing a full sort; it was only visible on `entity_records` because that was the only large table. Two rules follow, and they apply to any table that can grow:

- **Index the scope + sort key + tiebreaker**, partial on the soft-delete guard: `(<scope>, created, id) WHERE deleted IS NULL`. Scope column first so one tenant/parent is a contiguous range, then the sort key, then `id`. Without it, `WHERE scope = ? ORDER BY created LIMIT 10` cannot stream — Postgres materializes every matching row and sorts. On 283K rows that measured **14,635ms vs 86ms**.
- **Every paginated `ORDER BY` ends in a unique tiebreaker.** Ties otherwise come back in an undefined order, and paginating over an undefined order **repeats and skips rows**. This is not exotic: `synced_at` had exactly *one* distinct value across 283K rows. `base.repository.findMany` and `entity-records.repository`'s clause builder both append `id` automatically — a hand-rolled `ORDER BY` must too.

Related: `NULLS LAST` is emitted **only for nullable sort columns**. A plain btree serves `ASC NULLS LAST` and `DESC NULLS FIRST` but never `DESC NULLS LAST`, so adding it to a `NOT NULL` column changes no rows and costs the index (3,294ms vs 15.7ms).

**Deep pagination cannot be fixed by indexing.** The planner abandons the sort index once `OFFSET` is large and falls back to a spilling hash join — measured 21ms (keyset seek) vs 24,457ms (`OFFSET`) at the same position, *both* ordering by an indexed column. A list that can get big pages by keyset cursor (`usePagination`'s `mode: "keyset"`); `offset` stays valid and is fine while a table is small. A keyset endpoint also honours `reverse=true` (#649): the toolbar reaches the last page by walking the mirror ordering, and since NULLs sort last in both directions, flipping `sortOrder` isn't a mirror. Order through `keysetOrdering(sortOrder, reverse)` and match a cursor's `reverse` like its `sortBy`/`sortOrder`.

**A per-record lookup inside a hot loop degrades quadratically; batch it (#440).** Having the right index is not enough if you probe it one row at a time. `entity_records` has a partial unique index on `(connector_entity_id, source_id)`, yet the sync loop's per-record change-detection read still collapsed once statistics went stale: the planner chose a *different* index and left `source_id` as a residual `Filter`, re-examining every row already written for that entity — **36.015ms per record, growing with each insert**. Batching the same predicate into one `source_id = ANY(…)` of 1000 measured **1.108ms for the whole batch**, because both columns then land in the `Index Cond` and nothing is left to filter. Staleness is structural, not bad luck: autoanalyze fires at `50 + 0.1 × reltuples`, so a 2.4M-row table needs ~236,000 modifications and a single large sync crosses that at most once. The repositories' batch primitives (`findBySourceIds`, `upsertManyBySourceId`, `bulkUpdateSyncedAt`, `wideTable.upsertMany`) all chunk internally — calling them with a one-element array is the bug.

**A soft-deleted table needs a retention policy, and the tombstone side needs its own index (#442).** Soft delete is the default here — every `base.repository` read excludes rows whose `deleted` is set — so tombstones accumulate silently, and the cost is not disk. They count toward `reltuples`, which is what sets the autoanalyze threshold above, so a table that is 77% tombstones (measured: 3.92M of 5.12M rows, 8 GB) raises its own analyze threshold and spends most of every large write on stale statistics. That closes a loop with the paragraph above: tombstones → mis-planned syncs → longer runs → more failures → more tombstones.

Two rules follow for any table that soft-deletes at volume:

- **Give it a purge.** `entity-record-retention-purge.processor.ts` is the pattern (and `ledger-retention-purge.processor.ts` before it): a repeatable job on the `maintenance` queue, a batch-drain loop that terminates on a zero rowcount, env-configured windows, and the run summary as the BullMQ return value, so the job's `returnvalue` records what it did. (`GET /api/admin/maintenance` used to surface it; #685 removed it as an unauthorized cross-tenant route. An operator view belongs in `portalops`.) Delete by `IN (<subquery>)` rather than an id list marshalled through Node — the ids stay server-side, which sidesteps the `sql.join` overflow above by construction.
- **Index `deleted`, partial on `deleted IS NOT NULL`.** Every *other* index carries `WHERE deleted IS NULL`, so between them they exclude exactly the rows a purge reads. Without it a `LIMIT`-batched purge gets **slower as it drains** — surviving matches thin out, so each batch scans further for its rows. Measured 1,664 ms for a tail batch against 0.089 ms with the index. The dense head of the drain stays a sequential scan and the planner is right about that: when most rows qualify, finding the batch immediately beats an index scan plus that many heap fetches.

**Classify the tombstone from data you already have.** Retention usually wants different windows for different reasons-for-deletion, and the reflex is a `deleted_reason` column — which cannot be backfilled, because nothing recorded why the existing rows died. Prefer a discriminator derivable from the schema: #442 splits on whether the row's parent is *also* soft-deleted, which separates "nothing can ever reference this again" from "a human might still want it back" for free, and applies correctly to rows already on disk. Check for one before adding a column.

**Don't assert query plans in the test suites.** The corollary, learned the hard way on the same ticket. A plan guard was written for the above and had to be deleted: the integration fixtures hold ~2,000 rows, where Postgres correctly prefers a sequential scan both before *and* after `ANALYZE`, so the assertion failed permanently while proving nothing about the 400K-row case it was written for. Plan choice is a function of table size and statistics, neither of which a test fixture reproduces. Assert **correctness** in tests (right rows, right counts) and keep plan evidence as a recorded measurement against a production-sized database.

### Adding a new repository

Extend `Repository<TTable, TSelect, TInsert>` in `apps/api/src/db/repositories/`. The base class provides `findById`, `findMany`, `count`, `create`, `createMany`, `update`, `updateWhere`, `updateMany`, `softDelete`, `softDeleteMany`, `hardDelete`, `hardDeleteMany`. All reads/updates automatically skip soft-deleted rows (`deleted IS NOT NULL`).

## Domain Model Pattern (packages/core)

Models follow a layered schema → class → factory pattern:

1. **Zod schema** — `CoreObjectSchema.extend({...})` defines fields and validation
2. **Model class** — `extends BaseModelClass<T>` with `toJSON()`, `validate()`, `update()`
3. **Model factory** — `extends ModelFactory<T, M>` with `create(createdBy)` method

Reference implementation: `packages/core/src/models/user.model.ts`

## API Style Guide

- **Services**: Export classes with static methods, not loose functions
- **Logging**: Log at route, service, and database layers using Pino logger
- **Request validation**: Middleware with typed `Request` interfaces. A body or query is `safeParse`d against its `@portalai/core/contracts` schema, and a failure answers `invalidPayload(code, label, parsed.error)` (`utils/zod-issue.util.ts`): `400 <DOMAIN>_INVALID_PAYLOAD` for a body and `<DOMAIN>_INVALID_QUERY` for a query, the first failing field in the message, the first 20 Zod issues in `details.issues` and their total in `details.issueCount` (#745; capped, with long unknown-key lists cut, so the response and its log line can't scale with the body). A rule a query field must meet (an allowed `sortBy`, a required id) goes in the schema, not in a check after it. Request-body schemas are **`.strict()`**, so an unknown key is a 400 naming it rather than a field the route silently drops; put `.strict()` on the inner `z.object` before any `.refine`. A body `express.json()` can't parse never reaches a route: a POST, PUT or PATCH body that isn't `application/json` is a `415 REQUEST_UNSUPPORTED_MEDIA_TYPE` from `json-body-only.middleware.ts` (#775, mounted after `cors()` so the SPA can read it), since otherwise a form-encoded body would arrive as `{}` and pass a strict schema with every key dropped. A request with no body still reaches its route as `{}`, whatever the method: Express 5 leaves `req.body` undefined there, and `empty-body.middleware.ts` (#897, mounted after `rejectNul`) restores Express 4's `{}`. The query parser is Express 5's default `simple`, so a query key stays flat (`?a[b]=c` is the key `"a[b]"`) and no route may read a nested query. Route files type `req` with `Request` from `types/request.ts` (string params; no route may register a `*` wildcard, which a guard test enforces). **No string may carry U+0000** (#805), since no Postgres `text` or `jsonb` value can store one and it used to fail at the database as a route's 500. `reject-nul.middleware.ts`, mounted after `json-body-only`, refuses a NUL in a body, route param or query with `400 REQUEST_INVALID_CHARACTERS` and `details: { location, path }`. A base64 `?filters=` expression hides it from that check, so `parseFilterPayload` refuses one too. Agent tool input gets the typed result `TOOL_INPUT_INVALID_CHARACTERS` from `input-character-gate.service.ts`, which wraps outside the cost gate so a refusal is never charged. Data the user didn't type is stripped instead (`stripNulDeep`, `utils/nul-character.util.ts`): the workbook cache's session writer, Google Sheets sync, REST sync and bulk-transform tool results strip on ingest and report `nulStrippedValues` on the job result, and webhook-staged rows (`rejectNul` skips that route's body) and assistant message blocks are stripped before they're stored. A new ingest path strips the same way. `strict-request-bodies.test.ts` (core) sweeps every exported `*BodySchema`/`*RequestSchema` and fails on a loose one unless its `LOOSE` list records why. A route-specific check that must outrank the schema (column-definition's `422 COLUMN_DEFINITION_KEY_IMMUTABLE`) runs before the parse. `invalid-request-code.guard.test.ts` fails CI on a hand-built `new ApiError(400, …)` inside an `if (!x.success)` branch or carrying `issues`; its allowlist is empty. It also fails CI on any `<schema>.parse(req.query | req.body | req.params)` in a route (#756): the throw lands in the route's `catch` and becomes a 500, which is how a malformed list query used to answer `500 *_NOT_FOUND`. Hand-written *semantic* checks (a duplicate, an unknown reference) keep their own messages
- **Response validation**: Validate payload structure before sending
- **Error handling**: Use `ApiError` class with `next(error)` — never send error responses directly. The one exception is an OAuth connector's `/callback` (#924): the popup needs an HTML page, not JSON, so it answers every failure through `answerOAuthCallback` (`utils/oauth-callback-html.util.ts`), which does what the global handler would (DB-cancellation mapping, `req.log`, the 500 rule, and fixed copy for a 502's provider text) A **500's message never reaches the client** (#687): `HttpService.error` answers it with `Internal server error`, keeping the `code` and an authored `recommendation` and dropping `details`, and the catch-all logs the original. So a caught DB error's text is safe to wrap, but put anything the user needs in a 4xx, or in a 502/503 written for them (those pass through)
- **Authorization (#685, #692)**: every route (mutations, SSE **and reads**) authorizes **server-side** and is classified in `apps/api/src/__tests__/config/route-authorization.map.ts`. The guard test fails CI on an unclassified or stale route. Reads were added by #692, whose first inventory found by-id GETs that returned another org's rows. The rules:
  - **Resolve the caller from the request.** That means `getApplicationMetadata`, on SSE too (after `sseAuth`). Never trust an `organizationId` or user id from the body.
  - **Load the object org-scoped first, reads included.** `PermissionSet` doesn't see orgs, so without the row's org check an owner or admin of *any* org passes a bare `can`. Lists filter by org **and** `visibilityPredicate`; a by-id read checks org **and** `can("resource.read")`, else 404.
  - **Then check the verb on the object itself.** `PermissionService.check(ctx, "resource.<verb>", {type, id, createdBy})`. A create checks the type's create rule: owned `{type, createdBy: userId}`, or class `{type}` for owner/admin-only types. An object a create only references (a group member's entity, a curated view's entity, a field mapping's column definition, #832) needs read, not write; changing a reference re-checks it, resending the stored one doesn't.
  - **Objects and parts (#829).** Read means read only, and write must be granted explicitly. **Parts have no permission of their own:** records and field mappings are an entity's data and schema, so read on the entity reads every one of them, and write on it creates, edits and deletes any of them (whoever created it) and covers import, revalidate, clear, bulk geocode and bulk transform. `entity_record` and `field_mapping` aren't permission types, so no policy names them; their `createdBy`/`sourcePortalId` are provenance only. Row-level scoping is a curated view's job. **An object inside an object follows the directory rule:** creating or deleting an entity also needs `write` on its connector instance, and editing it needs only its own `write`. The pairs live in core's `PART_OWNERS` / `OBJECT_CONTAINERS`; `ParentAccessService` checks them for the routes, `ObjectCapabilitiesService.attachParts` / `attachContained` and the agent permission gate alike (an unreadable entity or connector is 404, a read-only one 403). An existing part's entity comes from its stored row, never from input. Agent tools on parts are `parts` descriptors naming entity ids (`objectPaths`) or part ids (`partType`), and an entity create names its connector (`containerPaths`); core's schema refines enforce it, and the gate answers `TOOL_TARGET_NOT_FOUND` / `TOOL_PERMISSION_DENIED` with the same split. There's no carve-out for system-owned objects: a default member reads the Sandbox connector and demo entities but can't write them.
  - **A curated view conveys its projection (#829).** Reading a view reads its projected columns and rows; a share writes only `read curated_view`. Choosing a view's columns needs read on its entity.
  - **Other child rows** (group member, tag assignment) are authorized through their parent, for reads as well as writes: the parent must be in the org and readable, writable for a write, and the child must belong to it.
  - **Unreadable == absent (404).** Readable but not permitted is 403.
  - **The shared loaders** are `PortalAccessService`, `ConnectorInstanceAccessService`, `FileUploadAccessService` and `ObjectAccessService`. A by-id write, delete or share on a row the route already loaded goes through `ObjectAccessService.loadForVerb` (#713), which answers the route's 404 before any 403; a hand-written org compare + verb check skips the read step and leaks existence. Hiding a UI action is never a substitute (#684).
- **Request DB work is cancellable, and the pool is shared (#698)**: the API has one 10-connection pool, shared with the in-process workers, so one route's expensive queries can stall every other route. `client.ts` instruments it (`db/request-cancellation.util.ts`). By default (`"before-start"`) a request's queries are cancelled only **before it has started DB work**: when the client disconnects, or when its first query waits longer than `DB_ADMISSION_MAX_WAIT_MS` (30s) for a connection, which fails with `503 DB_ADMISSION_TIMEOUT` and no write applied. Started work is never cut between two writes. A **read-only** route whose work is safe to stop mid-statement opts into `setDbCancelPolicy("always")`. Map tiles are the reference: their txns always roll back. Expensive per-request DB work goes behind an `AdmissionGate` (`utils/admission-gate.util.ts`: bounded concurrency + per-org share + bounded queue/wait) and answers overload with a typed `503` + `Retry-After`, not an unbounded wait. The tile gate (`MAP_TILE_BUSY`) is the reference. Map tiles also have their **own per-user rate-limit bucket** (#705, `AUTH_TILE_RATE_LIMIT_PER_MIN`), mounted in `protected.router.ts` ahead of the API limiter, because a pan fans out dozens of tile requests and on the shared bucket that throttled the whole app. It refuses with its own `429 MAP_TILE_RATE_LIMITED`, logged at warn like `MAP_TILE_BUSY`; the API bucket's `API_RATE_LIMITED` stays an error, since that is a runaway client. A backoff hint goes in `details.retryAfterSeconds`, and `HttpService.error` turns it into the `Retry-After` header, so never set that header by hand.
- **Error codes**: Add to `ApiCode` enum in `src/constants/api-codes.constants.ts`, format: `<DOMAIN>_<FAILURE>`
- **Permission refusals name the permission, never a role (#711)**: policies govern permissions; roles and groups only package them, and a custom policy, a group or a direct grant can give anyone any permission. A refusal throws `permissionDenied(action, object)` (`services/permission-refusal.ts`): `403 PERMISSION_DENIED`, message "You don't have permission to manage billing." There are no role-named codes. Only a rule that is *about* roles (owner/admin assignment, `MEMBER_ROLE_ASSIGNMENT_RESTRICTED`) may name them. The same goes for hints, help, OpenAPI descriptions and the agent prompt: say what access is needed ("Needs `member.invite`"), not who by role. `permission-copy.guard.test.ts` (api and web, which also scans `packages/core/src/content`) fails CI on role-framed phrasing; the API allowlist holds only that role rule.
- **OpenAPI annotations**: Every route handler must carry a `@openapi` JSDoc block above it. The block declares the route path, method, tags, security scheme, parameters, request body schema, and per-status response schemas. SSE endpoints declare `text/event-stream` as the response content type and reference the event's payload schema.

  Request bodies, payloads, and response shapes are referenced by `$ref` against components registered in `src/config/swagger.config.ts`, **not** spelled inline. Adding a new route generally means: (a) register the shape(s) under `components.schemas` (often `z.toJSONSchema` from the source Zod schema), and (b) refer to them via `$ref: '#/components/schemas/<Name>'` in the route's JSDoc. Inline shapes are reserved for tiny one-off `properties` that exist nowhere else; if you'd reuse a shape twice, register it.

  The annotations feed the OpenAPI document (Swagger UI at `http://localhost:3001/api/docs`, raw spec at `/api/docs/spec`); a route without `@openapi`, or one that re-spells a shape inline that's already a registered component, is a missing-docs bug, not "deferred."

### Include / Join Convention

Routes are **not** responsible for join logic. The router's job is to intake an `include` query parameter, parse it, and pass the resulting array to repository methods. The repository layer handles the actual joins or batch-loading. This pattern applies primarily to **GET requests** (list and detail endpoints).

#### URL Standard

Standard query parameters for list endpoints: `limit`, `offset`, `sortBy`, `sortOrder`, `search`, `include`. The specific values accepted by `include` are determined at an endpoint level — each endpoint defines which relations it supports. Additional custom parameters (single strings or comma-separated) are allowed per endpoint.

```
/api/resource?include=<comma,separated,attrs>&limit=10&offset=0&sortOrder=asc&sortBy=created&search=keyword
```

#### Router Layer

Parse `include` from the query string and pass to the repository:

```typescript
const include_ = req.query.include?.split(",").map((s) => s.trim()).filter(Boolean) ?? [];
```

#### Repository Layer

Repository methods accept `include` as an option. Pagination values are always optional:

```typescript
repository.findMany(where, { include, ...opts })
repository.findById(id, { include, ...opts })
repository.findByCustom(customValue, { include, ...opts })
```

Concrete repositories extend `ListOptions` with `include?: string[]` and override `findMany` (or add custom finders) to handle the join/batch-loading logic. Two implementation patterns are used:

1. **LEFT JOIN** — for 1-to-1 relations (e.g., `connectorDefinition` on `connectorInstances`)
2. **Post-query batch-loading** — for 1-to-many relations (e.g., `fieldMappings` on `connectorEntities`)

## Authentication

- **Frontend**: Auth0 React SDK — `useAuth0()` for login. All authenticated API calls go through the SDK (`sdk.<domain>.<action>()`) built on `useAuthMutation`/`useAuthQuery`; see *API Calls & SDK Helpers (apps/web)* above.
- **Backend**: Auth0 JWT middleware — `Authorization: Bearer <token>` header on all `/api/*` routes
- **Protected routes**: Frontend routes wrapped in `AuthorizedLayout` require authentication

## Routing (apps/web)

TanStack Router with file-based routing in `apps/web/src/routes/`. Route tree auto-generates on save. Create routes with `createFileRoute`, protect them by nesting under `_authorized`. **The route id is a string literal** (`createFileRoute("/views")`, never an `ApplicationRoute` member or a constant): the generator rejects anything else. The dev server only logs that rejection and the tree silently stops updating, so web's `build` regenerates the tree first through `scripts/generate-routes.mjs`, which fails on it (#899). **Commit `routeTree.gen.ts`** with the route change: Static Checks fails when the build changed the tree. **A route file exports only its `Route`** (type-only exports aside): the router plugin can't move an exported component into the route's lazy chunk, including one the route component only renders, so it ships in the main bundle with its views (#1109). Private components split fine. A test that needs the component renders `Route.options.component`, or registers the route under a root when it reads `Route.useSearch()` (`AcceptInvitationPage.test.tsx`), and `route-exports.guard.test.ts` fails CI on any other export.

### Addressable sections (`?tab=` / `?category=` / `#…-entry-<slug>`)

A view whose sections are linked to **from elsewhere** makes those sections addressable rather than holding them in component state. Two shapes exist, and the difference is deliberate:

| | Settings (#284) | Help (#365) |
|---|---|---|
| Direction | **Read-once** — seeds the tab at mount; clicking a tab does not rewrite the URL | **Two-way** — the URL *is* the state; clicks rewrite it, the back button works |
| Why | One inbound link (`UpgradeLink` → billing); nothing links *out of* a Settings tab | Help is linked to from the app, and #367's assistant cites specific entries |

For a new addressable view, follow the Help shape (`utils/routes.util.ts` → `HelpTab` + `HELP_TAB_INDEX` + `normalizeHelpSearch`):

- **One sanitizer owns the rules.** `validateSearch` on the route calls it, and the view calls it again on what it reads. Cross-field rules (a category that belongs to the *other* tab) live there, so there is one answer to "is this a valid address".
- **Fail open, never throw.** An unknown tab, an unknown category, a mismatched pair, or an anchor naming a deleted entry degrades to the working default page. Stale links and content churn are normal, not exceptional.
- **Read the location, not the match.** The container reads `useRouterState({select: s => s.location.search})`. `useSearch({from: …})` and `useSearch({strict: false})` both require a route match, so the view crashes anywhere it renders off-route — including the shared test router, which registers no file routes.
- **`to` is a string literal, never the `ApplicationRoute` enum**, wherever a typed `search` is passed — the enum member type defeats TanStack's search-param inference. Pair a router `Link` with `MuiLink component="span"`; `component={Link}` erases the generic. Both recorded in `UpgradeLink.component.tsx`.
- **History intent:** a tab/destination change **pushes**; an exploratory filter (category chip) **replaces**, so toggling doesn't bury the previous view behind repeated back presses.
- **Entry anchors** are `#<surface>-entry-<slug>`, slugged by `contentEntrySlug` from `@portalai/core/content` — the same function the API uses to build Help links, because a slug in a URL is a contract, not a display detail. Help → Version history (#1128) anchors a release as `#version-history-entry-<slug>`, slugged by `releaseVersionSlug` (`1.4.0` → `1-4-0`); the update banner's See what's new links there. An anchor is the most specific address there is: it outranks both the tab param and any category filter that would hide its entry.
- Sections reached by anchor must be **controlled** (`expanded` + `onToggle`), not `defaultExpanded` — an already-mounted accordion ignores a later expansion request, which reads as a link that scrolls to a closed entry.

The Help **search box** is deliberately *not* in the URL: user-typed text brings debounce and history-spam decisions, and no user text, entity id, or org id belongs in a shareable address.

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

## Dialog & Form Test Checklist (apps/web)

Every new dialog must have tests covering:

- Renders title and content when `open={true}`
- Does not render when `open={false}`
- Calls `onSubmit`/`onConfirm` on button click
- Supports Enter key submission: a real key press (`user.type(field, "x{Enter}")`, or `pressEnter(element)` from `test-utils`), never `fireEvent.submit`, which dispatches the submit directly and passes even when Enter does nothing (R5 fails CI on it). Press Enter where a user can: in an enabled field, or on the focused confirm button of a dialog with no text field. In a dialog that auto-focuses, wait for that focus to land first, or it takes focus back mid-test
- Can't be closed while `isPending={true}` (Escape, Cancel and the close button do nothing)
- Has no axe violations when open, and with a `serverError` showing: `await expectNoAxeViolations(await screen.findByRole("dialog"))` (the dialog portals out of `container`; R6, and `component-axe.guard.test.ts` for every component)
- Leaving an empty required field for Cancel doesn't show its error; Cancel still closes
- Calls `onClose` on Cancel click
- Shows loading state when `isPending={true}`
- Renders `<FormAlert>` when `serverError` is provided
- Does not render `<FormAlert>` when `serverError` is null
- Displays field-level validation errors on invalid submit
- `aria-invalid="true"` is set on invalid fields
- `required` attribute is present on required fields

Tests use ESM dynamic imports with `jest.unstable_mockModule` for SDK mocks. The test render utility (`__tests__/test-utils.tsx`) accepts an optional `queryClient` for verifying cache invalidation via `jest.spyOn(queryClient, "invalidateQueries")`.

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

Notes:

- **Skip or condense artifacts when proportionate.** A one-line typo fix or a localized bug with a clear reproduction goes straight to implementation — no docs at all. A small-but-real ticket takes the **condensed path** (one combined doc — see below). Anything that touches more than one package, introduces a new pattern, or changes a contract produces the full artifact set and runs the full review chain. The call is made at ticket time (`## Sizing`) and revisited at discovery if it was wrong.
- **Phase = commit, not PR.** The phases exist to (a) break work into single testable units and (b) keep each commit reviewable on its own. They do **not** mean separate PRs.
- **When to split a feature across multiple PRs.** Only when context-window management forces it — features so large that a single AI-assisted session can't hold the implementation in context end-to-end. Each split PR ships a complete, testable slice (its own branch off `main`, its own ticket reference, `Closes #N` on the final slice). For human-driven work, "too big" is rarely the reason — prefer one PR.
- **Doc artifacts live in `docs/`** with the existing suffix convention (`.discovery.md`, `.spec.md`, `.plan.md`, `.smoke.md`, `.adversarial.md`, `.condensed.md`). For multi-PR features, the plan doc names the slices and the slice mapping appears in each PR's body.
- **Phase docs are ephemeral, and the suffix is what says so (#419).** Those six suffixes mark a per-ticket working artifact, and every one is swept; a doc with **no** suffix is a durable reference (the CLI operations charter, the custom-toolpack contract, `LOCAL_DEVELOPMENT.md`, the runbooks) and is maintained indefinitely. **Starting a feature ticket sweeps `docs/` of leftover phase docs** — `/discovery` does it as its first action when the Issue Type is `Feature`, so the tree never accumulates. Bugfixes don't sweep; their write-ups live until the next feature. Nothing is lost: `git log --diff-filter=D -- docs/` finds a deleted doc and `git show <sha>:<path>` reads it, with the ticket, branch and PR carrying the context. This is why **a stale `docs/` citation in a source comment is acceptable** and `lint:doc-pointers` exempts ephemeral suffixes — it gates the durable set only. `docs/` was 335 files / 5.8 MB before this rule existed.
- **The issue body holds the index.** As each doc commits, edit the issue to append the link. The issue is the canonical entry point for anyone catching up on the work.
- **Project-board card movement.** `Todo` → `In Progress` when the first commit lands on the branch (whichever phase it is). `Done` is set automatically when the PR with `Closes #N` merges.

### Ticket kinds & body templates

Every ticket is one of three kinds, each with a codified body shape (`/ticket` scaffolds them; `/epic` owns the third):

- **Feature** — a PRD: `## Why` → `## Deliverables` (checklist) → `## Acceptance criteria` (externally-observable) → `## Out of scope` → `## Sizing` → `## References`.
- **Bugfix** — a reproduction: `## Repro` (steps, Expected vs Got) → `## Impact` → `## Likely cause / fix direction` → `## Evidence` → `## Sizing` → `## References`.
- **Epic** — a parent tracking issue (Issue Type `Epic`) grouping feature/bugfix children as native sub-issues, with an overview, a `## Status` table, and a `## Children & dependencies` map. See "Epic branches".

The `## Sizing` section records the doc-path decision at creation time: **`full`** (the full artifact set) or **`condensed`** (one combined doc). Condensed is right only when the change is single-package, introduces no new pattern, and changes no contract.

Feature PRDs are elicited against the **PRD dimension checklist** in `.claude/skills/ticket/SKILL.md` (actors & roles, surfaces & placement, standard vs bespoke paths, lifecycle interactions, states & edge behavior — the single source is that file); `/discovery` gates on the PRD's completeness against the same checklist before surveying, and post-filing scope changes on any ticket kind (feature requirements, or a bug's repro/impact) follow `/ticket`'s amendment procedure — issue body and in-flight branch docs reconciled in one action (#212).

### Condensed path for small tickets

When sizing chose `condensed`, `/discovery <N> condensed` writes a single `docs/<SLUG>.condensed.md` covering discovery + spec + plan + smoke (exemplar: `.claude/skills/discovery/EXAMPLE.condensed.md`). The `.condensed.md` suffix is load-bearing — it is what makes the sweep above mechanical, since a bare `<SLUG>.md` is indistinguishable from a durable reference. Shape: `**Why.**` → `## Current shape` → `## Decision — <name>` → `## Plan — <n> slice(s)` → `## Smoke (manual, against your dev stack)` → `## Out of scope`, ≤ ~80 lines. `/spec` and `/plan` are not run on a condensed branch (they detect the single doc and defer to it); `/smoke` refreshes the embedded Smoke section, which is the ticket's merge gate.

### Enterprise-scale considerations in discovery

Portals AI is an enterprise, multi-tenant, billing-facing product — a discovery doc's **default lens is enterprise-scale**, not prototype-grade. Every discovery (the `/discovery` skill scaffolds this section automatically) carries an **"Enterprise-scale considerations"** pass that weighs the design against these dimensions, each getting a `Lean:` or an explicit `N/A because …`:

- **Concurrency & correctness** — multi-instance/ECS races, atomicity of check-then-act, idempotency keys.
- **Accuracy & auditability** — a durable record-of-truth (ledger / event log) vs. an ephemeral counter; chargeback / dispute / compliance needs.
- **Failure modes** — fail-open vs. fail-closed and its *cost/safety* implication; graceful degradation when a dependency (Redis / DB / upstream provider) is down.
- **Scale & unbounded growth** — fan-out, cardinality ceilings, pagination, backpressure, runaway loops.
- **Multi-tenancy** — per-org isolation, noisy-neighbor protection, per-tenant limits.
- **Contract stability** — shaping the input so future paid/enterprise features (tiers, quotas, SSO, RBAC) plug in without re-plumbing call sites.
- **Data lifecycle** — windows/periods aligned to *business/contract* semantics (e.g. a billing period), retention — not arbitrary technical windows ("calendar UTC day because it's easy").

**This is a lens, not bureaucracy.** Proportionate to the ticket: a localized single-package change marks dimensions `N/A` in a line; a cross-cutting, contract, or billing ticket engages each. Prototype-grade choices (in-process-only state, non-atomic counters, blanket fail-open) are allowed **only** as a *conscious, recorded* downgrade — "prototype-grade acceptable because X" — never as a silent default. The tool cost gate (#169) is the cautionary example: it first defaulted to flat counting, ±1-slop increments, blanket fail-open, and calendar-day windows, and every one was wrong for a per-org billing feature — the correction (units meter, atomic check-and-charge, split fail policy, contract-aligned periods) and the split-out tier contract (#172) is what this lens exists to catch up front.

### Filing an issue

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
  - Status options: `Backlog` = `931720e6`, `Todo` = `f75ad846`, `In Progress` = `47fc9ee4`, `Done` = `98236657`. `Backlog` holds work that's kept but not planned; nothing moves items into it automatically
  - One-liner to move issue `<N>` to In Progress:
    ```bash
    ITEM_ID=$(gh project item-list 1 --owner EnterpriseBT --format json --limit 100 \
      | jq -r '.items[] | select(.content.number==<N>) | .id')
    gh project item-edit --id "$ITEM_ID" \
      --project-id PVT_kwDODs25Bc4BUMsm \
      --field-id PVTSSF_lADODs25Bc4BUMsmzhBWfpk \
      --single-select-option-id 47fc9ee4
    ```
- Closing: `gh issue close <N> --reason completed` / `--reason "not planned"` (the reason value contains a space). PRs containing `Closes #N` in the body auto-close the issue with `reason: completed` on merge — no manual close needed. Auto-close only fires on merges to the **default branch** — child PRs merging into an epic branch close nothing (see "Epic branches").

### Branching

- Branch off `main`, naming the branch `<type>/<issue-number>-<slug>` (bare number, no `#` or brackets): `fix/789-some-bugfix` for bug fixes, `feat/123-some-feature` for new functionality; use `chore/`, `docs/`, `test/` prefixes for other types.
- **Exception:** children of an open epic branch off — and PR back into — `epic/<slug>`, not `main`. See "Epic branches".

### Epic branches

`main` auto-deploys to the app-dev environment, so a multi-ticket epic must not land there half-finished as child PRs merge. The epic branch is that **deployment gate** (`/epic` automates all of this):

- The parent issue (Issue Type `Epic`) carries the overview, a `## Status` table (`Todo` → `In progress` → `Merged into epic` → `Closed`), and the dependency map; children are native GitHub sub-issues. The Status table is the record of truth — update it with every child state change.
- `epic/<slug>` is created from `main` and pushed at epic creation. Children branch from it and PR back into it (base: `epic/<slug>`, squash, review + CI per child — workflows run on all non-`main` pushes).
- **Keep-pace rule:** before each child PR merges, merge `main` into the epic branch (`git checkout epic/<slug> && git merge main && git push`) so the final integration is never a big bang. Merge commits on the epic branch are fine — they vanish at the final merge.
- **Child issues stay open at child-merge** (auto-close doesn't fire off-default-branch); their Status row flips to `Merged into epic`.
- **Close-out:** all children merged + epic CI green + user-confirmed epic smoke → one final PR `epic/<slug>` → `main` whose body carries `Closes #<parent>` and `Closes #<child>` for every child (the single closing event). Merge it **rebase-preferred** (keeps one commit per child on `main`; linear history) with squash as the conflict fallback, and pass `--delete-branch`.
- Branch protection for `epic/**` (require PRs + checks) is an optional manual settings step, not automated.

### Commits

- Conventional format: `type(scope): subject`
- Types: `feat`, `fix`, `test`, `docs`, `refactor`, `chore`
- Scopes: `web`, `api`, `core`, `db`, `smoke`. Comma-separate for cross-cutting changes — e.g. `fix(web,api): …`
- Reference the issue in the subject when there is one: `fix(web): swap interpret loader in (#63)`

### Pull requests

- **Merge style**: squash (matches existing history). The repo allows merge / rebase / squash but squash is the convention. Exception: the final epic → `main` PR is rebase-preferred (see "Epic branches").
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

¹ **`security` is required whenever the change touches auth, data access, multi-tenancy, secrets, or external egress** — waivable-with-reason otherwise. Epic **children run the full chain independently** on their own branch before merging to `epic/<slug>` (see "Epic branches"), never deferred to close-out. A waiver is a **recorded reason** in the PR's `## Merge gate` checklist, never a silent skip.

² **A docs-only PR** changes only markdown (`*.md`), with no code, config, workflow or skill file. It needs no code review: the agent doesn't run one and writes the waiver ("docs-only change") on the code-review row, and the user can still ask for a review. Smoke still follows the ticket's own row, because a doc that records a walk or a decision is only as true as that walk. A PR that also touches anything else follows its ticket's row in full.

### Agent-guided browser sessions

The gate's agent walk runs on a shared harness (`@portalai/e2e`, #304): Playwright browsers baked into the devcontainer image, a reusable Auth0 session (`npm run --workspace @portalai/e2e e2e:auth` → git-ignored `storageState`, via a twice-guarded dev-only login affordance since the app is Google-only), a deterministic seeded org (`e2e:seed` → `db:seed:org`), and the **Playwright MCP** server (repo-root `.mcp.json`) that gives an in-container Claude session `mcp__playwright__*` tools — navigate, click, screenshot, read console/network. The same session serves day-to-day troubleshooting (reproduce a reported bug, inspect a broken render, confirm a fix in the real app), not only smoke and adversarial walks. Setup + usage: `packages/e2e/README.md`.

Three automated and deployed tiers build on it (#489):
- **`E2E Tests`** (`e2e-test.yml`) runs on every branch push. It is **not a required check** until it has a flake record. It boots an ephemeral stack (`packages/e2e/scripts/e2e-stack.sh`: fresh DB, s3mock, an Anthropic stub so no live LLM runs) and walks a freshly provisioned org: login, the core loop (CSV import → records → station → portal) and the owner / admin / member split. Each hidden affordance is checked against its server 403.
- **`verify-login`** is the last job of `deploy-dev.yml` / `deploy-prod.yml`. It signs in to the env just deployed as its QA owner, and goes red (never rolls back) if login breaks — #873's prod login loop is what it would have caught.
- **Deployed agent sessions** go through `playwright-app-dev` / `playwright-prod` in `.mcp.json`, as that env's QA owner, admin or member (`e2e:auth:<env>[:admin|:member]`, switched with `e2e:use <role> --env <env>`).

**Deployed sign-in and its boundary.**
- **Sign-in:** every deployed tier signs in through the **QA sign-in** (`/login?qa=1`). It renders only in a build that bakes `VITE_AUTH0_QA_CONNECTION`, an Auth0 Database connection with sign-ups disabled, and a normal user's `/login` is unchanged.
- **Boundary:** each QA identity's only membership is its env's QA org. That, enforced by the API, is the boundary, not the MCP server's `--allowed-origins`, which doesn't cover redirects.
- **Conduct:** stay in the QA org; reproduce a customer's bug by recreating its conditions there, never by entering their org; no billing checkout; label created data and clean it up.
- **Artifacts are public:** this repo is public, and so are its workflow artifacts. A CI or deployed run therefore records no trace, no HTML report, no page snapshot and no video, since each can hold a typed password. Uploads are failure screenshots and stack logs only, and a sign-in failure blanks the page before its screenshot (#963: a race typed the prod QA password into Auth0's email field, and the screenshot and video showed it). The sign-in helper submits only a form it has read back.
- **Runbook:** setup, rotation and incidents are in `docs/E2E_DEPLOYED_QA.runbook.md`.
- **Prod releases:** a prod release that first carries a new vendor-side step needs that step done first (#854).

### After merge

- `git checkout main && git pull --ff-only origin main`
- `git remote prune origin` to drop tracking refs for deleted remote branches
- Local branches that were squash-merged need `git branch -D` (squash rewrites the SHA, so `-d` refuses)
- Run `git branch -vv` after pruning — anything still listed with a `gone` upstream or `ahead/behind` divergence is intentional kept work; confirm before deleting

### Branch protection on `main`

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
- The **durable** (unsuffixed) `docs/` set — `CLI_OPERATIONS_CHARTER.md`, `LOCAL_DEVELOPMENT.md`, the `*.runbook.md` files, the vendor CLI ops guides. Phase docs (`.discovery`/`.spec`/`.plan`/`.smoke`/`.adversarial`/`.condensed`) are **not** on this list: they describe a decision at a point in time and get swept, so they are never updated to match later behavior
- `docs/CUSTOM_TOOLPACK_INTEGRATION.md` — the custom-tool author contract
- `deploy/helm/portalai/README.md` + `values.yaml` — the residency install contract a customer follows (an example value that the boot guard refuses breaks an install)
- `docs/ACCESSIBILITY_CONFORMANCE_REPORT.md` (#800): the WCAG 2.2 A/AA Accessibility Conformance Report (VPAT WCAG edition) buyers receive, with `docs/A11Y_AUDIT.md` as its evidence log. Each Partially Supports row names an open issue; when that issue closes, the row moves in the same PR
- `docs/DEPLOYMENT_SECURITY_REVIEW.md` (#582) — the residency review-record template + SaaS baseline. Its **egress and subprocessor sections are code-derived** (the third-party-calling tools + their egress env vars), so a change to what the app sends off-box drifts it. Keep it in sync — see the table row below
- `CLAUDE.md` itself, when a change alters a documented convention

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
