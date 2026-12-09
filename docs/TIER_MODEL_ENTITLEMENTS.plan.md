# Tier model entitlements — Plan

**This plan implements `allowedModels` and `byoModelCredentials` as tier entitlements, TDD-sequenced. It covers the canonical `tier apply` comparison, the fields end to end, the CLI flags for custom tiers, the predicate, `EntitlementService` and the resolver seam, and then the pricing re-run and Help.**

Spec: `docs/TIER_MODEL_ENTITLEMENTS.spec.md`. Discovery: `docs/TIER_MODEL_ENTITLEMENTS.discovery.md`. Issue: #1177 (epic #1175). Builds on #1172 (`AiService.resolveModel`, roles, usage logging) and #1176 (the install catalog and `entriesForRole`), both merged into `epic/ai-model-control`.

The work is six slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1177-tier-model-entitlements`**, and the PR targets `epic/ai-model-control`.

Run tests from each package, narrowed with `-- --testPathPattern`. Never invoke jest directly.

```bash
cd packages/core && npm run test:unit
cd packages/devops-cli && npm run test:unit
cd apps/api && npm run test:unit
cd apps/api && npm run test:integration
cd apps/web && npm run test:unit
```

Each slice:
1. Write failing tests.
2. Make the smallest change that turns them green.
3. Run the focused tests.
4. At the boundary, run `npm run lint && npm run type-check`; slice 2 runs the root `npm run build`.
5. Move to the next slice.

Sequencing rationale:
- **Slice 1:** canonical `eqJson`. Pure CLI logic, with no new field, so slice 2's jsonb map converges cleanly the moment it exists.
- **Slice 2:** the two fields end to end, in one slice because three guards force it. Core's catalog↔`TierSchema` mirror test, the API's `IsAssignable` type checks and the CLI's #701 "every catalog field converged" test each fail when one layer has the field and another doesn't. It carries the release note, since it's the first slice to change shipped source.
- **Slice 3:** the `tier create` / `tier update` flags. These need slice 2's schema and nothing after it.
- **Slice 4:** `tierEntriesForRole` and the SaaS id test. A pure function over slice 2's types.
- **Slice 5:** `EntitlementService` and the resolver seam, which compose slices 2 and 4. **#1179 unblocks after this slice**, because its save route and resolver input both exist then.
- **Slice 6:** the pricing re-run, Help, the Helm README and the CLI runbook.

---

## Slice 1: canonical `eqJson` in `tier apply`

Postgres `jsonb` re-orders object keys on read, so today any jsonb object field (`perToolCaps`, `overage`) can show a false diff.

**Files**

- Edit: `packages/devops-cli/src/commands/tier.ts`. `eqJson` (`:137`) compares after sorting object keys recursively; array order stays significant.
- Edit: `packages/devops-cli/src/__tests__/tier.test.ts`.

**Steps**

1. **Tests (spec devops-cli: key-reordered map, reordered array).** Use `computeTierChanges` with a live row whose `perToolCaps` object has its keys in a different order: it reports no change. A reordered `builtinToolpacks` array reports a change. Run; fail on the first.
2. **Implement** the sort-keys `stableStringify` that `eqJson` uses. Green.
3. Lint + type-check.

**Done when:** both cases pass and the existing tier tests stay green.

**Risk:** a field that relied on key order. None exists, since every converged object is a map.

---

## Slice 2: `allowedModels` and `byoModelCredentials` end to end

**Files**

- Edit: `packages/core/src/models/tier.model.ts`. Add `AllowedModelsSchema` / `AllowedModels`, and add both fields to `TierEntitlementsSchema` and `TierSchema`.
- Edit: `packages/core/src/registries/tier-catalog.ts`. Add the fields to `TierCatalogEntrySchema` and the four values from the spec's table.
- Edit: `apps/api/src/db/schema/tiers.table.ts`. Two columns.
- New: `apps/api/drizzle/0150_tier-model-entitlements.sql`, `meta/_journal.json` and its snapshot (`npm run db:generate -- --name tier-model-entitlements`, then `npm run db:migrate`).
- Edit: `apps/api/src/services/tier.service.ts`. `tierPolicyFromRow` maps both fields; a malformed map warns and maps to `{}`.
- Edit: `packages/devops-cli/src/commands/tier.ts`. Add both fields to `CONVERGED_POLICY_FIELDS`; `buildTierCreateValues` defaults to `{}` and `false`.
- Edit: `packages/devops-cli/src/tables.ts`. Two mirror columns.
- Edit: TierPolicy fixtures in `apps/web/src/__tests__/TierCard.component.test.tsx` and `SubscriptionBilling.component.test.tsx`, plus core contract fixtures if type-check names them (`__tests__/contracts/billing.contract.test.ts`).
- New: `release-notes/unreleased/1177-tier-model-entitlements.md`, `kind: feature`: "Each plan now includes a set of AI models. Every plan keeps each feature's standard model, and Plus and Pro add more choices for the assistant."
- Tests:
  - `packages/core/src/__tests__/models/tier.model.test.ts`
  - `packages/core/src/__tests__/registries/tier-catalog.test.ts`
  - `apps/api/src/__tests__/services/tier.service.test.ts`
  - `apps/api/src/__tests__/__integration__/db/tier-entitlements-schema.integration.test.ts`
  - `packages/devops-cli/src/__tests__/tier.test.ts`

**Steps**

1. **Tests:**
   - core model (5): the schema accepts a partial map and `{}`; it rejects an unknown role, an empty id and a non-array; entitlements require both fields;
   - catalog (3): mirror, per-role monotonicity, `byoModelCredentials` values;
   - `TierService` (2): both fields mapped; a malformed map gives `{}` plus a warn;
   - integration (2): a raw INSERT gets `{}` and `false`; a map round-trips;
   - CLI (3): converged (the #701 guard), an `allowedModels` drift converged, `buildTierCreateValues` defaults.

   Run; fail.
2. **Implement** the core schema, then the catalog values, then the table and migration, then the `TierService` mapping, then the CLI field list and mirror. Fix web fixtures as type-check names them. Green.
3. Root `npm run build` (core's NodeNext build needs `.js` on the new relative import), lint and type-check across the monorepo. `npm run lint:release-notes`.

**Done when:** the 15 cases pass, `tables-parity.test.ts` is green, the root build passes, and a local `portalops tier apply --env local` shows the two new fields converging. A second run shows no changes.

**Risk:**
- The core field ripples into web and site typed fixtures, so the root build is the check rather than the per-package type-check.
- The migration's journal and snapshot must be committed with the `.sql`.

---

## Slice 3: `--allowed-models` / `--byo-model-credentials` on `tier create` and `tier update`

**Files**

- Edit: `packages/devops-cli/src/commands/tier.ts`. `TierWriteInput` gains both fields; `tierCreate` / `tierUpdate` pass them through, and update writes only those provided.
- Edit: `packages/devops-cli/src/bin.ts` (`:427`, `:447`). Add both options; `writeInput` parses `--allowed-models` with `AllowedModelsSchema` and `--byo-model-credentials` as `true|false`, and either failure is a usage error (exit 2).
- Edit: `packages/devops-cli/COMMANDS.md`. Update the `tier create` / `tier update` synopses and add one example of a residency custom tier listing its install's ids.
- Tests: `packages/devops-cli/src/__tests__/tier.test.ts`.

**Steps**

1. **Tests (spec devops-cli, 5):**
   - a valid `--allowed-models` is written;
   - invalid JSON exits 2;
   - an unknown role exits 2;
   - `--byo-model-credentials maybe` exits 2;
   - `update` with only `--allowed-models` sets only that field.

   Run; fail.
2. **Implement.** Green.
3. Lint + type-check; rebuild the CLI's `dist` before any manual `npx portalops` check.

**Done when:** the 5 cases pass and `COMMANDS.md` matches `--help`.

**Risk:** none beyond flag parsing.

---

## Slice 4: `tierEntriesForRole` and the SaaS id test

**Files**

- Edit: `apps/api/src/config/ai-catalog.config.ts`. Add `tierEntriesForRole(role, allowed, now, config)` next to `entriesForRole` (`:657`), with a module-level warned-id set and a test reset hook.
- Edit: `apps/api/src/__tests__/config/ai-catalog.config.test.ts`.
- New: `apps/api/src/__tests__/config/tier-catalog-models.test.ts`.

**Steps**

1. **Tests (spec api: 7 predicate cases + 2 SaaS id cases):**
   - `{}` gives the default only;
   - a listed id adds its entry;
   - the default isn't duplicated;
   - an unknown id is skipped and warns once over two calls;
   - retired and `byoOnly` ids are dropped;
   - a wrong-role id is dropped;
   - the order is the default, then catalog order;
   - every `TIER_CATALOG` id is in `DEFAULT_CATALOG` for its role;
   - no listed id is retired.

   Run; fail.
2. **Implement.** Green.
3. Lint + type-check.

**Done when:** the 9 cases pass. Nothing calls `tierEntriesForRole` yet outside tests.

**Risk:** none. The function is pure over config.

---

## Slice 5: `EntitlementService.modelChoices` / `modelEntitled` and the resolver seam

**Files**

- Edit: `apps/api/src/services/entitlement.service.ts`. Add the two static methods through `resolvePolicy`.
- Edit: `apps/api/src/services/ai.service.ts`:
  - `AiPlatformSelection`, and `selection?` on `AiCallContext`;
  - `resolveModel` serves an entitled selection, and otherwise serves the default and logs `ai.selection_not_entitled`;
  - the `AiCallContext` JSDoc no longer says "unused until #1179".
- Tests:
  - `apps/api/src/__tests__/services/entitlement.service.test.ts`
  - `apps/api/src/__tests__/services/ai.service.test.ts`

**Steps**

1. **Tests:**
   - entitlement (4): `modelChoices` follows the org's tier; `modelEntitled` is true for the default on `standard`; Opus is entitled on `pro` and not on `plus`; an unresolvable policy throws;
   - resolver (4): no selection gives the default; an entitled selection is served and its attribution names it; a non-entitled selection gives the default plus the warn; a retired id gives the default.

   Run; fail.
2. **Implement.** Green. The three wrappers are untouched, because they don't pass `selection` until #1179.
3. Lint + type-check. Run the AI and portal service suites, since `resolveModel`'s signature widened.

**Done when:** the 8 cases pass and existing `ai.service` and `portal.service` tests are unchanged and green.

**Risk:** a behavioural change to the default path. The "no selection gives the default" case pins it.

---

## Slice 6: pricing re-run, Help, Helm README

**Files**

- Edit: `docs/TIER_PRICING_MODEL.md`:
  - **§1:** a Haiku 4.5 row (input, output, cache) re-fetched from the pricing page with an as-of date; the note at `:9` names each tier's allowed agent models, not only the defaults.
  - **§3:** the Opus agent turn (cold and warm), scaled from #1232's Sonnet basis by the rate ratio and cross-checked against `ai.usage` lines (role `agent`) from an app-dev Opus turn where one can be run.
  - **§5:** a #1177 re-run block, with T1–T3 per tier at its costliest allowed agent model (Sonnet for `standard` and `plus`, Opus for `pro`) and the caps unchanged; it names #1227 as the remedy for Pro.
  - **§6:** a one-line decision entry.
  - **§7:** a step that re-checks each tier's `allowedModels`, and prices a new catalog model before any tier lists it.
- Edit: `packages/core/src/content/glossary.util.ts`. "Plan Entitlement" (`:338`) covers AI models too.
- Edit: `packages/core/src/content/faq.util.ts`. Add "Which AI models does my plan include?", naming the SaaS models by display name: every plan keeps each feature's standard model; Plus adds Haiku for the assistant; Pro adds Opus; models on your own provider account from Plus. Add `aliases` if findability needs them.
- Edit: `deploy/helm/portalai/README.md`. Next to the catalog values: an install's own models become choosable through a custom tier's `--allowed-models`.
- Tests: `packages/core/src/__tests__/content/help-findability.test.ts` (1).

**Steps**

1. **Test (spec content, 1):** "which AI models does my plan include" finds the new FAQ entry. Run; fail.
2. **Write** the FAQ entry and the glossary update; green. Then the pricing doc and the README.
3. Lint + type-check; run the permission-copy guards (core content), since the FAQ mentions accounts.

**Done when:** findability passes, the copy guards pass, and §5 states every tier's T1–T3 result at its allowed models.

**Risk:** the FAQ is a public promise on the marketing site. It names only what this epic ships, and the picker is #1179's, inside the same epic release.

---

## Sequence summary

| Slice | Lands | Gate |
|---|---|---|
| 1 | Canonical `eqJson` | 2 CLI cases |
| 2 | Both fields: core, catalog, migration, `TierService`, CLI convergence, release note | 15 cases + root build + local `tier apply` round-trip |
| 3 | Custom-tier flags + `COMMANDS.md` | 5 CLI cases |
| 4 | `tierEntriesForRole` + SaaS id test | 9 API cases |
| 5 | `EntitlementService` + resolver seam (unblocks #1179) | 8 API cases |
| 6 | Pricing re-run, Help, Helm README | 1 findability case + copy guards |

Total ≈ 40 cases, matching the spec.

## Cross-slice notes

- **Stale builds.** After slice 2, rebuild `packages/core` before running API or CLI tests: the API dev server and `npx portalops` read `dist`, not `src`.
- **Release order.** The epic's prod release needs `portalops tier apply --env prod --yes --confirm-prod` after migration 0150. Pro's Opus listing waits on #1227's price, or is trimmed first (spec Key decision 6). These deploy-only checks go on the epic's final smoke checklist.
- **app-dev convergence** (`tier apply --env app-dev --yes`) runs after the PR merges into the epic branch, as the acceptance criterion's app-dev round-trip. app-dev deploys from `main`, so the migration only reaches app-dev with the epic. Until then the round-trip is proven locally. This ticket's smoke doc marks the app-dev and prod checks as deferred to the epic's final smoke checklist.
- **Docs in this PR:**
  - `docs/TIER_PRICING_MODEL.md`, glossary and FAQ (slice 6);
  - `COMMANDS.md` (slice 3);
  - the Helm README (slice 6);
  - the release note (slice 2).

  No tool description or system prompt changes: the agent doesn't choose models.

## Next step

Implementation begins on this branch with slice 1, tests first, one commit per slice, once the plan is confirmed.
