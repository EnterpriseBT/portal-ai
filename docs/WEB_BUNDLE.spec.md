# Web bundle size, chunking, caching and compression — Spec

Pins the contract for [#1131](https://github.com/EnterpriseBT/portal-ai/issues/1131), from `docs/WEB_BUNDLE.discovery.md`. No CloudFormation or IAM change (decided 2026-12-04). The hosted half lives in the deploy workflows, and the issue is amended to match.

## Key decisions (flag for review)

1. **Laziness by import hygiene + a guard, not by `sideEffects` in web.** `apps/web` has module-scope side effects that a `sideEffects` list would have to enumerate and keep current: `router.ts:21`, the `hljs.registerLanguage` calls in `HighlightedCode.component.tsx:25-28`, and `setWorkerUrl` in `MapWidget.component.tsx:19`. Getting one wrong drops a side effect silently. So web declares **no** `sideEffects`; `main.tsx` stops importing the barrels, and `lint:web-bundle` catches the next leak. **`packages/core` declares `"sideEffects": ["*.css"]`**: its source has no top-level calls, and its root barrel is how `@dnd-kit` and the markdown pipeline reach the main chunk. *This narrows discovery's Decision 1 (which had both packages declare it).*
2. **Sign-in is chosen at runtime and loaded lazily.** Both SDKs stay in `dist` as lazy chunks, and the initial load carries neither. One residency image still serves either provider (issue amended 2026-12-04).
3. **Old assets live 30 days past being superseded**, through a prune step in the deploy, not an S3 lifecycle rule. A tab older than that reloads once on its first missing chunk.
4. **Hosted compression stays CloudFront's on-the-fly brotli.** The residency image serves pre-built gzip (`gzip_static`), with no brotli module.
5. **Objects already in the bucket keep their current metadata** until a build replaces them. The non-asset files are re-uploaded on every deploy, so they get `no-cache` from the first deploy onwards.
6. **Budget:**
   - it measures the initial load at brotli 11;
   - it fails when the total exceeds baseline + max(2%, 5 KB), or a single initial chunk exceeds its baseline + 5 KB;
   - a new initial chunk fails;
   - so does a lazy-only or sign-in signature in the initial load.
   - The target recorded in the final baseline is **< 450 KB** initial JS.

## Scope

### In scope
- `apps/web`: bootstrap imports, the D3 gate, the auth provider split, reload-on-missing-chunk, the residency Dockerfile and `nginx.conf`.
- `packages/core`: `sideEffects`, lodash → lodash-es, named date-fns imports.
- Root `scripts/`: the bundle guard and the asset publisher.
- `.github/workflows/`: `static-checks.yml`, `deploy-dev.yml`, `deploy-prod.yml`.
- Docs and the release note.

### Out of scope
- Anything in `infra/cloudformation/` or IAM: no CloudFront Function, behaviors, error responses, bucket policy or lifecycle.
- Clearing the noncurrent versions `--delete` has always left.
- Brotli in the residency image.
- `apps/site` and the API image.

## Surface

### `apps/web/src/main.tsx`
- The two barrel imports become direct imports:
  - `import { registerD3BlockRenderer } from "./modules/D3Widget/utils/register.util";`
  - `import { registerMapBlockRenderer } from "./modules/MapWidget/utils/register.util";`
- It calls `installChunkReloadRecovery(window, window.sessionStorage)` before `createRoot`.
- No other bootstrap change.

### `apps/web/src/modules/D3Widget/D3WidgetGate.component.tsx`
- `import { D3Widget } from "./D3Widget.component"` becomes `React.lazy(() => import("./D3Widget.component").then((m) => ({ default: m.D3Widget })))`, rendered inside `<Suspense fallback={<D3WidgetPlaceholderUI height={…} title={…} summary={…} />}>`, which is the same placeholder the gate already renders offscreen.
- `sandbox-srcdoc.util.ts` is unchanged. Its module-load build of `SANDBOX_SRCDOC` now runs in the lazy chunk, on first use.
- The barrels (`modules/D3Widget/index.ts`, `modules/MapWidget/index.ts`) keep their exports, since no eager module imports them after this change. The guard enforces that.

### `apps/web/src/utils/chunk-reload.util.ts` (new)

> **Changed in code review (#1210).** The built util is `installChunkReloadRecovery(win, readVersion)`. It reloads only when `/version.json` names a different build than the one the page booted on, at most once per page. It uses no storage and never calls `preventDefault`. As first specified, it reloaded on any failed import, which threw away unsaved work on a network blip. It could also loop where storage was blocked, and `preventDefault` resolved the import to `undefined`, which crashed the gates.
```ts
export const CHUNK_RELOAD_KEY = "portalai-chunk-reload-at";
export const CHUNK_RELOAD_WINDOW_MS = 10_000;
/** Reload once when a dynamic import fails (a chunk a newer deploy removed). */
export function installChunkReloadRecovery(
  win: Pick<Window, "addEventListener" | "location">,
  storage: Pick<Storage, "getItem" | "setItem">,
  now: () => number = Date.now
): () => void; // returns the uninstaller
```
- It listens for `vite:preloadError`.
- If `storage[CHUNK_RELOAD_KEY]` is absent or older than `CHUNK_RELOAD_WINDOW_MS`, it records `now()`, calls `event.preventDefault()` and runs `win.location.reload()`. Otherwise it does nothing, so the error surfaces as it does today, and the reload can't loop.
- A storage that throws is treated as absent (private mode), and the reload still happens once per page.

### Sign-in providers (`apps/web/src/providers/`)
- **`Auth.provider.tsx` keeps** every current export: `AuthContext`, `useAuth`, `AuthUser`, `AuthSession`, `AuthLogin`, `NormalizedAuth`, `LoginReturn`, `qaAuthorizationParams`, `AuthProviderProps`, `AuthProvider`. It no longer imports either SDK. `AuthProvider` renders:
  ```tsx
  const Auth0Session = React.lazy(() => import("./Auth0Session.provider"));
  const OidcSession  = React.lazy(() => import("./OidcSession.provider"));
  // auth0 → <Suspense fallback={null}><Auth0Session returning={…} onRedirectCallback={…}>{children}</Auth0Session></Suspense>
  // oidc  → <Suspense fallback={null}><OidcSession settings={resolveOidcSettings(cfg)}>{children}</OidcSession></Suspense>
  ```
  - `resolveOidcSettings` still runs in `AuthProvider` before the lazy load, so incomplete OIDC config **fails closed** exactly as today.
- **`Auth0Session.provider.tsx`** (new, default export): `Auth0Provider` + the existing `Auth0AuthBridge` (moved verbatim), with `resolveAuth0Settings()` and the props `AuthProvider` passes today.
- **`OidcSession.provider.tsx`** (new, default export): `OidcProvider` + the existing `OidcAuthBridge` (moved verbatim).
- The shared helpers they need (`safeReturnTo`, `auth0ReturnToAppState`, `openUrl`) move with their only user. Anything used by both stays in `Auth.provider.tsx` and is exported for the two.
- **The fallback is `null`:** nothing renders until the provider loads, the same as Auth0's own loading phase today.

### `packages/core`
- `package.json`: `"sideEffects": ["*.css"]`.
- Dependencies: drop `lodash` and `@types/lodash`, and add `lodash-es` + `@types/lodash-es` (same versions as `apps/web/package.json:39,62`).
- `src/models/base.model.ts:1,48`: `import { merge } from "lodash-es";` and `merge({}, this._model, data)`.
- `src/utils/date.factory.ts:1`: named imports of the functions it calls (`format`, `add`, `sub`, `startOfDay`, `endOfDay`, `isSameDay`, `differenceInCalendarDays`, plus any others in the file), and `import type { Duration } from "date-fns"`. Behaviour is unchanged.
- The API image installs core's dependencies at runtime (`project_core_only_dep_bump_breaks_prod_image`), so `apps/api/Dockerfile` is checked for the `lodash-es` resolution path in the same slice.

### `scripts/check-web-bundle.mjs` (new) → `npm run lint:web-bundle`
- Root script: `"lint:web-bundle": "node scripts/check-web-bundle.mjs"`.
- **Self-test:** it always runs fixtures first (like `check-ci-cache.mjs`); `--self-test` runs only them.
- **The initial load** = the `<script type="module" src>` and every `<link rel="modulepreload">` / `<link rel="stylesheet">` under `/assets/` in `apps/web/dist/index.html`.
- **Each file is measured** at Node `zlib.brotliCompressSync` quality 11, and keyed by its name with the hash stripped (`index-BLUeLLia.js` → `index.js`).
- **Baseline `apps/web/bundle-budget.json`:**
  ```json
  { "version": 1, "measuredAt": "<ISO date>", "totalBrotli": 0, "chunks": { "index.js": 0, "index.css": 0 }, "allowSignatures": [] }
  ```
  - `allowSignatures` lists signature names (`maplibre`, `d3`, `auth0`, `oidc`) the guard tolerates in the initial load. It exists only so the guard can gate CI from the first slice, while today's build still carries all four. Each fixing slice removes its names, and the final branch state has `[]`. A name in the list that the build no longer trips prints a note to remove it.
- **Fails (exit 1)**, each with a line naming the chunk, its size, its baseline and the delta:
  - `total > totalBrotli + max(0.02 × totalBrotli, 5120)`;
  - a chunk `> chunks[key] + 5120`;
  - an initial chunk whose key isn't in `chunks`;
  - an initial file whose name starts `maplibre` or whose content contains a `LAZY_SIGNATURES` marker (MapLibre, the d3 UMD banner);
  - a file that contains an `AUTH_SIGNATURES` marker (`@auth0/auth0-spa-js`, `oidc-client-ts`).
  - The exact marker strings are constants in the script, chosen in the guard's slice so that today's main build trips them.
- **Notes (exit 0):** a total more than 5 KB under the baseline prints the one-line ratchet command (`--write-baseline`).
- **`--write-baseline`** rewrites `bundle-budget.json` from the current `dist`.
- **`--dist <dir>`** overrides `apps/web/dist`.
- A missing `dist/index.html` is an error naming `npm run build --workspace @portalai/web`.

### `scripts/publish-web-assets.mjs` (new)

> **Changed in code review (#1210).** Retention is measured from when a build was replaced, through per-deploy manifests in `deploy-manifests/`. It is not measured from an object's `LastModified`, which is its first upload, since `sync` skips unchanged files: a release after a quiet month would have pruned the build live a minute earlier. Kept: the current build, every build deployed inside the window, and the build live when the window opened. Nothing is pruned until the manifests reach back past the window's start. `--invalidation-paths` lists `/` and every file outside `assets/` for the workflows, replacing the four fixed paths below.
- Usage: `node scripts/publish-web-assets.mjs --bucket <name> --dist apps/web/dist [--retention-days 30] [--dry-run]`. It shells out to `aws` with `execFileSync`, with the same credentials the workflow already has. In order:
  1. `aws s3 sync <dist>/assets s3://<bucket>/assets --cache-control "public, max-age=31536000, immutable"` (no `--delete`).
  2. `aws s3 cp <dist> s3://<bucket> --recursive --exclude "assets/*" --cache-control "no-cache"`.
  3. `aws s3 sync <dist> s3://<bucket> --exclude "assets/*" --delete`, which removes stale non-asset keys only.
  4. **Prune:**
     - `aws s3api list-objects-v2 --prefix assets/` (paginated) lists the candidates;
     - `planPrune({ buildKeys, objects, now, retentionDays })` returns the keys not in `buildKeys` whose `LastModified` is older than `now − retentionDays`;
     - they are deleted with `aws s3api delete-objects` in batches of 1,000.
     - **It refuses to prune** (exits 1 before step 1) when the build has no `index.html` or no `assets/` files.
- `planPrune` is exported, and is pure.
- **Self-test:** `--self-test` runs its fixtures.
- `--dry-run` prints the commands and the prune plan without running them.

### Deploy workflows
- **`deploy-dev.yml:368-369` and `deploy-prod.yml:370-371`**: the "Sync to S3" step becomes `node scripts/publish-web-assets.mjs --bucket <same output> --dist apps/web/dist`.
- **"Invalidate CloudFront cache"**: `--paths "/" "/index.html" "/version.json" "/config.js"`. The id output is unchanged (`verify-login` waits on it).
- The concurrency groups (`deploy-dev`, `deploy-prod`) already serialize deploys.

### `.github/workflows/static-checks.yml`
- A step **after `Build`**: `name: Web bundle budget`, `run: npm run lint:web-bundle`. It's a step, not a job (rule 8 unchanged).

### Residency image
- **`apps/web/Dockerfile`, build stage after line 52:** `RUN find apps/web/dist -type f \( -name '*.js' -o -name '*.css' -o -name '*.html' -o -name '*.svg' -o -name '*.json' \) -size +1k -exec gzip -9 -k {} \;`.
- **`apps/web/nginx.conf`, in `server`:** `gzip on; gzip_static on; gzip_vary on; gzip_comp_level 5; gzip_min_length 1024; gzip_types text/css application/javascript application/json image/svg+xml;`. The existing locations are unchanged (`text/html` is gzip's default type).

### Docs and release note
- `CLAUDE.md` → "CI gating": Static Checks also runs the bundle budget.
- `docs/CI.md`: the step, the baseline file and how to ratchet it.
- `apps/web/README.md`: the budget, the lazy-module rule (import a module's `register.util`, never its barrel, from bootstrap) and the deploy's caching/retention.
- `deploy/helm/portalai/README.md`: the web image serves gzip.
- `release-notes/unreleased/1131-web-bundle.md`: `kind: update`, "Pages load faster: the app downloads less code up front and keeps more of it cached between visits."

## Migration / Seed
None. There's no schema or data change.

## TDD test plan

Run with `npm run test:unit` from `apps/web` and `packages/core`. The root scripts run via `npm run lint:web-bundle -- --self-test` and `node scripts/publish-web-assets.mjs --self-test`. Never raw jest.

### `scripts/check-web-bundle.mjs` fixtures (≈11)
Within budget passes · total over fails, naming the delta · one chunk over fails, naming it · a new initial chunk fails · a `maplibre-*` modulepreload fails · the d3 marker in the entry fails · the Auth0 marker fails · the OIDC marker fails · missing `index.html` errors · a 6 KB shrink prints the ratchet note and exits 0 · `--write-baseline` round-trips.

### `scripts/publish-web-assets.mjs` fixtures (≈7)
A referenced key is kept · an unreferenced key under 30 days is kept · an unreferenced key over 30 days is deleted · non-`assets/` keys are ignored · an empty build refuses · more than 1,000 deletions batch · `--dry-run` runs no `aws` command.

### `apps/web`
- `src/__tests__/chunk-reload.util.test.ts` (5): the first error reloads and records the time · a second within 10 s doesn't reload · after 10 s it reloads again · a throwing storage still reloads once · the uninstaller removes the listener.
- `src/__tests__/bootstrap-imports.guard.test.ts` (2): `main.tsx` imports no `./modules/<Name>` barrel (only `…/utils/register.util`) · `D3WidgetGate.component.tsx` has no static import of `./D3Widget.component`.
- `src/__tests__/Auth.provider.test.tsx` (updated, +3): Auth0 config renders children once `Auth0Session` resolves · OIDC config likewise · incomplete OIDC config still throws before any lazy load. Existing cases await the lazy provider.
- `src/modules/D3Widget/__tests__/D3WidgetGate.test.tsx` and `register.util.test.tsx` (updated): an in-view gate renders the placeholder, then the widget after the lazy import.

### `packages/core`
- The existing `base.model` update/merge tests and `date.factory` tests stay green unchanged. They are the behavioural contract for the import swaps.
- `src/__tests__/package-side-effects.test.ts` (2): `package.json` `sideEffects` is exactly `["*.css"]` · no file under `src/` (excluding tests and stories) has a top-level call statement, so the declaration stays true.

**Totals ≈ 30 new or changed cases**, plus the unchanged suites as regression.

## Acceptance criteria
- [ ] `index.html` on app-dev and prod has no `modulepreload` for `maplibre-*`. A cold load of a non-map, non-D3 page fetches no MapLibre chunk, d3 source or sign-in SDK other than the session's own.
- [ ] A `geo` block and a `d3` block render, each loading its chunk on first use. Maps still get their worker.
- [ ] Hosted Auth0 sign-in and residency OIDC sign-in (bundled Keycloak) both work. The initial load contains neither SDK.
- [ ] `lint:web-bundle` passes against a committed baseline whose `totalBrotli` is < 450 KB. A PR adding a static import of a lazy module, or growing a chunk past tolerance, fails Static Checks with the chunk and delta named.
- [ ] `curl -I` on app-dev: a new hashed asset returns `Cache-Control: public, max-age=31536000, immutable`; `/`, `/index.html` and `/version.json` return `no-cache`.
- [ ] A deploy invalidates only the four entry paths.
- [ ] After a deploy, the previous build's chunks are still in the bucket. Chunks superseded more than 30 days ago are pruned. A tab on the previous build lazy-loads a route.
- [ ] A tab whose chunk is gone reloads once onto the current build.
- [ ] The residency image serves `Content-Encoding: gzip` for JS/CSS to a client that accepts it, and still passes the Trivy gate and `lint:helm`.

## Risks & rollback
- **`Cache-Control` on the wrong file** (e.g. `immutable` on `index.html`) would pin users to a build. Mitigation: the asset pass is scoped to `--dist/assets` → `s3://…/assets`, and the smoke `curl`s both. Rollback: revert the workflow step and re-deploy (`cp` re-sets the metadata).
- **The prune deleting a live chunk.** It can only delete keys absent from the current build's `assets/` listing, and refuses on an empty build. Rollback: S3 versioning (already on) keeps the deleted object as a noncurrent version that can be restored.
- **The lazy auth provider** adds about one round trip before sign-in starts. It is fail-closed for OIDC as before. Rollback: revert the provider split.
- **`sideEffects` in core** could drop a CSS or side-effect import. Mitigation: core has no top-level calls (pinned by the test), and CSS is listed.
- **The budget flakes across machines:** brotli 11 is deterministic for identical input, and turbo replays an identical `dist`.

## Files touched
- **New:**
  - `apps/web/src/utils/chunk-reload.util.ts`
  - `apps/web/src/providers/Auth0Session.provider.tsx`
  - `apps/web/src/providers/OidcSession.provider.tsx`
  - `apps/web/src/__tests__/chunk-reload.util.test.ts`
  - `apps/web/src/__tests__/bootstrap-imports.guard.test.ts`
  - `apps/web/bundle-budget.json`
  - `packages/core/src/__tests__/package-side-effects.test.ts`
  - `scripts/check-web-bundle.mjs`
  - `scripts/publish-web-assets.mjs`
  - `release-notes/unreleased/1131-web-bundle.md`
- **Edit:**
  - `apps/web/src/main.tsx`
  - `apps/web/src/modules/D3Widget/D3WidgetGate.component.tsx`
  - `apps/web/src/providers/Auth.provider.tsx`
  - `apps/web/src/__tests__/Auth.provider.test.tsx`, `apps/web/src/modules/D3Widget/__tests__/D3WidgetGate.test.tsx`, `register.util.test.tsx`
  - `apps/web/Dockerfile`
  - `apps/web/nginx.conf`
  - `packages/core/package.json`
  - `packages/core/src/models/base.model.ts`
  - `packages/core/src/utils/date.factory.ts`
  - `package.json` (root script) and `package-lock.json`
  - `.github/workflows/static-checks.yml`, `deploy-dev.yml`, `deploy-prod.yml`
  - `CLAUDE.md`, `docs/CI.md`, `apps/web/README.md`, `deploy/helm/portalai/README.md`
- Possibly `apps/api/Dockerfile` (the lodash-es path).

## Next step
`docs/WEB_BUNDLE.plan.md`. About seven slices on this branch:
1. the guard, with today's baseline;
2. Map/D3 laziness + bootstrap guard test;
3. the auth split;
4. core `sideEffects`, lodash-es and date-fns, plus any measured lazy split (highlight.js is the likeliest), then ratchet the baseline;
5. chunk-reload recovery;
6. the publisher + both deploy workflows;
7. residency gzip, docs and the release note.
