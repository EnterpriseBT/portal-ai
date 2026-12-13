# Org-controlled AI models on the marketing site — Plan

**This plan makes `/pricing/` a projection of the live plan data, and advertises model choice, own provider accounts and in-cluster AI across the site. It is TDD-sequenced so the payload, its producer and its consumers never disagree at a commit boundary.**

Spec: `docs/SITE_AI_MODEL_CONTROL.spec.md`. Discovery: `docs/SITE_AI_MODEL_CONTROL.discovery.md`. Issue: #1183. It builds on epic #1175 (v1.7.0) and #1227's re-pricing (live in every env).

The plan has 6 slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `feat/1183-site-ai-model-control`**: one feature, one PR.

Run tests from each package with the npm scripts:

```bash
cd packages/core && npm run test:unit
cd apps/api && npm run test:unit && npm run test:integration
cd apps/web && npm run test:unit
cd apps/site && npm run test:unit
npm run test:unit --workspace @portalai/devops-cli
```

Each slice follows the same loop:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary. A slice that changes core also rebuilds core's dist, because api, web and site read it.

Sequencing rationale:
1. **The display helpers come first.** They're pure, and every consumer depends on them.
2. **The contract, the API projection and the site fixture land together.** The new fields are required, so the schema, its producer (the router validates its own output) and the fixture (the site parses it) must change in one commit, or an integration or site test breaks at the boundary.
3. **Web Billing moves onto the helpers next.** It's independent of the payload.
4. **The pricing page renders what slice 2 made available.**
5. **Copy comes next** (features, security, FAQ). It's independent, but reads better once the pricing page it links to exists.
6. **Rebuild plumbing comes last.** The workflow change only matters once the site has something new to publish.

---

## Slice 1 — Shared display helpers in core

The spec's `tier-display.util.ts`, with the wording unchanged from web's.

**Files**
- New: `packages/core/src/utils/tier-display.util.ts` — `formatAgentTurns`, `formatSeats`, `formatRoleModels`, `formatProviderNames`.
- New: `packages/core/src/__tests__/utils/tier-display.util.test.ts`.
- Edit: `packages/core/src/utils/index.ts` — the export.
- New: `release-notes/unreleased/1183-site-ai-model-control.md` (`kind: update`), with the spec's sentence. This is the first slice that changes shipped source.

**Steps**
1. **Tests** (spec: core `tier-display.util.test.ts`, about 8 cases):
   - turns: both windows, one window, unlimited;
   - seats: 1, many, null;
   - role models: the default marked and the role label from `AI_MODEL_ROLE_INFO`;
   - provider names: de-duplicated.

   Run; they fail.
2. **Implement**, lifting the bodies of web's `tier-format.util.ts:53-66, 123-139` onto plain shapes. Green.
3. Rebuild core, then run `lint`, `type-check` and `lint:release-notes`.

**Done when:** the helper suite is green. Nothing references the helpers yet, and web still uses its own copies.

**Risk:** none.

---

## Slice 2 — The public payload: contract, API projection and site fixture

**Files**
- Edit: `packages/core/src/contracts/site-config.contract.ts`:
  - the four required fields and `PublicSiteRoleModelsSchema`;
  - the comment updates.
- Edit: `packages/core/src/__tests__/contracts/site-config.contract.test.ts`.
- Edit: `apps/api/src/services/ai-model-selection.service.ts`: the public `ownProviders`; `orgProviders`'s callers switch to it.
- Edit: `apps/api/src/__tests__/services/ai-model-selection.service.test.ts`.
- Edit: `apps/api/src/services/site-config.service.ts`: the row map gains `seats`, `agentTurns`, `models` (through `TierService.tierPolicyFromRow(row).entitlements.allowedModels`) and `ownProviderAccounts`.
- Edit: `apps/api/src/__tests__/services/site-config.service.test.ts`.
- Edit: `apps/api/src/__tests__/__integration__/routes/public-site.router.integration.test.ts`: the exact key set.
- Edit: `apps/site/src/lib/site-config.fixture.json`: the four fields per tier, matching the catalog and #1227's caps.
- Edit: `apps/site/src/lib/__tests__/site-config.test.ts`.

**Steps**
1. **Tests:**
   - contract (4 cases): parses with the fields; fails without any one of them; rejects `retiresOn`; an empty `ownProviderAccounts` parses;
   - `ownProviders` truth table (3 cases);
   - service (about 4 cases): seats and turns, `models` equals `tierModels` minus `retiresOn`, and the `ownProviderAccounts` cases;
   - integration key set (1 updated case);
   - site (2 cases): the fixture parses, and a live payload without `agentTurns` throws.

   Run; they fail.
2. **Implement** the contract, then `ownProviders`, then the service map, then the fixture. Green.
3. Rebuild core. Run api unit and integration (`site-config`, `public-site`, `ai-model-selection`), the site unit tests, root `type-check`, `lint`, and `npm run build --workspace @portalai/site` (a fixture build).

**Done when:** every listed suite is green, the API returns the four fields locally (`curl localhost:3001/api/public/site-config`), and the site builds from the updated fixture.

**Risk:** a parse of `allowedModels` that differs from Billing's. Using `tierPolicyFromRow` avoids it.

---

## Slice 3 — Web Billing on the shared helpers

**Files**
- Edit: `apps/web/src/utils/tier-format.util.ts`: remove `formatAgentTurns`, `formatSeats` and `formatTierModels`; `tierProviderNames` uses `formatProviderNames`.
- Edit: `apps/web/src/components/TierCard.component.tsx`: import the helpers from `@portalai/core/utils`.
- Edit: the web tests that covered the removed functions. Their cases move to slice 1's core suite, and the `TierCard` tests keep asserting the rendered strings.

