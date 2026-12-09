# Tier model entitlements — Discovery

**Issue:** [EnterpriseBT/portal-ai#1177](https://github.com/EnterpriseBT/portal-ai/issues/1177) · epic [#1175](https://github.com/EnterpriseBT/portal-ai/issues/1175) · decisions inherited from `docs/AI_MODEL_CONTROL.discovery.md` (#1170)

**Why this exists.** The model behind an AI feature sets the cost of using it. An Opus agent turn costs about 1.67× a Sonnet one (`docs/TIER_PRICING_MODEL.md` §1: $5/$25 against $3/$15 per 1M tokens). The per-tier turn caps (9 / 13 / 26 a day) were sized at Sonnet 4.6. Once #1179 lets an org choose its models, an unrestricted choice on the platform's account would make every cap and price in the pricing model wrong. Tiers already gate the toolpacks an org can use. This ticket makes the models an org can choose a second gated entitlement of the same kind.

The epic settled the rules (#1170, Decisions 4, 5 and 8). Each role's default is always allowed. The tier list governs platform-account selections only, and an org on its own account reaches catalog entries, `byoOnly` included, under `byoModelCredentials`. Caps are sized for the costliest agent model a tier allows, with no per-model weighting, and they stay generous. `byoModelCredentials` is on `plus`, `pro` and `enterprise`. What this ticket decides is the data shape, where enforcement sits while #1179's selection doesn't exist yet, and which models each tier lists.

This is the tier data and resolver check that every later model choice in the epic is admitted through.

## The current shape

### Tier policy (core → table → service)

| Piece | Location | Note |
|---|---|---|
| Entitlements | `packages/core/src/models/tier.model.ts:70` | `builtinToolpacks: string[]` plus three booleans. The doc at `:62-67` sets the precedent that rows are data, and unknown slugs are ignored with a warn |
| Policy | `tier.model.ts:85` (`entitlements` `:96`, `agentTurns` `:100`) | The nested shape consumers read; `TierSchema` (`:117`) is the flat row |
| Catalog | `packages/core/src/registries/tier-catalog.ts:108` | `agentTurnsPerDay` 9/13/26/null (`:128,167,216,245`). Pack slugs are compile-checked (`:46`); model ids can't be, because the model catalog is install config in the API |
| Table | `apps/api/src/db/schema/tiers.table.ts:57` | `builtin_toolpacks` jsonb, `notNull().default([])`, which fails closed; the booleans default false (`:62-70`). Bidirectional type guards in `db/schema/type-checks.ts:193-202` |
| Service | `apps/api/src/services/tier.service.ts:34-74` | `tierPolicyFromRow` adds `ALWAYS_ENTITLED_PACKS` (`:65`); 60 s per-slug cache (`:22`) |
| Entitlement checks | `apps/api/src/services/entitlement.service.ts:263-298` | Each accessor goes through `resolvePolicy`, which throws when no policy resolves (`:81-84`) |
| Exposure | `billing.router.ts:98` (`policy: TierPolicySchema`), `organization.router.ts:1274`, `public-site.router.ts:95` | Site config is a `strictObject` (`site-config.contract.ts:27-60`); a new field there needs a `.default()` |

### `portalops tier apply`

`packages/devops-cli/src/commands/tier.ts` converges rows to `TIER_CATALOG` from core (`:320`). It does this only for `CONVERGED_POLICY_FIELDS` (`:62-94`), and the #701 comment at `:80-81` records why that list matters. Comparison is `eqJson`, which is `JSON.stringify` equality (`:137`). That is key-order sensitive, and Postgres `jsonb` re-orders object keys on read. `buildTierCreateValues` (`:401-422`) hardcodes defaults for custom tiers, and `tier create` / `tier update` take only display name, CTA, overage, price, visibility and description (`TierWriteInput`, `:384-392`). Three tests hold the CLI in step:
- the table mirror (`packages/devops-cli/src/tables.ts:33-68`), held by `__tests__/tables-parity.test.ts:38-41`;
- every catalog field converged or excluded on purpose (`__tests__/tier.test.ts:426`);
- per-field convergence tests (`:349`, `:390`), which serve as templates.

### Models (#1172 / #1176)

| Piece | Location | Note |
|---|---|---|
| Roles | `packages/core/src/registries/ai-model-roles.ts:11-18` | Six roles. `AiAccount` is only `"platform"` until #1181 (`:74`) |
| Install catalog | `apps/api/src/config/ai-catalog.config.ts:118-130,158-160` | From `AI_MODEL_CATALOG` and the Helm values. Each entry has `id`, `roles[]`, `capabilities`, `byoOnly` and `deprecated`. **No rates** |
| SaaS catalog | `ai-catalog.config.ts:205-209` | Sonnet 4.6, Opus 4.8 and Haiku 4.5, each serving every role |
| Role defaults | `apps/api/src/config/ai-models.config.ts:61-93` | agent → Sonnet, chart_codegen → Opus, setup roles → Haiku, each overridable by `AI_MODEL_<ROLE>` |
| Platform choices | `entriesForRole(role, now)`, `ai-catalog.config.ts:657` | Entries for the role that are not `byoOnly` and not retired. Written "for #1177 and #1179" |
| Resolver | `AiService.resolveModel`, `apps/api/src/services/ai.service.ts:554` | **Synchronous** and install-only: `roleEntry` (`ai-catalog.config.ts:637`) always returns the default. `organizationId` is "unused for resolution until #1179/#1181" (`ai.service.ts:129-134`). Three callers (`:624,711,764`) |
| Usage log | `ai.service.ts:247-268` | `ai.usage` with role, model, account, org and token splits (cached, uncached, cache write by TTL) |

### Caps and pricing

`AgentTurnCeilingService.checkAdmission` (`agent-turn-ceiling.service.ts:39-92`) reads `policy.agentTurns` and fails open. `docs/TIER_PRICING_MODEL.md` §5's #1226/#1232 re-run already has `plus` and `pro` **failing T1 and T2 at Sonnet**, with all-cold ceilings of $105.8 against $58 and $295.7 against $198. §6 (`:204`) leaves caps and prices to a separate ticket, which is #1227. §7 (`:208`) is a five-step checklist with nothing per tier or per model.

### Help

The glossary's "Plan Entitlement" (`packages/core/src/content/glossary.util.ts:338`) covers toolpacks only. `faq.util.ts` has plan entries (`:101,115,122`) and nothing about models. Both render on the marketing site. `TierCard.component.tsx:88-108` lists seats, turns and packs, with no models.

## The design space

### Decision 1 — Shape of `allowedModels`

**A. A per-role map** of catalog ids, partial: `{ agent?: string[], chart_codegen?: string[], … }`. A role left out means its default only. **B. A flat id list**, each id applying to every role its catalog entry serves. **C. A per-role map with a `"*"` wildcard** that means every platform entry the install offers for the role.

The SaaS catalog serves every role from every entry (`:205-209`), so B can't allow Opus for `chart_codegen` without also allowing it for `agent`. The agent role is the one the caps are priced against. C covers residency installs whose operator catalog uses ids no shared tier names (an in-cluster `gpt-oss-120b`). It does that by letting the live catalog widen a tier, so what a tier allows is no longer readable from the tier.

| | A | B | C |
|---|---|---|---|
| Expresses "Opus for charts, not agent" | Yes | No | Yes |
| What a tier allows is read from the tier | Yes | Yes | Not for `"*"`: depends on each install's catalog |
| A new catalog model reaches a tier | Only when listed and applied | Same | Silently, on every `"*"` role |
| Residency install's own ids | Through a custom tier (Decision 6) | Same | `"*"` |
| `tier apply` diff | Object (key order) | Array | Object (key order) |

**Decided: A** (confirmed by the user: explicit over a wildcard). Every model a tier allows is named in its data. Role keys are validated against `AI_MODEL_ROLES` in core. Ids stay plain strings, ignored with a warn when the install lacks them, which follows the `builtinToolpacks` precedent. There are no reserved values. The column is `allowed_models jsonb NOT NULL DEFAULT '{}'`, which fails closed to defaults only.

### Decision 2 — Where enforcement sits before #1179

Until #1179 ships, no org selection exists, so every resolve is the default, and the default is always allowed.

- **A.** One pure function: `allowedEntries(policy, role, config, now)` = (`entriesForRole` ∩ the tier list) ∪ the role default. `EntitlementService.modelEntitled(orgId, role, modelId)` wraps it. The resolver gains an optional `selection` input that it checks with the function, falling back to the default when the check fails. #1179's save route calls the same check and refuses.
- **B.** Make `resolveModel` look up the tier itself on every call.
- **C.** Defer enforcement to #1179.

| | A | B | C |
|---|---|---|---|
| Testable now | Yes (pure function, plus resolver with an injected selection) | Yes | No |
| Tier lookup per call | Only when a selection exists | Always | — |
| Matches the issue's deliverable | Yes | Yes | No |

**Lean: A.** The predicate lives in one place. Resolve and save call the same function, so they can't disagree. The resolver does no async tier read until there is something to check. The refusal is a new `403 AI_MODEL_NOT_ENTITLED`, defined here and thrown by #1179's route. When the tier can't be resolved, a platform selection falls back to the default. That is the epic's platform fallback. It is not a refusal, because no org should lose AI over a tier read.

### Decision 3 — What each tier lists, and the caps

Allowing a model cheaper than the default never raises the cost ceiling. Only a costlier agent model moves the caps.

- **A.** `standard`: `{}`, defaults only. `plus`: Haiku as an `agent` and setup-role alternative. `pro`: adds Opus for `agent`. `enterprise`: all three SaaS ids, listed on every role.
- **B.** As A, but `pro` doesn't list Opus for `agent`. The pricing stays Sonnet-based, and Opus remains a bring-your-own model.
- **C.** Every paid tier lists every SaaS model on every role.

| | A | B | C |
|---|---|---|---|
| Pro all-cold ceiling at 26/day | ≈ 26×30×$0.343 + $135 ≈ **$403** against $198 (T2) | $295.7 (fails today too) | Plus at Opus too: ≈ 13×30×$0.343 + $25.50 ≈ $159 against $58 |
| Upgrade story | Pro = strongest agent model | Model choice is weak on Pro | Flat |
| Turn caps | Unchanged numbers; #1227 prices Pro | Unchanged | — |

**Lean: A**, with caps kept at 9 / 13 / 26 / unlimited. Both paid tiers already fail T2 at Sonnet, and the issue sets the remedy as a price (#1227) or a narrower list, never a lower cap. This ticket's job is the honest number. §5 states the Opus-agent ceiling for `pro`, and #1227 prices it. `standard` lists nothing beyond the defaults, so its T3 result doesn't move.

### Decision 4 — `tier apply` convergence of a jsonb object

A. Make `eqJson` canonical (sorted keys, recursively) for every field. B. Normalize `allowedModels` alone before comparing. C. Store an array of `{role, id}` pairs.

**Lean: A.** Every jsonb object field (`perToolCaps`, `overage`) has the same latent false diff, and one canonical comparison fixes them all. `allowedModels` and `byoModelCredentials` join `CONVERGED_POLICY_FIELDS` and the `tables.ts` mirror. `buildTierCreateValues` gets fail-closed defaults (`{}`, `false`).

### Decision 5 — Validating ids that core can't see

A. Runtime only: ignore an unknown id and warn. B. Runtime, plus an API test that every id in `TIER_CATALOG` exists in `DEFAULT_CATALOG` and serves the role it's listed under.

**Lean: B.** A typo in a SaaS tier would otherwise silently degrade it to defaults. The test pins the SaaS catalog, and residency installs keep the ignore-and-warn rule.

### Decision 6 — Residency installs' own models

The shared tiers name SaaS ids, so on an install whose catalog holds `gpt-oss-120b` and `qwen3-27b` every shared tier resolves to that install's defaults.

- **A. A custom tier per install.** The operator creates an org-scoped tier with `portalops tier create` (the #241 negotiated-deal path) listing that install's ids. `tier create` and `tier update` gain `--allowed-models <json>`, validated against `AI_MODEL_ROLES` like the catalog.
- **B. Catalog entries name their tiers** (`tiers: ["enterprise"]` on an install entry), and a model is allowed when either side lists it.

| | A | B |
|---|---|---|
| Where a tier's models are read | The tier row | The tier row plus each install's catalog |
| New machinery | Two CLI flags | A catalog field, a union in the predicate, Helm schema |
| Fits how residency is sold | Yes: a negotiated deal already gets a custom tier | — |

**Decided: A** (confirmed by the user). The shared catalog stays SaaS-only. A residency deal's tier lists its install's models explicitly, like the rest of its negotiated terms.

> **Correction (2026-12-09, during implementation).** A residency (Helm) install never runs `portalops`: its database gets only the bootstrapped `standard` tier, and no supported tool manages its tiers. So A can't reach a residency install. **Decided instead** (confirmed by the user): on a residency install every organization uses each role's default, which the operator sets with `AI_MODEL_<ROLE>`. Model choice there waits for residency tier management, #1249. The `--allowed-models` / `--byo-model-credentials` flags still ship, for custom tiers on our own environments.

## Tradeoff comparison

| | D1 explicit role map | D2 one predicate, resolver seam | D3 Opus on Pro | D4 canonical `eqJson` | D5 SaaS id test | D6 custom tier for residency |
|---|---|---|---|---|---|---|
| Spreads to | #1179, #1181 | #1179 (save + resolve) | #1227 (price) | All jsonb fields | — | Residency runbook, `tier create`/`update` |
| New risk | A new SaaS model needs a catalog edit to reach any tier | Async resolve path when a selection exists | Pro margin until #1227 | One shared comparator | None | Operator must remember the flag on a residency deal |

## Recommendation

1. Add `allowedModels: Partial<Record<AiModelRole, string[]>>` and `byoModelCredentials: boolean` to `TierEntitlementsSchema`, the catalog entry, `TierSchema` and the `tiers` table. The columns are `allowed_models jsonb NOT NULL DEFAULT '{}'` and `byo_model_credentials boolean NOT NULL DEFAULT false`, in one expand-only migration.
2. Catalog values:
   - `standard` `{}`;
   - `plus` Haiku 4.5 for `agent` and the setup roles;
   - `pro` adds Opus 4.8 for `agent`;
   - `enterprise` lists Sonnet 4.6, Opus 4.8 and Haiku 4.5 on every role.
   - `byoModelCredentials` is true on `plus`, `pro` and `enterprise`.
3. `allowedEntries(policy, role, config, now)` in the API: (`entriesForRole` ∩ the list) ∪ the role default. Unknown ids are dropped with a warn, once per id per process.
4. `EntitlementService.modelEntitled(orgId, role, modelId)`. `AiService.resolveModel` takes an optional platform-account selection, checks it, and falls back to the default when it fails. `403 AI_MODEL_NOT_ENTITLED` is added to `ApiCode` for #1179's save route.
5. `CONVERGED_POLICY_FIELDS` and `tables.ts` gain both fields. `eqJson` compares with canonically sorted keys. `buildTierCreateValues` defaults to `{}` and `false`. `tier create` and `tier update` gain `--allowed-models <json>` (and `--byo-model-credentials`), so a custom tier names its install's models (Decision 6).
6. Add an API test that every `TIER_CATALOG` model id exists in `DEFAULT_CATALOG` for its role. Extend the core catalog test with monotonicity: each tier's allowed set contains the tier below's.
7. Turn caps stay at 9 / 13 / 26 / unlimited. `docs/TIER_PRICING_MODEL.md`:
   - §1 gains a Haiku 4.5 row;
   - §3 gains an Opus agent turn cost;
   - §5 states T1–T3 per tier at its costliest allowed agent model;
   - §7 gains a step to re-check each tier's allowed models.
8. `deploy/helm/portalai/README.md` states that an install's own catalog models are offered through a custom tier's `--allowed-models`.
9. Help: "Plan Entitlement" names AI models as a gated entitlement. New FAQ entry: "Which AI models does my plan include?" (every feature's standard model on every plan; plans add choices; own-account models from Plus). Add a `kind: feature` release note.

## Open questions

1. Should Pro list Opus for `agent` before #1227 reprices it, given a T2 ceiling near $403 against $198? **Lean:** yes, and the epic's prod release waits on #1227 (which follows the epic) or ships with Pro's `agent` list trimmed by `tier apply`. #1227 is filed to run after the epic lands, so the release order has to hold this, not the merge.
2. Should the FAQ name models, or only state the rule? It renders on the public site, and model names change with the catalog. **Lean:** name the SaaS models by display name, and re-check the entry in §7's re-run.
3. Should the marketing site's tier cards (`PublicSiteTierSchema`) list models now? **Lean:** no. That's #1183's positioning work. This ticket leaves `PublicSiteTierSchema` untouched.
4. Should `chart_codegen` lists exist at all, given that `visualize_d3`'s 80 units were sized at Opus, the costliest SaaS model? **Lean:** yes for shape uniformity. No tier lists a costlier one, so the units don't move.
5. When the SaaS catalog gains a model, which tiers get it? **Lean:** none until a catalog PR lists it and `tier apply` runs. §7's re-run gains that check, so a new model is priced before any tier offers it.

## Enterprise-scale considerations

- **Concurrency & correctness.** Entitlement reads go through the 60 s tier cache, so a `tier apply` takes up to a minute to bite. **Lean:** acceptable, the same as toolpacks. There's no check-then-act on writes in this ticket. #1179's save re-checks inside its own write.
- **Accuracy & auditability.** The `ai.usage` log already carries role, model and account per call, which is the record of what a tier actually consumed. **Lean:** no ledger, since tokens are never billed. `tier apply`'s audit line covers entitlement changes.
- **Failure modes.** An unresolvable tier or an unknown id falls back to the role default, never to a refusal of AI. That is fail-closed on the *choice* and fail-safe on *availability*. **Lean:** as stated. The turn ceiling stays fail-open on Redis loss (unchanged).
- **Scale & unbounded growth.** Lists are bounded by the install catalog, and the predicate is O(catalog). The unknown-id warn is deduplicated per process. **Lean:** no further bounds needed.
- **Multi-tenancy.** Entitlement is per tier, and resolution per org. An org-scoped custom tier (#241) carries its own list. **Lean:** custom tiers created through `tier create` default to `{}`, so a custom deal opts in explicitly with `--allowed-models`. On a residency install that custom tier is the only way its operator's models become choosable, so the residency install contract (`deploy/helm/portalai/README.md`, beside the `AI_MODEL_CATALOG` values) names the step.
- **Contract stability.** `resolveModel({ role, organizationId, selection? })` keeps the #1172 call-site shape. #1179 fills `selection`, and #1181 adds the org-account branch beside the platform one. **Lean:** as recommended.
- **Data lifecycle.** The tier row is global, so nothing new is per org: no purge or backfill entry, and existing rows get the column defaults until `tier apply` converges them. **Lean:** run `tier apply` on app-dev at merge into the epic, and on prod in the epic's release order.

## What this doesn't decide

- **The org's saved selection, the picker, and the downgrade fallback notice.** #1179 owns these; this ticket provides the check they call.
- **Org-account enforcement** (`byoModelCredentials`, reach, `byoOnly`): #1181. This ticket adds only the flag and its catalog values.
- **Price amounts and the Pro reprice:** #1227, in Stripe.
- **Per-model rates in the install catalog.** Pricing stays in the doc. Rates in config would invite metering, which the epic ruled out.
- **Model lists on the marketing site's tier cards:** #1183.

## Next step

`docs/TIER_MODEL_ENTITLEMENTS.spec.md` will fix the schema, the predicate's contract, the resolver seam, the error code and the catalog values. The plan will slice it roughly as:
1. core model, catalog and tests;
2. migration, table and `TierService` mapping;
3. CLI convergence, canonical `eqJson`, `--allowed-models` on `tier create`/`update`, and parity tests;
4. `allowedEntries`, `EntitlementService` and the resolver seam;
5. the pricing doc re-run;
6. Help copy, the Helm README note and the release note.
