# Org-controlled AI models on the marketing site — Discovery

**Issue:** [EnterpriseBT/portal-ai#1183](https://github.com/EnterpriseBT/portal-ai/issues/1183) · Feature · full

**Why this exists.** The AI model epic (#1175, live in v1.7.0) lets an organization:
- choose the model behind each AI feature;
- run features on its own provider account (Plus and above, #1181);
- on a residency install, run every model inside its own cluster (#1223).

The marketing site says little of this. The security page has one sentence about own provider accounts. "Run it in your own cloud" doesn't mention AI. `/pricing/` shows no seats, no agent turns and no models, even though the app's Billing cards show all three for the same plans. The FAQ names each plan's models in hand-written prose that nothing checks.

The user's rule for this ticket is **minimize drift**. Every plan fact on the site comes from the same `tiers` rows and Stripe prices the app reads. A build that can't get a fact fails rather than shows less. The site rebuilds when a fact changes. So this ticket is two things:
- the site copy that advertises model control;
- the plumbing that makes the pricing page a projection of the live plan data.

## The current shape

### The public payload

| Piece | Location | Today |
|---|---|---|
| Contract | `packages/core/src/contracts/site-config.contract.ts:27-62` | `z.strictObject` per tier: slug, name, description, cta, order, `credits {metered, expensive}`, `builtinToolpacks`, `customToolpacks`, `customRbac` / `advancedViewFilters` (`.default(false)`, :52, :56), `price` |
| Service | `apps/api/src/services/site-config.service.ts:64-104` | maps `findPublic()` rows; a price id that won't resolve → 503 `SITE_CONFIG_PRICE_UNRESOLVED` (:68-84); 60 s cache, cleared by the tier freshness probe (`tier-freshness.service.ts:98`) |
| Router | `apps/api/src/routes/public-site.router.ts:95-123` | anonymous, IP rate-limited, validates its own output (500 on mismatch), `max-age=60, s-maxage=300` |
| Unused row fields | `packages/core/src/models/tier.model.ts:152-153, 175-178, 199` | `agentTurnsPerMin/PerDay`, `maxSeats`, `allowedModels`, `byoModelCredentials` are on every row but never projected |
| Tests | contract test (:35-93), service test (:70-202), integration test (exact key set at :192) | the key-set and "no billing internals" tests both move with new fields |

### The same facts in the app

- `BillingService.listBillingTiers` (`billing.service.ts:468-494`) builds `BillingTier` with `policy` from `TierService.tierPolicyFromRow` and `models` from `AiModelSelectionService.tierModels(allowed, now)` (`ai-model-selection.service.ts:163-171`).
- `tierModels` gives each role its default, then the tier's allowed catalog entries, minus `byoOnly` and retired ones (`ai-catalog.config.ts:686-694, 756-778`). So **models depend on the install's AI catalog as well as the tier row.**
- Bring-your-own availability is the tier's `byoModelCredentials` **and** the install's `byoPolicy.enabled` (`ai-model-selection.service.ts:148-154`). Billing doesn't show it.
- Formatting lives in web only: `formatAgentTurns` (:53), `formatSeats` (:62), `formatTierModels` (:123) and `tierProviderNames` (:134) in `apps/web/src/utils/tier-format.util.ts`, typed on `BillingTier`. Their label sources are already in core (`AI_MODEL_ROLE_INFO`, `AI_PROVIDER_NAMES`, `packages/core/src/registries/ai-model-roles.ts:68, 127`).

### The site

- `fetchSiteConfig` (`apps/site/src/lib/site-config.ts:60-86`):
  - parses with the core schema;
  - fails the build on a non-200, a schema mismatch or a transport error;
  - uses a committed fixture when there's no URL, and the static-site deploy refuses to publish a fixture-stamped build (`deploy-static-site.yml:221-227`).
- `pricing.astro` renders the name, price, description, credits, toolpacks (`pack-label.ts:13-32`) and CTA (:56-117). Enterprise and self-host appear only as a footer line (:123-127). JSON-LD offers come from priced tiers (`jsonld.ts:41-67`).
- Help content reaches the site only as JSON-LD. `FAQ_ENTRIES` and `GLOSSARY_ENTRIES` feed `faqPageLd` / `definedTermSetLd` (`jsonld.ts:12, 73`; `features.astro:3, 88-95`). The FAQ "Which AI models does my plan include?" (`faq.util.ts:122-136`) names each plan's models by hand.

### Security and features copy

- `DATA_AND_AI_PARAGRAPHS` (`security-page.ts:7-13`) already says an org "can run AI features on its own AI provider account instead" (:10). No test pins that sentence; the test only checks "not used to train" (`security-controls.test.ts:111-115`).
- `SECURITY_CONTROLS` (`security-controls.ts:39-235`) has no AI or model control. `FORBIDDEN_CLAIMS` (:240-255) bans "zero retention".
- `features.astro`'s "Run it in your own cloud" pillar (:60-70) lists Helm, managed stores, your identity provider and signed images, but not the AI.
- `DEPLOYMENT_SECURITY_REVIEW.md` holds the evidence the copy may cite:
  - the in-cluster model rows (:21-27);
  - "Keeping every model call in the cluster" (:48);
  - BYO is Anthropic-only on SaaS (:130);
  - the platform account is Anthropic only (:140).

### Rebuild triggers

- **Prod site** (`deploy-site-prod.yml:23-58`):
  - runs on `release: published`, on `repository_dispatch: site-config-changed`, monthly, or manually;
  - always builds the latest release tag, behind `prod` approval.
  - **A `release` run doesn't wait for Deploy Prod**, so it can read the old API. That race is why the newer flags `.default(false)` rather than fail.
- **Dev site** (`deploy-site-dev.yml:17-27`) runs after Deploy Dev (`workflow_run`), on the dispatch, or nightly.
- **Dispatchers:**
  - `tier apply` when rows change (`devops-cli/src/commands/tier.ts:443-448`, through `github-dispatch.ts:39-62`). It needs `GITHUB_TOKEN` in the operator's shell and only prints a notice without it, which is why today's prod re-price needed a manual run.
  - `vars set` / `vars apply` for site keys.
  - The API's Stripe `price.*` webhook (`billing.service.ts:440-446`, `GITHUB_DISPATCH_TOKEN`).
- AI catalog changes (`AI_MODEL_CATALOG`, role defaults, `AI_BYO_POLICY`) are deploy config, and no dispatch covers them.

## The design space

### Decision 1 — Where the pricing page's plan facts come from

- **A. Hand-written copy on the page.** Drifts the first time a catalog or tier changes, which is the failure the user ruled out.
- **B. Extend `site-config` with projected facts.** The API derives each fact with the same functions Billing uses (`tierModels`, the BYO rule, seats and turn caps from the row). The site renders them.
- **C. Ship `BillingTier` publicly.** It carries `policy` internals that the contract test deliberately keeps private (`perToolCaps`, `overage`; contract test :93).

**Lean: B.** It derives once, in the API, with the app's own functions, so the two surfaces can't disagree.

### Decision 2 — The payload shape

Each new field gets a **contract** of its own on the public tier, named for what a visitor reads, not for policy internals:
- `seats: number | null` (null = unlimited);
- `agentTurns: { perMin: number | null, perDay: number | null }`;
- `models: { role, models: { modelId, displayName, provider }[] }[]`, the `tierModels` output minus `retiresOn`;
- `ownProviderAccounts: boolean`, the tier entitlement AND the install's `byoPolicy.enabled`.

Options for the new fields' strictness:
- **A. Required.**
- **B. `.default(...)`**, like the #1050 flags.

**Lean: A, required.** A build against an API without them fails, as the user decided. That's only safe once Decision 4 removes the race. The model list keeps `displayName` and `provider` so the site needs no catalog of its own.

### Decision 3 — Shared formatting

- **A. The site writes its own formatters.** Two phrasings of "5/min · 25/day" drift apart.
- **B. Move the formatters to core.** `formatAgentTurns`, `formatSeats` and a model-list formatter go into `@portalai/core`, retyped on the plain shapes above. Web's Billing cards and the site both call them.

**Lean: B.** The same words on both surfaces is drift prevention too. Web keeps thin adapters from `TierPolicy`.

### Decision 4 — Rebuilding when a fact changes

- **A. Keep today's triggers.** The release race stays, and AI catalog changes never rebuild.
- **B. Prod site waits for Deploy Prod.**
  - Replace `release: published` with `workflow_run` on a successful Deploy Prod, the shape dev already uses (`deploy-site-dev.yml:17-27`).
  - Every API deploy, including AI catalog changes, rebuilds the site after the new API serves.
  - The dispatch triggers stay for `tier apply`, vars and Stripe prices.
- **C. B, plus making the CLI's dispatch fail loudly.** `tier apply` would exit non-zero when it changed site facts but couldn't dispatch.

**Lean: B, plus a louder CLI notice:** a warning line naming the manual command, without failing a successful apply. B closes the race that forced `.default(false)` and covers catalog changes with no new token. Failing a correct DB write because GitHub is unreachable would be worse than a missed rebuild.

### Decision 5 — The FAQ that names models per plan

- **A. Keep it and pin it with a test** against the catalog's `allowedModels` and the SaaS model catalog.
- **B. Make it generic.** It would say plans differ in which models they include, see Pricing, and that Enterprise and residency get every model.

**Lean: B.** The pricing page now carries the live list. A pinned FAQ still has to be rewritten on every catalog change; a generic one doesn't.

### Decision 6 — Security and features claims

- Add a **`SECURITY_CONTROLS` entry**: "AI on your own provider account".
  - Its claims say what ships: Anthropic on hosted plans that include it, under your own agreement with the provider. They say nothing about retention.
  - Its file evidence is the BYO policy code and `DEPLOYMENT_SECURITY_REVIEW.md` :27/:130.
  - The existing sentence at `security-page.ts:10` gets a test pin.
- `features.astro`'s self-hosted pillar gains a fifth point: a residency install runs its AI on models you host, and no model call leaves your cluster. Evidence: :48.
- A second features section, "Choose the model behind each AI feature", links to Pricing for each plan's list.

**Lean: as above.** Every claim maps to a cited control or doc line, and `FORBIDDEN_CLAIMS` stays green.

## Tradeoff comparison

| | Payload projection (B) | Required fields | Shared formatters in core | Site waits for Deploy Prod | Generic FAQ | New security control |
|---|---|---|---|---|---|---|
| Removes a drift source | yes | yes | yes | yes | yes | yes |
| Touches | api, core, site | core | core, web, site | workflows | core content | site |
| Spread to spec | yes | yes | yes | yes | yes | yes |

## Recommendation

1. **The public payload.**
   - `PublicSiteTierSchema` gains required `seats`, `agentTurns {perMin, perDay}`, `models [{role, models [{modelId, displayName, provider}]}]` and `ownProviderAccounts`.
   - `SiteConfigService` derives them from the row with `AiModelSelectionService.tierModels` and the install's BYO policy, the functions Billing uses.
2. **Shared formatting.** `formatAgentTurns`, `formatSeats` and a role/model formatter move to core on plain shapes. Web's Billing cards and `pricing.astro` both use them.
3. **The pricing page.** Each plan card renders seats, agent turns, the agent's models and an own-provider-account row. A "Show models" disclosure (native `<details>`, no client JS) lists every feature's models. The Enterprise card adds one generic line about every model, own accounts and in-cluster models on residency, linking to `/features/#self-hosted`.
4. **Rebuild on change.** `deploy-site-prod.yml` builds after a successful Deploy Prod (`workflow_run`) instead of on `release: published`, keeping the dispatch, monthly and manual triggers. `tier apply`'s missing-token notice becomes a warning that names the manual rebuild command.
5. **The FAQ.** "Which AI models does my plan include?" points to Pricing instead of naming models per plan.
6. **Security and features copy.** Security gains an own-provider-account control with file evidence, and its existing sentence gets a test pin. Features gains the residency AI point and a model-choice section. `DEPLOYMENT_SECURITY_REVIEW.md` and the ACR need no change, since no egress or interaction changes.

## Open questions

1. **Retiring models on the pricing page.** `tierModels` drops models already retired but keeps ones with a future `retiresOn`. Should the site show "retires <date>"?
   Lean: no. A pricing page advertises what's offered, and the app's model picker owns deprecation notices.
2. **Dev site against an older prod-tagged build.** Dev builds `main` against app-dev's API after Deploy Dev, so both carry the new fields together. A dispatch-triggered prod build uses the latest release tag against prod's API, which matches it.
   Lean: no special handling. Note in the workflow that a dispatch builds the deployed tag.
3. **The first release that carries this.** The new workflow trigger lands with it. Its own prod site build therefore runs on the old trigger: `release: published`, racing Deploy Prod with the new required fields.
   Lean: say so in the release body and run the site deploy by hand after Deploy Prod for that one release.

## Enterprise-scale considerations

- **Concurrency & correctness:** Lean: the site build reads one cached snapshot; the 60 s API cache and the freshness probe already handle concurrent tier writes. No new shared state.
- **Accuracy & auditability:** Lean: the site is a projection of the `tiers` rows, the install catalog and Stripe, the same sources Billing reads. The static-site deploy's build stamp records which API snapshot built the page.
- **Failure modes:** Lean: fail closed at build. A missing field, an unresolvable price or an unreachable API fails the build, and the live site keeps its last good version. The rebuild trigger is best-effort, and a missed one leaves the site at most one manual run behind.
- **Scale & unbounded growth:** N/A, because there are four public tiers and a handful of roles and models. The payload grows by a few hundred bytes.
- **Multi-tenancy:** Lean: only `findPublic()` rows are projected; org-scoped custom and demo tiers stay excluded, which the integration test at :230 already covers. Install-level BYO and catalog are platform facts, not per org.
- **Contract stability:** Lean: the new fields are presentation shapes, not policy. A future tier fact (annual price, SSO) is one more required field, a projection in the service and a row on the card.
- **Data lifecycle:** N/A, because the site holds no data beyond the build snapshot.

## What this doesn't decide

- Pricing amounts and caps, which were set in #1227.
- A residency install's own marketing site. `site-config` describes the SaaS install.
- Rewriting glossary entries. "AI Model" and "Provider Account" already describe the feature without per-plan facts.
- Client-side live prices. The site stays a static build with no JS beyond the theme toggle.

## Next step

`docs/SITE_AI_MODEL_CONTROL.spec.md` pins:
- the payload fields and their derivation;
- the core formatters' signatures;
- the pricing card's rows;
- the workflow trigger;
- the copy with its evidence.

`docs/SITE_AI_MODEL_CONTROL.plan.md` slices it into:
1. core formatters and contract;
2. the API projection and its tests;
3. web Billing on the shared formatters;
4. the pricing page;
5. security, features and FAQ copy;
6. the workflow trigger and the CLI warning.
