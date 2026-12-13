# Org-controlled AI models on the marketing site — Spec

This spec pins the payload fields, shared formatters, pricing-card rows, rebuild trigger and copy that [`SITE_AI_MODEL_CONTROL.discovery.md`](SITE_AI_MODEL_CONTROL.discovery.md) decided for [#1183](https://github.com/EnterpriseBT/portal-ai/issues/1183). The user's rule is **minimize drift**: every plan fact the site shows is derived from the same sources the app's Billing cards read.

## Key decisions (flag for review)

1. **The pricing page is a projection.** `GET /api/public/site-config` gains four **required** fields per public tier: `seats`, `agentTurns`, `models` and `ownProviderAccounts`. The API derives them with the functions Billing uses. A build whose payload lacks one fails.
2. **`ownProviderAccounts` lists providers, not a boolean.** It is the providers an org on that plan may run on its own accounts: the tier entitlement AND the install's BYO policy, the same rule Settings applies. An empty list means not offered. The card can then say "Your own Anthropic account" without a hand-written provider name.
3. **Shared wording.** The display helpers move to `@portalai/core/utils` on plain shapes. Web's Billing cards and the site both call them, so "10/min · 75/day" reads the same everywhere.
4. **The site rebuilds after every prod API deploy.** `deploy-site-prod.yml` swaps `release: published` for `workflow_run` on a successful **Deploy Prod**, the shape dev uses. This removes the race that forced `.default(false)` on newer fields.
5. **`tier apply`'s missing-token notice becomes a warning** naming the manual command. The current text promises a nightly rebuild that prod doesn't have.
6. **The FAQ stops naming models per plan;** it points to Pricing.
7. **Security gains a control for own provider accounts,** with code evidence. Features gains the residency in-cluster AI point and a model-choice section.
8. **Not shown on the site:**
   - retirement dates, which the app's model picker owns;
   - per-deal Enterprise numbers;
   - client-side JS beyond the theme toggle, so "Show models" is a native `<details>`.

## Scope

### In scope
- The core contract and display helpers.
- The API projection.
- Web Billing on the shared helpers.
- The site's pricing, security and features pages.
- The FAQ entry.
- The prod site workflow trigger and the CLI notice.
- A release note.

### Out of scope
- Prices and caps (#1227).
- A residency install's own site.
- Glossary rewrites.
- Annual prices.
- `DEPLOYMENT_SECURITY_REVIEW.md` and the ACR, since no egress or interaction changes.

## Surface

### `packages/core/src/contracts/site-config.contract.ts`

`PublicSiteTierSchema` (:27) gains four fields, all **required** with no `.default`:

```ts
/** Seat cap; null = unlimited (`tiers.max_seats`, #584). */
seats: z.number().int().positive().nullable(),
/** Agent-turn caps (#498, #1227); null = no cap in that window. */
agentTurns: z.strictObject({
  perMin: z.number().int().nonnegative().nullable(),
  perDay: z.number().int().nonnegative().nullable(),
}),
/** Per AI feature, the models the plan offers on the platform's account,
 *  default first (AiModelSelectionService.tierModels, #1180). */
models: z.array(z.strictObject({
  role: AiModelRoleSchema,
  models: z.array(z.strictObject({
    modelId: z.string().min(1),
    displayName: z.string().min(1),
    provider: AiConnectionTypeSchema,
  })),
})),
/** Providers an org may run on its own accounts (#1181): the plan's
 *  entitlement AND the install's BYO policy. Empty = not offered. */
ownProviderAccounts: z.array(AiConnectionTypeSchema),
```

Other changes to the contract:
- New exports: `PublicSiteRoleModelsSchema` and its type, for the `models` element.
- The `customRbac` / `advancedViewFilters` comments keep their `.default(false)`; the release race note becomes historical. Those defaults stay so old snapshots still parse in tests. New fields don't get one.
- The file comment's "New public facts land as additive fields" becomes "…as required fields: the prod site builds after the API deploy (#1183)".

### `apps/api/src/services/ai-model-selection.service.ts`

- New public static `AiModelSelectionService.ownProviders(byoEntitled: boolean, config: AiConfig = getAiConfig()): AiConnectionType[]`. It is the existing private `orgProviders` (:148-154), exported as a method.
- `orgProviders`'s current callers switch to it, with no behaviour change.

### `apps/api/src/services/site-config.service.ts` (row map, :85-104)

```ts
seats: row.maxSeats,
agentTurns: { perMin: row.agentTurnsPerMin, perDay: row.agentTurnsPerDay },
models: AiModelSelectionService.tierModels(AllowedModelsSchema.parse(row.allowedModels), now)
  .map(({ role, models }) => ({ role, models: models.map(({ modelId, displayName, provider }) => ({ modelId, displayName, provider })) })),
ownProviderAccounts: AiModelSelectionService.ownProviders(row.byoModelCredentials),
```

- `now` is the snapshot's existing timestamp.
- Billing reads `allowedModels` the same way (`policy.entitlements.allowedModels` through `tierPolicyFromRow`). Use `TierService.tierPolicyFromRow(row).entitlements` so both apply one parse.
- The router's OpenAPI component for the response picks up the fields from the Zod schema (`swagger.config.ts`), with no inline change.

### `packages/core/src/utils/tier-display.util.ts` (new; exported from `@portalai/core/utils`)

```ts
export const formatAgentTurns = (t: { perMin: number | null; perDay: number | null }): string;
export const formatSeats = (maxSeats: number | null): string;
export const formatRoleModels = (
  models: { role: AiModelRole; models: { displayName: string }[] }[]
): { label: string; value: string }[];
export const formatProviderNames = (providers: AiConnectionType[]): string[];
```

- The wording is unchanged from web's current functions:
  - "5/min · 25/day";
  - "Unlimited";
  - "Up to 5 seats" / "1 seat";
  - "Portal agent" → "Claude Sonnet 4.6 (default), Claude Haiku 4.5".
- `formatProviderNames` maps through `AI_PROVIDER_NAMES` and removes duplicates.
- `apps/web/src/utils/tier-format.util.ts`:
  - `formatAgentTurns`, `formatSeats` and `formatTierModels` are removed and their callers import from core;
  - `tierProviderNames` becomes `formatProviderNames(models.flatMap(r => r.models.map(m => m.provider)))`.
  - No compat re-exports (the no-alias rule).

### `apps/site/src/pages/pricing.astro`

Each card's `<dl class="allowance">` gains rows after the credits, through the core helpers:

| `dt` | `dd` |
|---|---|
| Seats | `formatSeats(tier.seats)` |
| Agent turns | `formatAgentTurns(tier.agentTurns)` |
| Portal agent models | the `agent` row of `formatRoleModels(tier.models)` |
| Your own AI provider account | `ownProviderAccounts.length` → `formatProviderNames(...).join(", ")`; empty → "Not included" |

Under the `dl` comes a `<details><summary>Show models for every AI feature</summary><dl>…</dl></details>`, with one row per `formatRoleModels` entry.

The **contact** card gets one paragraph in place of the model rows: "Every model we offer for every feature, your own provider accounts, or — on an install in your own cloud — models you host inside your cluster." It links to `/features/#self-hosted` and states no numbers.

The intro copy (:42-46) adds "…how many agent turns they allow each day, and which AI models they include."

### `apps/site/src/pages/features.astro` (the `self-hosted` pillar, :60-70, and a new pillar)

- **New fifth point on `self-hosted`:** "Its AI features can run on models you host in your own cluster, so no model call leaves your environment."
- **New pillar `ai-models`, "Choose the model behind each AI feature"**, inserted before `self-hosted`. Its points:
  - "Each AI feature — portal answers, charts, spreadsheet and API reading, view filters — runs on the model you choose from your plan's list."
  - "Every AI result is labelled with the model that produced it."
  - "On plans that include it, run features on your own AI provider account, under your own agreement with the provider."
  - "See each plan's models on [Pricing](/pricing/)."

  The page's nav and JSON-LD follow the `pillars` array, with no other change.

### `apps/site/src/lib/security-controls.ts`

New entry `own-provider-accounts`, titled "AI on your own provider account". Its claim: "On plans that include it, your organization can run each AI feature on its own AI provider account. Those calls go to that provider under your organization's agreement with it, not ours." Its evidence:
- `apps/api/src/services/ai-model-selection.service.ts` contains `byoEntitled && config.byoPolicy.enabled`;
- `packages/core/src/registries/tier-catalog.ts` contains `byoModelCredentials: true`.

It has no `lacks`. `FORBIDDEN_CLAIMS` is unchanged, and the claim avoids "retention".

### `packages/core/src/content/faq.util.ts` ("Which AI models does my plan include?", :122-136)

New answer: "Every plan includes a standard model for each AI feature, and higher plans add more choices; Enterprise plans include every model we offer. Each plan's models are listed on the Pricing page and on its card in Settings → Billing (open “Show toolpacks and AI models”). A self-hosted installation uses the models its administrator configures. To choose which model each feature uses, go to Settings → Organization → AI models."
- The aliases are kept.
- No model name appears in the answer.

### `.github/workflows/deploy-site-prod.yml`

- `on.release` is replaced by `workflow_run: { workflows: ["Deploy Prod"], types: [completed] }`. The `repository_dispatch`, monthly `schedule` and `workflow_dispatch` triggers stay.
- The `resolve` job gains `if: github.event_name != 'workflow_run' || github.event.workflow_run.conclusion == 'success'`, matching dev.
- Ref resolution takes the "latest release tag" branch for every event; the `release` branch (:42-44) is removed.
- The header comment says the site builds after Deploy Prod so it reads the API it describes.

### `packages/devops-cli/src/github-dispatch.ts` (:41-47)

The missing-token message becomes a **warning**, with a non-zero-free exit:

`warning: site rebuild not requested (GITHUB_TOKEN unset). Run: gh workflow run "Deploy Site (prod)" (or "Deploy Site (dev)") to publish this change; prod's site otherwise waits for the next deploy or the monthly rebuild.`

### Release note

`release-notes/unreleased/1183-site-ai-model-control.md`, `kind: update`: "The pricing page now lists each plan's seats, daily agent turns, AI models and whether you can use your own AI provider account."

## Migration / Seed

None. Every field is already on the `tiers` row or in the install's AI config.

## TDD test plan

**core** (`cd packages/core && npm run test:unit`):
- `__tests__/contracts/site-config.contract.test.ts`:
  - the full snapshot parses with the new fields;
  - a tier missing any of the four fails;
  - a model entry carrying `retiresOn` fails (strict);
  - an empty `ownProviderAccounts` parses.
  - 4 new cases.
- `__tests__/utils/tier-display.util.test.ts` (new):
  - turns: both windows, one window, unlimited;
  - seats: 1, many, null;
  - role models: default marking and role labels;
  - provider names: de-duplicated.
  - About 8 cases.
- `__tests__/content/faq.util.test.ts`: the plan-models answer names no catalog model display name. 1 case, checked against the SaaS catalog's names.

**api** (`cd apps/api && npm run test:unit` / `test:integration`):
- `__tests__/services/site-config.service.test.ts`:
  - seats and turns from the row;
  - `models` equals `tierModels` minus `retiresOn`;
  - `ownProviderAccounts` empty without the entitlement, empty when the install's policy is off, and the policy's types when both hold.
  - About 4 cases.
- `__tests__/services/ai-model-selection.service.test.ts`: `ownProviders` truth table. 3 cases.
- `__tests__/__integration__/routes/public-site.router.integration.test.ts`: the exact key set (:192) gains the four keys; the response still validates. 1 updated case.

**web** (`cd apps/web && npm run test:unit`):
- The existing `tier-format` / `TierCard` tests run against the core helpers, with the same rendered strings.
- Remove or move the tests for the deleted web functions.

**site** (`cd apps/site && npm run test:unit`):
- `src/lib/__tests__/site-config.test.ts`:
  - the fixture parses with the new fields;
  - a live payload missing `agentTurns` throws (the build fails).
  - 2 cases.
- `src/lib/__tests__/security-controls.test.ts`:
  - the new control's evidence resolves (existing loop);
  - pin `DATA_AND_AI_PARAGRAPHS` :10's own-account sentence;
  - pin the new control's id.
  - 2 cases.
- `src/lib/site-config.fixture.json` gains the four fields per tier, matching the catalog.

**devops-cli** (`npm run test:unit --workspace @portalai/devops-cli`):
- `__tests__/github-dispatch.test.ts`: without a token it emits the warning naming `gh workflow run`, and doesn't throw. 1 updated case.

**Checks:** root `type-check`, `lint`, `build` (the site builds from its fixture), `lint:release-notes`, `lint:web-bundle`.

**Totals ≈ 27 cases** (about 24 new, 3 updated).

## Acceptance criteria

- [ ] `GET /api/public/site-config` returns `seats`, `agentTurns`, `models` (no `retiresOn`) and `ownProviderAccounts` for every public tier, matching what Settings → Billing shows for the same plan.
- [ ] `/pricing/` shows each plan's seats, agent turns, agent models and own-account row, plus a "Show models for every AI feature" disclosure. No plan fact on the page is hand-written.
- [ ] The Enterprise card carries the generic models line and links to `/features/#self-hosted`.
- [ ] A site build against a payload missing a new field fails.
- [ ] After Deploy Prod succeeds, Deploy Site (prod) starts on its own and builds the release tag. A failed Deploy Prod starts nothing.
- [ ] `tier apply` without `GITHUB_TOKEN` prints the warning with the manual command.
- [ ] `/features/` shows the model-choice pillar and the in-cluster AI point.
- [ ] `/security/` lists the own-provider-account control.
- [ ] `FORBIDDEN_CLAIMS` passes.
- [ ] The FAQ answer names no model.
- [ ] Billing cards render the same strings as before.

## Risks & rollback

- **The first release that carries this builds its site on the old trigger.** That build, racing Deploy Prod, would read the old API and fail on the new required fields. It fails closed: the live site stays on the previous build. The release body says to run `gh workflow run "Deploy Site (prod)"` after Deploy Prod for that one release.
- **The catalog or BYO policy is unreadable at snapshot time.** `getAiConfig` failing throws, so the endpoint answers 500 and the build fails closed, the same as today's price rule.
- **The payload shows an install-specific catalog.** It's the SaaS API's catalog, which is the intended source; residency installs don't serve this site.
- **Rollback:** revert the PR. The site rebuilds from the previous contract. No data changes.

## Files touched

**New**
- `packages/core/src/utils/tier-display.util.ts` and its test
- `release-notes/unreleased/1183-site-ai-model-control.md`

**Edit**
- `packages/core/src/contracts/site-config.contract.ts` (+ test)
- `packages/core/src/utils/index.ts` (export)
- `packages/core/src/content/faq.util.ts`
- `apps/api/src/services/site-config.service.ts` (+ test)
- `apps/api/src/services/ai-model-selection.service.ts` (+ test)
- `apps/api/src/__tests__/__integration__/routes/public-site.router.integration.test.ts`
- `apps/web/src/utils/tier-format.util.ts`, `apps/web/src/components/TierCard.component.tsx` (+ their tests)
- `apps/site/src/pages/pricing.astro`, `features.astro`
- `apps/site/src/lib/security-controls.ts`, `site-config.fixture.json` (+ tests)
- `.github/workflows/deploy-site-prod.yml`
- `packages/devops-cli/src/github-dispatch.ts` (+ test)

## Next step

`docs/SITE_AI_MODEL_CONTROL.plan.md` carves about six slices on this branch:
1. core helpers and contract;
2. the API projection and `ownProviders`;
3. web Billing on the shared helpers;
4. the site's fixture and pricing cards;
5. the security, features and FAQ copy;
6. the workflow trigger and CLI warning.
