# Web bundle size, chunking, caching and compression — Discovery

**Issue:** [EnterpriseBT/portal-ai#1131](https://github.com/EnterpriseBT/portal-ai/issues/1131)

**Why this exists.** Every signed-in page load pays for code most sessions never run, and nothing stops it growing.

A local build of `main` (2026-12-04) shows the initial load:
- `index-*.js`: 2,249 KB raw, 575 KB at brotli 11;
- the `modulepreload`ed `maplibre-*.js`: 1,067 KB raw, 236 KB at brotli 11;
- in total about **811 KB of JS at brotli 11**, and more over the wire, because CloudFront compresses on the fly at a lower level.

The hosted deploy compounds this:
- nothing carries a `Cache-Control` header;
- every deploy invalidates `/*`;
- `s3 sync --delete` removes the previous build's chunks, while the SPA fallback answers a missing chunk with `200 text/html`, so a tab still on the previous build breaks on its next lazy route.

This is the ticket that makes the lazy modules actually lazy, serves each build's assets for a year and keeps them for open tabs, and puts a size budget in CI so the win can't silently erode.

## The current shape

### What `main.tsx` pulls eagerly

| Path | What it drags in |
|---|---|
| `apps/web/src/main.tsx:6-12`, called at 18-24 | Seven `register*` calls before `createRoot`, including the D3 and Map barrels |
| `modules/MapWidget/index.ts:12` | Re-exports `MapWidget`/`MapWidgetUI` from `MapWidget.component`, so the barrel import alone loads MapLibre |
| `MapWidget.component.tsx:4,16,17,19` | `import * as maplibregl`, the worker `?worker&url`, the MapLibre CSS, and `setWorkerUrl` at module scope. The comment at :15 assumes the module is lazy |
| `MapWidgetGate.component.tsx:19-21` | `React.lazy(() => import("./MapWidget.component"))`. Correct, but defeated by the barrel. `MapWidget/utils/register.util.tsx:3` imports only the gate |
| `modules/D3Widget/index.ts` | Re-exports `SANDBOX_SRCDOC` |
| `D3WidgetGate.component.tsx:9` | Imports `D3Widget` **statically** (no `React.lazy`). Then `D3SandboxFrame.component.tsx:5` imports `SANDBOX_SRCDOC`, whose module (`sandbox-srcdoc.util.ts:1`, 61-64) imports `d3/dist/d3.min.js?raw` and builds the srcdoc string at load. So the D3 register util is eager even without the barrel |
| `packages/core/src/ui/ContentBlockRenderer.tsx:95-99` | The block registry (`Map` by block type) that the register calls fill |

### Build

- `apps/web/vite.config.ts`:
  - plugins at 108-123;
  - the `rawD3Umd` virtual module at 82-104 inlines the whole UMD as a string;
  - the only build option is `manualChunks: { maplibre: ["maplibre-gl"] }` (130-141);
  - no compression and no mode branching.
- Neither `apps/web` nor `packages/core` declares `sideEffects`.
- Core is a `tsc` build exported through barrel `exports` (`packages/core/package.json`).
- Routes are already split: TanStack Router `autoCodeSplitting: true` (`apps/web/scripts/router-options.mjs`).

### Sign-in libraries

- `apps/web/src/providers/Auth.provider.tsx:2-6` is the only importer of `@auth0/auth0-react` and `react-oidc-context`.
- The provider is chosen **at runtime**: `getRuntimeConfig().authProvider` (:280), read from `window.__RUNTIME_CONFIG__` (`utils/runtime-config.util.ts:63-77`). That comes from a blocking `/config.js` (`index.html:12`):
  - **hosted:** the static `public/config.js`;
  - **residency:** rendered at container start by `scripts/40-render-config.sh` → `render-config.mjs:17-20`.
- So one residency image serves either provider. Auth0's settings are build-time `VITE_AUTH0_*` (also passed as Docker build args, `apps/web/Dockerfile:25-34`).

### Other large dependencies

| Library | Import sites |
|---|---|
| `lodash` (CJS, whole library) | `packages/core/src/models/base.model.ts:1`, re-exported via `models/index.ts:2` |
| `lodash-es` | Three named imports in `apps/web`: `ConnectorInstance.component.tsx:17`, `api/entity-groups.api.ts:19`, `ConnectorInstance.view.tsx:27` |
| `date-fns` | `import * as dateFns` in `packages/core/src/utils/date.factory.ts:1-2`, re-exported by `utils/index.ts:2` |
| Markdown (`react-markdown`, `remark-gfm`) | `packages/core/src/ui/Markdown.tsx` |
| `@dnd-kit` | `packages/core/src/ui/DataTable.tsx` |
| highlight.js | `HighlightedCode.component.tsx:10-12`, registered eagerly from `main.tsx:12` |

### Hosted deploy

- `deploy-dev.yml`:
  - `:335-352` builds through turbo;
  - `:369` runs `aws s3 sync apps/web/dist/ … --delete` with no `--cache-control`;
  - `:372-378` invalidates `/*`, and `verify-login` waits on that invalidation.
- `deploy-prod.yml:338/371/376-377` follows the same pattern.
- `infra/cloudformation/frontend.yml` is one template for dev and prod:
  - the bucket (:89) has versioning **on** (:106-107) and **no lifecycle rule**;
  - there is a single default behavior with managed CachingOptimized (:213), `Compress: true` (:217) and a response-headers policy (COOP only, :162-182);
  - `CustomErrorResponses` 403/404 → `/index.html` 200 (:197-203) apply **distribution-wide**;
  - there is no CloudFront Function.

### Residency image

- `apps/web/Dockerfile:74`: `nginx:1.30.8-alpine-slim`, hardened by hand (:90-95).
- The **slim image ships no dynamic modules**, so there is no `ngx_brotli`.
- `apps/web/nginx.conf` already does what hosting lacks:
  - `/config.js` `no-store`;
  - `/assets/` `immutable` with `try_files $uri =404`;
  - `/` `no-cache` with the SPA fallback.
  - But it has no gzip directives, so responses go out uncompressed.
- The image gate is Trivy (`.github/actions/image-gate/action.yml:54-61`).

### CI and the reload prompt

- `.github/workflows/static-checks.yml` is one required job:
  - it runs `npm run build` (:72, turbo with the remote cache, so `apps/web/dist` is restored on a hit but Vite's size report isn't re-printed);
  - then type-check, lint and `lint:helm` (:104).
- Guard scripts follow `scripts/check-ci-cache.mjs`: embedded `FIXTURES`, `runSelfTest` before `runRealTree`, and `--self-test`.
- Rule 8 (`check-ci-cache.mjs:35-36, 393-400`) caps concurrent jobs at 20. A new **step** costs nothing against it.
- `utils/app-version.util.ts` polls `/version.json` (`cache: "no-cache"`) every 60 s and drives `UpdateBanner`.

## The design space

### Decision 1 — Keeping lazy modules lazy

- **A. Import hygiene.** `main.tsx` imports each module's `utils/register.util` directly; the barrels stop re-exporting heavy components (`MapWidget`, `SANDBOX_SRCDOC`); `D3WidgetGate` uses `React.lazy`; the srcdoc is built on first use.
- **B. `sideEffects` declarations.** Declare `sideEffects` (listing `*.css` and the `setWorkerUrl` module) so Rollup can drop unused barrel re-exports.
- **C. Both, plus the CI guard** naming the leaked chunk.

| | A | B | C |
|---|---|---|---|
| Fixes Map and D3 today | Yes | Map only (D3's gate is statically eager) | Yes |
| Catches the next barrel leak | No | Partly | Yes (guard) |
| Risk | Low | CSS or side-effect modules dropped silently | Low with an explicit list |

**Lean: C.** The D3 leak is a static import that no `sideEffects` flag can remove, and only the guard stops a third module repeating the pattern. Declare `sideEffects` on `@portalai/core` too, since its `ui` barrel is what carries Markdown and `@dnd-kit` into eager paths.

### Decision 2 — One sign-in library per build

- **A. A build-time flag** (`VITE_AUTH_PROVIDER`) with dead-code elimination. Hosted builds Auth0-only. Residency would need one image per provider, or would lose the runtime choice that `render-config.mjs` gives it today.
- **B. A dynamic `import()` per provider.** `Auth.provider` loads `./Auth0.provider` or `./Oidc.provider` after reading `config.js`. Both stay in `dist`, but only the chosen one is fetched. This costs one round trip before sign-in starts.
- **C. B, plus a preload hint** for the chosen chunk, written by `config.js` from the build manifest.

| | A | B | C |
|---|---|---|---|
| Initial load carries one SDK | Yes | Yes | Yes |
| `dist` carries one SDK | Yes | No | No |
| One residency image for both providers | **No** | Yes | Yes |
| Extra round trip | None | ~1 RTT | ~0 |

**Lean: B.** It keeps the runtime contract the residency chart documents. The acceptance criterion's "each build's bundle contains only its own sign-in library" then reads as the **initial load**, and the guard asserts exactly that (Open question 1). C's manifest-reading `config.js` is complexity for one round trip; revisit only if the smoke shows a visible sign-in delay.

**Constraint (decided 2026-12-04): no infrastructure changes.** Nothing in `infra/cloudformation/` or IAM changes. The hosted half is done in the deploy workflows only: how `aws s3 sync` uploads, what the deploy deletes, and which paths it invalidates. These use permissions the deploy role already exercises (`sync --delete` lists and deletes today). The ticket's CloudFront Function, asset-path 404s, CloudFront pre-compression and S3 lifecycle rule are dropped, and the issue is amended to match.

### Decision 3 — Keeping superseded assets for open tabs

The ticket suggests "an S3 lifecycle rule expires superseded assets after ~30 days". Besides being infrastructure, **that would expire live chunks:**
- `s3 sync` skips unchanged files, so an unchanged chunk (MapLibre between releases) keeps the `LastModified` of its first upload;
- an age-based rule would therefore delete it while the current `index.html` still references it.

- **A. Never delete `assets/`.** Drop `--delete` for that prefix. Safe for every open tab, but the bucket grows by a build's changed chunks on every deploy, forever.
- **B. A prune step in the deploy.** After uploading, delete `assets/*` objects that the current build doesn't reference **and** that were last modified more than N days ago. It uses the delete permission `sync --delete` already uses. With bucket versioning on, each delete leaves a noncurrent version. That's exactly what `--delete` does today, so storage growth is no worse than now.
- **C. Refresh every current asset's `LastModified`** on each deploy, then expire by age. That needs the lifecycle rule (infrastructure), and rewrites the whole build every deploy.

**Lean: B.** It's the only option whose retention is "N days since superseded", which is what an open tab needs, with no infrastructure. The prune reads the build's own file list, so it can't delete a referenced chunk. Clearing the noncurrent versions `--delete` has always left is a pre-existing storage question, out of scope here.

### Decision 4 — Caching, invalidation and missing chunks

- **Headers via object metadata.** Upload in two passes:
  1. `assets/` with `public, max-age=31536000, immutable`, without `--delete`;
  2. everything else with `no-cache` (`index.html`, `version.json`, `config.js`), with `--delete` restricted to keys outside `assets/`.
  - The distribution's managed CachingOptimized policy honours the origin's `Cache-Control` within its TTL bounds (1 s to 1 year). So the edge keeps assets for a year and revalidates the `no-cache` files, with no change to the policy.
- **Invalidation.** Narrow it to `/`, `/index.html`, `/version.json` and `/config.js`. SPA routes answered from the error fallback revalidate through `index.html`'s own `no-cache`.
- **A missing chunk still returns `200 text/html`.** The distribution-wide `CustomErrorResponses` can't be scoped to a path without changing the distribution. Options:
  - **A.** Accept it. Decision 3 keeps every chunk an open tab could ask for for 30 days, so a miss needs a tab older than that.
  - **B.** Also recover in the app. Vite fires `vite:preloadError` when a dynamic import fails, so a listener reloads the page once (guarded in `sessionStorage` against a loop) to pick up the current build.
  - **Lean: B.** It costs about a dozen lines and covers the one case retention doesn't: a tab open longer than the window. The criterion "`GET /assets/<nonexistent>.js` returns 404" is dropped from the issue.

### Decision 5 — Compression

- **Hosted.** CloudFront keeps compressing on the fly (`Compress: true`). It already sends `Content-Encoding: br` to clients that accept it, at a lower quality than build-time brotli 11 (the issue measured 680 vs 546 KB for the main chunk). Serving build-time brotli would need a CloudFront Function or a second origin, both infrastructure. The bundle work shrinks what gets compressed, which is where most of the saving is. **Lean: on-the-fly only**, and the criterion's "at a size matching the build-time brotli output" is dropped for hosted. The build doesn't upload `.br`/`.gz` siblings to S3.
- **Residency** (the image is app code, not infrastructure).
  - `gzip_static on` is compiled in (`nginx -V` on `nginx:1.30.8-alpine-slim` lists `--with-http_gzip_static_module`), so pre-gzipped files work.
  - Brotli would need `ngx_brotli`, which the slim image lacks.
  - Rebuilding nginx with the module, or moving off slim, re-opens the #1096 hardening and the Trivy surface.
  - **Lean: the image build writes `.gz` siblings (level 9), and `nginx.conf` turns on `gzip_static` + `gzip`. No brotli there** (Open question 2).

### Decision 6 — The budget guard

- `scripts/check-web-bundle.mjs` (`lint:web-bundle`) reads `apps/web/dist` (it can't rely on Vite's console report, because of turbo cache hits).
- It finds the **initial load** (the entry `<script>`, every `modulepreload` and the entry CSS) and measures each at brotli 11.
- It fails when:
  - the total or any initial chunk exceeds the committed baseline (`apps/web/bundle-budget.json`) plus tolerance;
  - an initial chunk contains a lazy-only signature (MapLibre's, the d3 UMD banner);
  - an initial chunk contains an auth SDK at all.
- Each failure names the chunk and the delta. Fixtures run first, as in `check-ci-cache.mjs`.
- It runs as a **step** in Static Checks after the build.
- Ratcheting down is a one-line edit to the baseline file.

**Lean: as described.** Measuring brotli sizes keeps the budget tied to what users download.

## Tradeoff comparison

| | D1 hygiene + guard | D2 dynamic provider | D3 deploy prune | D4 headers + narrow invalidation + reload-on-miss | D5 on-the-fly hosted, gzip_static residency | D6 brotli budget |
|---|---|---|---|---|---|---|
| Spread to spec | Yes | Yes | Yes | Yes | Yes | Yes |
| Touches CloudFormation/IAM | No | No | No | No | No | No |
| Touches deploy workflows | No | No | Yes | Yes | No | No |

## Recommendation

1. `main.tsx` imports each module's `register.util` directly. The MapWidget and D3Widget barrels stop re-exporting heavy components. `D3WidgetGate` lazy-loads `D3Widget`, and the srcdoc is built on first use.
2. `apps/web` and `packages/core` declare `sideEffects` with an explicit list (`*.css`, the MapLibre worker-URL module).
3. `Auth.provider` dynamically imports one of `Auth0.provider` / `Oidc.provider` from runtime config. No auth SDK is in the initial load.
4. `packages/core` drops CJS `lodash` for `lodash-es` named imports, and `date.factory.ts` uses named `date-fns` imports.
5. The plan's first slice measures the composition of what remains eager (a `vite build --sourcemap` breakdown, not committed). Markdown, `@dnd-kit` and highlight.js move behind route or `React.lazy` boundaries where the measurement shows them eager.
6. The hosted deploy uploads `assets/` as `public, max-age=31536000, immutable` without `--delete`, and everything else as `no-cache`. It invalidates only `/`, `/index.html`, `/version.json` and `/config.js`.
7. A deploy prune step deletes `assets/` objects that the current build doesn't reference and that were last modified more than 30 days ago. It uses only the permissions `sync --delete` uses today.
8. The app reloads once on `vite:preloadError` (guarded in `sessionStorage`), so a tab older than the retention window recovers instead of failing a lazy route.
9. No change to `infra/cloudformation/` or IAM. CloudFront keeps compressing on the fly. The residency image build writes `.gz` siblings (level 9), and its `nginx.conf` turns on `gzip_static` and `gzip`.
10. `lint:web-bundle` runs as a Static Checks step against a committed brotli baseline, with fixtures. The baseline records the new size, and the target is under **450 KB** brotli initial JS (from ~811 KB).
11. Docs:
    - `CLAUDE.md` (CI gating);
    - `docs/CI.md`;
    - `apps/web/README.md`;
    - `deploy/helm/portalai/README.md` (compression);
    - a `kind: update` release note ("pages load faster").

## Open questions

1. **Does "each build's bundle contains only its own sign-in library" mean `dist` or the initial load?** A build-time split would cost the residency image its runtime provider choice. Lean: initial load; amend the criterion's wording on the issue.
2. **Brotli for the residency image:** the criterion asks for `Content-Encoding: br` from nginx too, but the slim base has no brotli module. Lean: gzip_static there, and amend the criterion. Brotli for residency becomes a follow-up only if a customer asks.
3. **Retention window for superseded assets.** Lean: 30 days. It's longer than any realistic open tab, and app-dev deploys on every merge, so a shorter window would churn there.
4. **Budget tolerance.** Lean: fail at more than 2% or more than 5 KB brotli over baseline on the initial total (whichever is larger), and more than 5 KB on any single initial chunk.
5. **Do the frontend uploads need `--metadata-directive REPLACE` to change the headers on objects already in the bucket?** `s3 sync` skips unchanged files, so assets uploaded before this ships keep no `Cache-Control` until they're superseded. Lean: no. They're served under CachingOptimized's 1-day default as today, and age out as builds replace them. A one-off `cp --recursive --metadata-directive REPLACE` would rewrite every object for little gain.

## Enterprise-scale considerations

- **Concurrency & correctness:** two deploys racing on one bucket could prune each other's fresh assets. Lean: the prune only deletes objects older than 30 days, so a concurrent deploy's assets (minutes old) are never candidates. Deploys are already serialized by the workflow's concurrency group.
- **Accuracy & auditability:** N/A because no record of truth changes. The budget file is the audit trail of size, in git.
- **Failure modes:**
  - A failed prune leaves extra objects (fail-safe).
  - A wrong `Cache-Control` on `index.html` would pin users to an old build. Lean: the two-pass upload is tested with `--dryrun` output in the smoke, and `version.json` stays `no-cache` so the reload banner still fires.
  - A stale tab keeps working for 30 days, then reloads once on its first missing chunk.
- **Scale & unbounded growth:** superseded assets accumulate without the prune. Lean: the prune bounds current objects to about 30 days of builds. Noncurrent versions grow as they do today under `--delete` (pre-existing, out of scope).
- **Multi-tenancy:** N/A because the bundle is the same for every org.
- **Contract stability:**
  - The runtime `AUTH_PROVIDER` contract and the residency `config.js` stay as they are.
  - The Helm chart's values don't change.
  - The budget guard is the contract for future work.
- **Data lifecycle:** the retention window is tied to the longest plausible open tab, not to storage cost.

## What this doesn't decide

- **Feature-level redesign** of what a page needs (out of scope in the issue).
- **A brotli-capable residency nginx:** rebuilding nginx or changing the base image re-opens #1096's hardening (Open question 2).
- **Any CloudFormation or IAM change** (decided 2026-12-04): no CloudFront Function, no `/assets/*` behavior, no asset-path 404s, no build-time brotli on CloudFront, no S3 lifecycle rule. If a later ticket takes those on, this doc's Decision 4–5 options are the starting point.
- **Clearing the noncurrent versions** `s3 sync --delete` has always left in the versioned frontend bucket: a pre-existing storage question that needs a lifecycle rule.
- **HTTP/3, or other CDN settings.**
- **The API image and `apps/site`** (out of scope in the issue).
- **Moving the agent's markdown or highlight.js pipeline to a worker:** this ticket only moves it off the initial load.

## Next step

The spec pins the exact import graph changes, the `sideEffects` lists, the provider-split module names, the reload-on-miss handler, the deploy workflow steps (two-pass upload, prune, invalidation paths), the residency nginx/Dockerfile changes, the guard's CLI and the baseline format.

The plan will likely slice it as:
1. the guard, with today's baseline, so every later slice shows its delta;
2. Map/D3 laziness and `sideEffects`;
3. the provider split;
4. lodash/date-fns and any measured route splits, then ratcheting the baseline;
5. the reload-on-miss handler;
6. residency `.gz` siblings and nginx `gzip_static`;
7. the deploy workflows (two-pass upload with headers, prune, narrow invalidation);
8. docs and release note.
