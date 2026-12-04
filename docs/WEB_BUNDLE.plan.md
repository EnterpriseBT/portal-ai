# Web bundle size, chunking, caching and compression — Plan

**The plan lands the bundle guard first, so every later slice shows its delta in CI. Then it fixes each leak (MapLibre and d3, sign-in, core's barrel and lodash), adds the reload safety net, changes the deploy's upload, and ends with the residency image's gzip.**

Spec: `docs/WEB_BUNDLE.spec.md`. Discovery: `docs/WEB_BUNDLE.discovery.md`. Issue: #1131. No CloudFormation or IAM change (decided 2026-12-04).

Seven slices, each behind a green test suite and each leaving the repo compilable. They land as **commits on `feat/1131-web-bundle`**: one feature, one PR (per `docs/ISSUE_PR_WORKFLOW.md` → "Phase = commit, not PR").

Run tests through the npm scripts (never invoke jest directly):

```bash
cd apps/web && npm run test:unit
cd packages/core && npm run test:unit
npm run lint:web-bundle                          # fixtures, then the real dist
node scripts/publish-web-assets.mjs --self-test
```

Each slice: (1) write failing tests; (2) make the smallest change that greens them; (3) run them focused; (4) `npm run lint && npm run type-check` at the boundary; (5) next slice.

Sequencing rationale:
1. **The guard first**, with today's sizes and all four signatures allowed. It gates CI from day one, and each fix shows up as a measured drop.
2. **MapLibre and d3**, the biggest win (~236 KB MapLibre plus the d3 source). Leaf changes in web only.
3. **Sign-in**: independent of slice 2, but it touches the provider tree, so it goes on its own.
4. **Core**, after the web fixes. Its delta is then easy to read, and it's the slice that could need more splitting to reach the < 450 KB target.
5. **Reload recovery** before the deploy changes, so the app can recover from a missing chunk before the deploy starts keeping them.
6. **The deploy**: the only slice that changes how production is served. Late, so it ships the final bundle.
7. **Residency gzip** and the remaining docs: independent, last.

---

## Slice 1 — The bundle budget guard

`lint:web-bundle` measures the initial load and gates Static Checks against a baseline of today's build.

**Files**

- New: `scripts/check-web-bundle.mjs`: fixtures, the real-tree check, `--self-test`, `--write-baseline`, `--dist` (spec "scripts/check-web-bundle.mjs").
- New: `apps/web/bundle-budget.json`, written by `--write-baseline` from a fresh `main`-equivalent build, with `allowSignatures: ["maplibre", "d3", "auth0", "oidc"]`.
- Edit: root `package.json`: `"lint:web-bundle": "node scripts/check-web-bundle.mjs"`.
- Edit: `.github/workflows/static-checks.yml`: a "Web bundle budget" step after `Build`.
- Edit: `docs/CI.md` and `CLAUDE.md` → "CI gating": the step, the baseline file, how to ratchet, and that `allowSignatures` must end empty.

**Steps**

1. **Tests (spec fixtures ≈11, plus 2 for `allowSignatures`).**
   - **Spec fixtures:** within budget · total over · chunk over · new initial chunk · `maplibre-*` preload · d3 marker · Auth0 marker · OIDC marker · missing `index.html` · ratchet note · `--write-baseline` round-trip.
   - **Allowlist fixtures:** an allowed signature passes · an allowed signature the build no longer trips prints "remove it".
   - Run `--self-test`; it fails, since the script is a stub.
2. **Implement.**
   - Pick the `LAZY_SIGNATURES` / `AUTH_SIGNATURES` marker strings by grepping today's `dist/assets/index-*.js` and `maplibre-*.js`, and record why each is stable (e.g. the d3 UMD banner `https://d3js.org`).
   - Write the baseline.
   - Green.
3. `npm run lint:web-bundle` passes on a fresh build. Run lint + type-check.

**Done when:**
- the fixtures pass;
- the real check passes against `bundle-budget.json` (today: ~811 KB, all four signatures allowed);
- Static Checks runs the step.

**Risk:**
- A marker that also appears in an unrelated chunk would be a false positive. Choose library-internal strings, and confirm each is absent from the other initial chunk.
- Brotli 11 on ~3 MB takes a few seconds, which is acceptable in Static Checks.

---

## Slice 2 — MapLibre and d3 load lazily

The bootstrap imports the register utils directly, and the D3 gate lazy-loads its widget.

**Files**

- Edit: `apps/web/src/main.tsx`: the direct `register.util` imports.
- Edit: `apps/web/src/modules/D3Widget/D3WidgetGate.component.tsx`: `React.lazy` + `Suspense` with the placeholder.
- New: `apps/web/src/__tests__/bootstrap-imports.guard.test.ts`.
- Edit: `apps/web/src/modules/D3Widget/__tests__/D3WidgetGate.test.tsx`, `register.util.test.tsx`: await the lazy widget.
- Edit: `apps/web/bundle-budget.json`: drop `maplibre` and `d3` from `allowSignatures`, and `--write-baseline`.
- New: `release-notes/unreleased/1131-web-bundle.md` (`kind: update`; spec copy). This is the first shipped-source slice.
- Edit: `apps/web/README.md`: the lazy-module rule (bootstrap imports a module's `register.util`, never its barrel).

**Steps**

1. **Tests:**
   - the bootstrap guard (2): no barrel import in `main.tsx` · no static `./D3Widget.component` import in the gate;
   - the gate tests updated to expect the placeholder, then the widget.
   - Run; the guard fails.
2. **Implement** the two changes. Green.
3. **Build:**
   - `index.html` has no `maplibre` modulepreload;
   - `lint:web-bundle` with `maplibre` and `d3` removed from the allowlist passes after `--write-baseline`;
   - record the new total in the commit message.
   - Run lint + type-check.

**Done when:** the guard tests pass, and the budget passes with only `auth0` and `oidc` allowed. A `geo` and a `d3` block still render in the dev stack (checked by eye here; the smoke covers it).

**Risk:** the D3 placeholder now also shows while the chunk loads. It's the same component the gate shows offscreen, so there's no layout shift.

---

## Slice 3 — Sign-in loads only its own library

The provider split from the spec ("Sign-in providers").

**Files**

- New: `apps/web/src/providers/Auth0Session.provider.tsx`, `OidcSession.provider.tsx` (bridges moved verbatim).
- Edit: `apps/web/src/providers/Auth.provider.tsx`: no SDK imports; lazy sessions behind `Suspense fallback={null}`; `resolveOidcSettings` still runs first.
- Edit: `apps/web/src/__tests__/Auth.provider.test.tsx`: the three new cases; existing cases await the lazy provider.
- Edit: `apps/web/bundle-budget.json`: `allowSignatures: []`, and `--write-baseline`.

**Steps**

1. **Tests (spec +3):**
   - Auth0 config renders children after the lazy load;
   - OIDC likewise;
   - incomplete OIDC config throws before any lazy load.
   - Run; the new cases fail, or the existing ones break on the moved modules.
2. **Implement** the split. Green across all `auth-*` and `Authorized*` suites (`npm run test:unit -- --testPathPattern='Auth|auth-|Authorized'`).
3. **Build:** the entry chunk has neither SDK marker, and the budget passes with an empty allowlist. Run lint + type-check.

**Done when:** `allowSignatures` is `[]` and every auth suite passes.

**Risk:** tests that mock `@auth0/auth0-react` partially (`project_web_partial_module_mocks`) may need the new module path. Fix the mocks; don't loosen the code.

---

## Slice 4 — Core: `sideEffects`, lodash-es, date-fns, and the remaining eager weight

**Files**

- Edit: `packages/core/package.json`: `"sideEffects": ["*.css"]`; swap `lodash`/`@types/lodash` for `lodash-es`/`@types/lodash-es`.
- Edit: `packages/core/src/models/base.model.ts`, `src/utils/date.factory.ts`.
- New: `packages/core/src/__tests__/package-side-effects.test.ts`.
- Edit: `package-lock.json`. Check `apps/api/Dockerfile` resolves `lodash-es` for core at runtime (`project_core_only_dep_bump_breaks_prod_image`); edit it if not.
- Edit: `apps/web/bundle-budget.json` (`--write-baseline`).
- Maybe: a measured lazy split, highlight.js the likeliest (see step 3).

**Steps**

1. **Tests (spec 2):** the `sideEffects` value · no top-level call statements in `src/`. The existing `base.model` and `date.factory` suites are the behaviour contract. Run; the first fails.
2. **Implement** the package and import changes. Green: core `test:unit`. Then a **full root `npm run build`** (`feedback_core_model_change_run_full_build`).
3. **Measure.** Run `vite build --sourcemap` locally (not committed) and break down the entry chunk.
   - **Total < 450 KB:** ratchet and stop.
   - **Not under it:** move the largest remaining eager library (highlight.js through `registerMarkdownCodeHighlighting`, the markdown pipeline, or `@dnd-kit`) behind `React.lazy`, with a test like slice 2's bootstrap guard, and re-measure.
   - If two such moves still don't reach the target, stop and bring the measurement back to the spec rather than lowering the target quietly.
4. `--write-baseline`. Run lint + type-check, and the API's `npm run build` (core's dependency changed).

**Done when:** the core suites pass, the root build is green, and the baseline's `totalBrotli` is < 450 KB.

**Risk:** this is the only slice whose size outcome is uncertain. The stop-and-report rule in step 3 keeps the target honest.

---

## Slice 5 — A tab that misses a chunk reloads once

**Files**

- New: `apps/web/src/utils/chunk-reload.util.ts`, `apps/web/src/__tests__/chunk-reload.util.test.ts`.
- Edit: `apps/web/src/main.tsx`: `installChunkReloadRecovery(window, window.sessionStorage)` before `createRoot`.

**Steps**

1. **Tests (spec 5):** the first error reloads and records · a second within 10 s doesn't · after 10 s it reloads · a throwing storage reloads once · the uninstaller removes the listener. Run; they fail.
2. **Implement.** Green. Extend the bootstrap guard test to assert `main.tsx` installs it (+1).
3. Lint + type-check. The budget step absorbs the few hundred bytes; ratchet only if it trips.

**Done when:** the suites pass. Locally, deleting a lazy route's chunk from `dist` and navigating to that route reloads once (`vite preview`).

**Risk:** a chunk that's missing for a reason a reload can't fix reloads once, then fails as today. The guard window bounds it.

---

## Slice 6 — The deploy keeps old assets, sets caching headers and narrows invalidation

**Files**

- New: `scripts/publish-web-assets.mjs` (spec "scripts/publish-web-assets.mjs"; `planPrune` exported).
- Edit: `.github/workflows/deploy-dev.yml:368-378`, `deploy-prod.yml:370-377`: the publisher step; invalidation `--paths "/" "/index.html" "/version.json" "/config.js"`.
- Edit: `apps/web/README.md`: deploy caching, the 30-day retention, and the reload safety net.

**Steps**

1. **Tests (spec ≈7 fixtures):** keep referenced · keep young unreferenced · delete old unreferenced · ignore non-`assets/` keys · refuse an empty build · batch over 1,000 · `--dry-run` runs nothing. Run `--self-test`; it fails.
2. **Implement.** Green.
3. **Read-only check against app-dev**, with your AWS credentials: `node scripts/publish-web-assets.mjs --bucket <dev bucket> --dist apps/web/dist --dry-run` prints the three upload commands and a prune plan. The plan is empty today (`--delete` already removed every old asset), and **nothing is written**.
4. `lint:ci-cache` (the workflow edits) + lint + type-check.

**Done when:** the fixtures pass, the dry run against app-dev shows the expected commands with an empty prune plan, and both workflows call the script.

**Risk:**
- This slice changes production serving, and only takes effect when the merge deploys. The smoke checks `curl -I` headers and stale-tab behaviour on app-dev before the prod release.
- Rollback is reverting the step (the next deploy re-uploads with `sync --delete`).

---

## Slice 7 — Residency gzip and the remaining docs

**Files**

- Edit: `apps/web/Dockerfile` (the `gzip -9 -k` step), `apps/web/nginx.conf` (the gzip directives).
- Edit: `deploy/helm/portalai/README.md`: the web image serves gzip.
- Edit: the `CLAUDE.md` / `docs/CI.md` / `apps/web/README.md` wording, if any earlier slice's docs drifted.

**Steps**

1. **Test:**
   - build the image locally (DooD: `docker build -f apps/web/Dockerfile .`);
   - run it;
   - `curl -sI -H 'Accept-Encoding: gzip' localhost:<port>/assets/<entry>.js` returns `Content-Encoding: gzip` with the `.gz` sibling's length;
   - without the header, the response is uncompressed.
   - This is a manual integration check, recorded in the commit message (no jest surface for nginx). `lint:helm` stays green.
2. **Implement.** Re-run the check.
3. Lint.

**Done when:** the local image serves gzip as above, and the Trivy gate runs on the merge's `deploy-dev` image build.

**Risk:** `gzip -9 -k` grows the image by roughly a third of the assets' size. That's acceptable, and noted in the Helm README.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Guard + today's baseline (all four signatures allowed) + Static Checks step + CI docs | fixtures; real check passes |
| 2 | Map/D3 lazy + bootstrap guard + release note + README rule | `maplibre`/`d3` un-allowed |
| 3 | Lazy sign-in providers | `allowSignatures: []` |
| 4 | Core `sideEffects`/lodash-es/date-fns (+ measured splits) | baseline < 450 KB, root build green |
| 5 | Reload once on a missing chunk | util tests |
| 6 | Publisher + both deploy workflows | fixtures; app-dev dry run |
| 7 | Residency gzip + Helm README | local image check |

## Cross-slice notes

- **The baseline is rewritten in slices 1–4** with `--write-baseline`, each commit stating the new total. A slice that grows the bundle fails CI by design; ratcheting **down** is the only normal edit.
- **Release note:** added in slice 2, the first shipped-source change. Its copy covers the whole PR.
- **Docs move with their surface:** CI docs in 1, the lazy-module rule in 2, deploy caching in 6, Helm in 7. Re-read them together in 7.
- **Turbo cache:** Static Checks may restore `apps/web/dist` from cache. The guard reads `dist`, not Vite's console output, so a cache hit is measured correctly.
- **Core dependency change (slice 4):** run the full root build before pushing; a core change ripples into web/site fixtures (`feedback_core_model_change_run_full_build`).
- **Smoke (after implementation):** most of it is on app-dev after the merge (headers, invalidation, old-asset survival, prod after its release). Local covers bundle composition, sign-in for both providers (residency via the image with OIDC config) and reload recovery.

## Next step

Implementation begins on this branch with slice 1, tests first, once the discovery, spec and plan are confirmed.
