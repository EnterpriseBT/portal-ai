# CI

How the required checks are built: what gates a PR, how the test suites are sharded and cached, and how the container images are gated at deploy. The root `CLAUDE.md` keeps a short summary and points here.

## CI gating

`build`, `type-check` and `lint` gate every PR through the **Static Checks** workflow (#427). If `npm run build`, `npm run type-check` or `npm run lint` fails locally, it will fail the PR.

Static Checks also runs the **web bundle budget** (#1131) after the build: `npm run lint:web-bundle` (`scripts/check-web-bundle.mjs`). It measures the web app's initial load at brotli 11 (the entry script, every `modulepreload` and the entry stylesheet in `apps/web/dist/index.html`) against `apps/web/bundle-budget.json`. It fails when:
- the total grows past its baseline + max(2%, 5 KB);
- one initial chunk grows past its baseline + 5 KB;
- a new chunk joins the initial load;
- MapLibre, the d3 source or a sign-in SDK (Auth0, OIDC) reaches the initial load.

When the bundle shrinks by more than 5 KB, it prints the ratchet command: `node scripts/check-web-bundle.mjs --write-baseline`, then commit the file. Lowering the baseline is the normal edit; raising it is a reviewed decision. `allowSignatures` in the baseline is a temporary list for #1131's own slices and ends empty. The script reads `dist` itself, so a turbo cache hit is measured the same way, and it runs its fixtures before the real check (`--self-test` for fixtures only).

`lint` is a **zero-warning** gate in every package: `apps/web` and `apps/site` always were, and `apps/api` + `packages/core` joined them (`--report-unused-disable-directives --max-warnings 0`). A warning is a failure, so suppressing one is a deliberate act — an `eslint-disable` **carries its reason in-file**, or the finding gets fixed.

The suites do **not** re-run when a PR merges. `main` requires branches to be up to date and the convention is squash, so the merged commit's *tree* is identical to the branch tree the checks just passed against — re-running it tests nothing. `deploy-dev` therefore runs the suites only for `workflow_dispatch`, which has no PR behind it. **This depends on "require branches to be up to date" staying on**; if it is ever disabled, `deploy-dev.yml`'s test jobs must go back to unconditional (the file says so too).

A push to a branch cancels that branch's in-flight run, and a push that is docs-only **since the branch's last successful Integration Tests run** skips the integration suite while still reporting its check (#663; the decision lives in `scripts/integration-skip-base.mjs`, self-tested by `npm run lint:integration-skip`). Filtering happens *inside* the workflow, never via `paths-ignore`, because a required check that never runs never reports and GitHub blocks the PR forever waiting for it.

### Unused code (#1451)

Static Checks runs `npm run lint:unused` after the build (packages' `exports` point at `dist`, so rebuild a package you edited before running it locally). `scripts/check-unused.mjs` runs [Knip](https://knip.dev) over `knip.jsonc` for unused files, exports, types and dependencies, and adds the rules Knip lacks:

| Rule | Fails when |
|---|---|
| 1 | an entry in `.knip-suppressions.json` has no `reason` |
| 2 | that file holds a finding `main` doesn't: it only shrinks |
| 3 | a `@keep` tag has no reason, or its export is used now |
| 4 | `@public`, `@beta`, `@internal` or `@alias` appears anywhere in a comment, even in backticks; Knip would exempt the export with no reason given |
| 5 | a value under an `ignore…` key in `knip.jsonc` has no comment on its line |
| 6 | an exported name appears nowhere else in the code. Knip counts a module's every export as used once something imports it whole. Any other mention passes, in a comment or a second barrel too |
| 7 | Knip's settings are loosened: a config outside `knip.jsonc`, a changed `include` or `tags`, a setting `check-unused.mjs` doesn't know, a package without `includeEntryExports`, or an `entry` that doesn't name its folder |

**When it fails, remove the code.** If it has to stay:
- **An export:** `/** @keep <reason> */` on it.
- **A file reached by a string, glob or config:** an `entry` in `knip.jsonc`.
- **A dependency:** an `ignoreDependencies` line with a comment saying why.

A suppression that no longer applies also fails, so removing the code behind one means removing its entry. A finding that arrives from `main` is fixed, not suppressed.

- **Not checked:** what `admin-cli` and `devops-cli` export from their index, and code that only tests use. `npm run unused:test-only` lists the second; it's advisory and over-reports.
- **Comment-only commits:** `npm run check:comments-only [-- <base>]` proves that the commits since `<base>` (default `HEAD~1`) changed nothing but comments, and left every one that a tool reads (`eslint-disable`, `@ts-…`, `@type {…}`, `@openapi`) as it was. A changed file mode fails too.
- `/maid` covers what a tool can't prove: `docs/ISSUE_PR_WORKFLOW.md` → "Cleaning up with `/maid`".

### Sharded test suites (#857, #1091)

Two suites run as **N shards behind one required check**: the integration suite (`Integration Tests`) and the web unit suite (`Unit Tests`). Both run on one lib, `scripts/test-shards.lib.mjs`, whose `SUITES` record holds each suite's specifics: budget, caps, durations file, shard var, artifact prefix and title. Every CLI subcommand takes `--suite integration|web`.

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
  - Each file's entry is its **median over the last 5 runs** (`SAMPLE_RUNS`), not one run's time, since one file's time swings widely between runs of the same commit. Turbo-cached repeats count once, and a new file uses the samples it has (the median of the known ones until then).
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

### Turborepo remote caching (#454)

Every turbo invocation in CI reads and writes a shared **Vercel Remote Cache**, so a suite skips work an earlier run already did. Since #857 the shared setup action (`.github/actions/setup`) restores `node_modules` itself from an exact-key cache: OS, runner image (`ImageOS`, so a `runs-on` move misses, #904), arch, Node major, and the lockfile + every `package.json`, with no restore-keys, so a hit is always the tree that lockfile installs. Any dependency change misses and runs `npm ci` as before, with npm's download cache on for that miss only, and the tree is saved straight after `npm ci`, before any job writes tool caches into it.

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

### Supply-chain gate on the container images (#573, #909)

Both images (the API image and the residency web image) are built only at deploy (`deploy-dev.yml` / `deploy-prod.yml`), and each deploy **scans before it pushes**: build (load, no push) → **Trivy gate** (fails the deploy on any fixable `CRITICAL`/`HIGH` in the **whole image**, `--ignore-unfixed`) → push with an **SBOM + SLSA provenance** attestation → **cosign keyless** signature on the digest. A failing image never reaches ECR. The build-and-scan policy lives in **one composite action**, `.github/actions/image-gate`, called once per platform an image ships (the web image is multi-arch, so it's gated for `linux/amd64` and `linux/arm64`), and the push reuses the same build args from one step output so it publishes the scanned layers. The web image's base is **pinned by digest** for the same reason; bump the tag and digest together. The web image's signature is on its multi-arch index digest. Both images sign through `.github/actions/cosign-sign`, which retries transient Sigstore failures (3 attempts with backoff) so a dropped request can't stop a deploy between push and ECS update. ECR keeps the last 60 manifests per repo, since one gated push writes several (#909). The API runtime image is **minimized so the whole-image gate stays clean**: the runtime stage `apk upgrade`s the OS layer and `rm`s the base image's bundled `npm`/`npx`/`corepack`, and `drizzle-kit` is a **devDependency** (the prod migrate uses `drizzle-orm`'s migrator, not drizzle-kit, so moving it drops the `esbuild` binaries) — the one-off migrate/seed ECS tasks therefore run `node dist/...` directly, not `npm run`. The web runtime stage `apk upgrade`s too. **The gate now sees nginx too** (#1096: Trivy matches nginx.org's apk package by name), and a weekly check tracks it separately as well (#918), since advisories land before Trivy's data and before a fixed image exists. A fix that can't ship yet gets a **time-boxed exception** in `.github/actions/image-gate/trivyignore.yaml` (CVE id, reason it's unreachable, expiry within the SLA); an expired entry fails the gate again. The web image runs the **official `nginx` image's stable** line in its `-alpine-slim` variant (no dynamic modules), with a tag naming the exact version, and its Dockerfile makes it unprivileged itself (uid 101, port 8080, pid and temp paths in `/tmp`) rather than waiting on `nginx-unprivileged`'s releases (#1096). The weekly `nginx-advisories.yml` checks that version against nginx.org's advisories and the current stable release, then opens or updates one issue. It fails closed when it can't parse, and `npm run lint:nginx-advisories` self-tests it. `npm audit` stays the **non-gating** source-tree check (#545); the image gate enforces the shipped artifact. Policy, patch SLA (Critical 7d / High 30d), and the `cosign verify` / SBOM-download runbook live in the durable `docs/SUPPLY_CHAIN.md`. This runs at deploy, not on PRs — a PR does not build the image.