**Steps**
1. **Tests:**
   - the existing `TierCard` tests stay unchanged; they're the proof the strings didn't move;
   - remove the web unit tests for the deleted functions after confirming slice 1 covers each case. Diff the test names before and after.
2. **Implement** the imports and removals. Green.
3. Run web `lint`, `type-check` and `lint:web-bundle`.

**Done when:** the `TierCard` and `SubscriptionBilling` suites are green with identical expectations, and the bundle budget passes.

**Risk:** a silently dropped test case. Compare the test names before committing.

---

## Slice 4 — The pricing cards

**Files**
- Edit: `apps/site/src/pages/pricing.astro`:
  - the intro sentence;
  - the four `dl` rows through the core helpers;
  - the "Show models for every AI feature" `<details>`;
  - the contact card's generic line linking to `/features/#self-hosted`.
- Edit: the site's page styles, only if the `details` needs one; it uses the theme tokens.

**Steps**
1. **Tests.** Astro pages have no unit tests; the helpers and payload are tested in slices 1–2. Add one `site` unit case: no plan-fact literal in `pricing.astro`, checked by asserting the source has no turn-cap number, model display name or provider name.
2. **Implement.** Then `npm run build --workspace @portalai/site` and inspect `dist/pricing/index.html`. It should show, from the fixture:
   - Standard "5/min · 25/day";
   - Plus with Haiku and an Anthropic own-account row;
   - Pro with Opus;
   - the Enterprise line.
3. Run site `lint` (jsx-a11y strict) and `type-check`.

**Done when:** the fixture build renders every new row, and the literal-guard case is green.

---

## Slice 5 — Features, security and FAQ copy

**Files**
- Edit: `apps/site/src/pages/features.astro`: the new `ai-models` pillar and the fifth `self-hosted` point.
- Edit: `apps/site/src/lib/security-controls.ts`: the `own-provider-accounts` control.
- Edit: `apps/site/src/lib/__tests__/security-controls.test.ts`: pin the control id, and pin `DATA_AND_AI_PARAGRAPHS`'s own-account sentence.
- Edit: `packages/core/src/content/faq.util.ts`: the plan-models answer.
- Edit: `packages/core/src/__tests__/content/faq.util.test.ts`: the answer names no catalog model.

**Steps**
1. **Tests** (spec: security 2 cases, FAQ 1 case). Run; they fail.
2. **Implement** the copy. The existing loop checks the new control's evidence, and `FORBIDDEN_CLAIMS` runs over the new prose. Green.
3. Run the core help-findability tests (`help-findability.test.ts`), so the FAQ aliases still match. Then rebuild core, the site build, `lint` and `type-check`.

**Done when:** the security, FAQ and help-search suites are green, and the site build shows the new pillar and control.

---

## Slice 6 — Rebuild after Deploy Prod, and a louder CLI notice

**Files**
- Edit: `.github/workflows/deploy-site-prod.yml`:
  - `workflow_run` on "Deploy Prod" replaces `release`;
  - the `resolve` job gets the success gate;
  - ref resolution always uses the latest release;
  - the header comment changes.
- Edit: `packages/devops-cli/src/github-dispatch.ts`: the warning text.
- Edit: `packages/devops-cli/src/__tests__/github-dispatch.test.ts`.

**Steps**
1. **Tests** (spec: devops-cli, 1 updated case): without a token, the warning names `gh workflow run "Deploy Site (prod)"` and nothing throws. Run; it fails.
2. **Implement.** Green. Validate the workflow with `actionlint` if it's installed; otherwise check the YAML against `deploy-site-dev.yml`'s working `workflow_run` block.
3. Run the devops-cli `lint` and `type-check`, then rebuild the CLI.

**Done when:** the CLI suite is green and the workflow diff mirrors dev's trigger and gate.

**Risk:** the release that ships this still uses the old trigger. The release body tells the operator to run `gh workflow run "Deploy Site (prod)"` after Deploy Prod (spec, Risks).

---

## Sequence summary

| Slice | What lands | Gate |
|---|---|---|
| 1 | core display helpers, release note | about 8 new core cases |
| 2 | contract, API projection, `ownProviders`, site fixture | 13 core / api / site cases; integration key set; fixture build |
| 3 | web Billing on core helpers | `TierCard` strings unchanged; bundle budget |
| 4 | pricing cards and disclosure | literal-guard case; the fixture build renders every row |
| 5 | features, security and FAQ copy | 3 cases; `FORBIDDEN_CLAIMS`; help findability |
| 6 | prod site trigger and CLI warning | 1 CLI case; workflow mirrors dev |

## Cross-slice notes

- **Rebuild core's dist** after slices 1, 2 and 5. The API, web, site and CLI import the built package (the stale-dist memory).
- **Smoke against the dev stack** after slice 4:
  - `localhost:3001/api/public/site-config` shows the four fields;
  - a site build pointed at it (`SITE_CONFIG_URL=http://localhost:3001/api/public/site-config`) renders the cards.

  The full `.smoke.md` comes from `/smoke` after the slices.
- **Doc sync:**
  - The FAQ is updated (slice 5). It's also the site's `FAQPage` JSON-LD, so that updates with the build.
  - Glossary terms are unchanged.
  - Each new security claim has file evidence.
  - `DEPLOYMENT_SECURITY_REVIEW.md` and the ACR need no change, since no egress or interaction changes.
  - The release body for the next prod release gets the one-time manual site deploy.
- **Merge gate (Feature, full):** every phase is required.
  - code-review;
  - security: it touches a public anonymous endpoint's payload, so it isn't waived;
  - smoke;
  - adversarial: the payload's exposure and a build against a malformed payload.

## Next step

Implementation starts on this branch with slice 1, once this plan is confirmed.
