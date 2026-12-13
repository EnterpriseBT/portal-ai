# Tier re-pricing on projected cost — Spec

Pins the caps, prices and pricing gates [`TIER_REPRICING.discovery.md`](TIER_REPRICING.discovery.md) decided for [#1227](https://github.com/EnterpriseBT/portal-ai/issues/1227), and the operator steps that apply them in each env. The decision was to go with the leans (2026-12-13). The projection inputs are best estimates, to be hardened after investor conversations, and the pricing doc records them so a later pass can change any one of them.

## Key decisions (flag for review)

1. **Prices come from a projection, not logs.**
   - Each tier has three profiles, mixed as 75% typical, 20% heavy and 5% at cap. An at-cap org uses its daily cap on 22 days a month.
   - `f = 0.2`, the share of turns that start cold.
   - Model mix: Plus 80% Sonnet, 20% Haiku. Pro 70% Sonnet, 15% Haiku, 15% Opus.
   - Tool cost per org: $0.35 / $1 / $5 for a typical org on Standard / Plus / Pro, three times that for heavy and at-cap orgs.
   - `ai.usage` replaces these assumptions in a later §7 re-run.
2. **G1–G4 replace T1–T3:**
   - G1: margin across each paid tier's mix ≥ 70% after Stripe's fee.
   - G2: an at-cap org at `f = 0.2` costs ≤ 2× its price.
   - G3: Standard's cost across its mix ≤ $13 per org.
   - G4: break-even against fixed cost.
3. **Caps:** 25 / 75 / 200 a day and 5 / 10 / 20 a minute (Standard / Plus / Pro). Enterprise stays unlimited.
4. **Prices:** each is the smallest $X9 at or above the G1 floor.
   - Plus **$119**, up from $29 (floor $112).
   - Pro **$369**, up from $99 (floor $368).
   - The amounts live only in Stripe and the pricing doc, never in code.
5. **Model cost:** each tier is priced on its model mix, not its costliest model. Bring-your-own turns are uncounted upside. A turn counts as one turn whichever model answers.
6. **Existing subscribers:** each env's active subscriptions move to the new price at their next renewal, with no proration. Prod has two orgs, so the list is read before the move.
7. **Display:** Billing cards already show "Agent turns" (`formatAgentTurns`, `apps/web/src/utils/tier-format.util.ts:53`), and they read the catalog through `tier apply`. So there is **no web change**. The marketing site shows prices from Stripe on its next build; cap copy there is #1183.

## Scope

### In scope
- The catalog caps and the cap-sizing comments.
- `docs/TIER_PRICING_MODEL.md` §2–§7.
- The Stripe prices, lookup keys and Billing Portal products in each env.
- `portalops tier apply` in each env.
- A release note.

### Out of scope
- Per-model caps or turn weighting.
- A monthly turn allowance.
- Annual or per-seat prices.
- Site copy (#1183).
- Cache TTLs and prefix size.

## Surface

### `packages/core/src/registries/tier-catalog.ts`

| Tier | `agentTurnsPerMin` | `agentTurnsPerDay` |
|---|---|---|
| standard (:149-150) | 3 → **5** | 9 → **25** |
| plus (:191-192) | 5 → **10** | 13 → **75** |
| pro (:243-244) | 10 → **20** | 26 → **200** |
| enterprise (:275-276) | null | null |

No other catalog field changes: allocations, seats, entitlements, `allowedModels`, `byoModelCredentials` and lookup keys stay as they are.

Comments change:
- **:41-43**, the field JSDoc: "Sized in docs/TIER_PRICING_MODEL.md" stays, and "#1227: raised from #498's 3/9 · 5/13 · 10/26" is appended.
- **:60-64**, the `allowedModels` JSDoc: the sentence "Each tier's costliest `agent` model sizes its turn caps" becomes "A tier's price covers its `agent` model mix (docs/TIER_PRICING_MODEL.md §3); a turn is a turn whichever model answers."
- **:217**, Plus: "a cheaper agent model; caps stay sized at the Sonnet default" becomes "a cheaper agent model, in Plus's model mix".
- **:251**, Pro: "adds Opus for the agent, so Pro's caps are priced at Opus" becomes "adds Opus for the agent, priced by its share of Pro's model mix".

No schema, migration, contract, API, refusal-code or copy change. The 429 `AGENT_TURN_LIMITED` path and its "resets at midnight UTC" text stay as they are.

### `docs/TIER_PRICING_MODEL.md`

- **Status line (:5):** "2026-12-13 #1227 projection pass".
- **§2:** re-verify the prod stack sizes with `describe-stacks`, then add the non-AWS fixed lines (Auth0 plan, email, domain), each with its source or "estimate".
- **§3:** replace the scenario rows (:136-140) with the projection inputs from Key decision 1. Also add the per-tier blended turn cost (Standard $0.0652, Plus $0.0565, Pro $0.0701) and the per-profile cost table.
- **§4:** G1–G4 replace T1–T3, each with its formula:
  - `netRevenue = 0.971·price − 0.30`.
  - G1: `(netRevenue − mixCost) / netRevenue ≥ 0.70`.
  - G2: `atCapCost ≤ 2·price`.
  - G3: `mixCost(standard) ≤ $13`.
  - G4: `Σ paid (netRevenue − mixCost) ≥ fixed + N_standard · mixCost(standard)`.
  - T4, the custom-deal floor, stays.
- **§5:** a "#1227 projection" table above the older re-runs, which stay as history. It gives each tier's profile costs, mix cost, price, G1 margin, G2 ratio and pass/fail, plus the G4 break-even count.
- **§6:** the decision record:
  - the caps;
  - the prices and the rule that set them;
  - the Stripe execution per env (price ids and lookup-key transfers, written after execution);
  - the subscriber posture;
  - "pricing assumptions are best estimates pending investor review".
- **§7:** step 1's "price the costliest `agent` model per tier" becomes "price each tier's `agent` model mix". Step 3 adds the `ai.usage` Logs Insights query that measures `f` and turns per org: `role = "agent"`, `account = "platform"`, with a cold turn being `cacheWrite1hTokens > 20000`.

### Stripe (operator, per env: local test mode, app-dev sandbox, prod live)

1. **Read the current state:** the prices behind `plus_monthly` and `pro_monthly`, active subscriptions per price, and the Billing Portal configuration's products.
2. **Create the prices:** a monthly USD price on the existing Plus product at 11900 cents and on the Pro product at 36900. Each takes its lookup key with `transfer_lookup_key=true`, so the old price keeps working for current subscribers and loses the key.
3. **Add the new prices to the Billing Portal configuration's allowed prices,** so plan switches can reach them.
4. **Move each active subscription** to the new price with `proration_behavior=none`, so it changes at the next renewal.

Prod live mutations are run by you, after a read-only dry-run listing exactly what will change. Steps 1–4 are recorded in §6.

### `portalops tier apply` (per env, after the catalog deploys there)

1. `--dry-run` first. It shows the cap changes and the new price ids that `stripePriceResolver` resolves (`packages/devops-cli/src/stripe.ts:70-89`).
2. Then apply: `--yes` on app-dev; `--yes --confirm-prod` on prod, after the release carrying the catalog is live.

### Release note

`release-notes/unreleased/1227-reprice-tiers.md`, `kind: update`: "Agent conversations allow many more turns each day on every plan. Plus and Pro prices change; current subscribers move to the new price at their next renewal." It names no amounts, because amounts live in Stripe.

## Migration / Seed

None. The caps reach `tiers.agent_turns_per_{min,day}` through `tier apply` from the catalog. The seed reads the same catalog, so a fresh local DB gets the new caps.

## TDD test plan

### core: `packages/core/src/__tests__/registries/tier-catalog.test.ts` (`npm run test:unit` in `packages/core`)
- Update the pinned expected values (:47-48, :78-79, :138-139) to the new caps.
- New case: "agent-turn caps never fall below #498's", with a frozen floor table of 3/9 · 5/13 · 10/26 against each self-serve tier.
- New case: "agent-turn caps ascend with tier" (standard < plus < pro, per window).
- Existing "bounds every cost class" still passes, because the caps stay non-null.

### api
- `tier.service.test.ts` and `agent-turn-gate.integration.test.ts` use their own fixture values (5/13 and 1/1000), so they need no change. Run both to confirm: `npm run test:unit -- --testPathPattern tier.service` and `npm run test:integration -- --testPathPattern agent-turn-gate`.
- `tier-catalog-models` stays green with `allowedModels` unchanged.

### devops-cli
- `packages/devops-cli/src/__tests__/tier.test.ts` runs unchanged (`npm run test:unit --workspace @portalai/devops-cli`).
- The dry-run against local is the integration check.

### Checks
`npm run type-check`, `npm run lint`, `npm run lint:release-notes`, `npm run lint:doc-pointers`.

**Totals:** about 2 new cases and 3 updated pinned rows. The rest is doc arithmetic and operator steps.

## Acceptance criteria

- [ ] The catalog holds 25/75/200 a day and 5/10/20 a minute; Enterprise is unlimited. No self-serve cap is below #498's.
- [ ] `docs/TIER_PRICING_MODEL.md` §3–§5 show every projection input, and G1–G4 pass for Standard, Plus and Pro at the decided prices, with the arithmetic shown.
- [ ] In each env, `plus_monthly` resolves to a $119 price and `pro_monthly` to a $369 price. The Billing Portal allows switching to both.
- [ ] In each env after `tier apply`, the Billing cards show "5/min · 25/day", "10/min · 75/day" and "20/min · 200/day", and the Plus and Pro cards show $119 and $369.
- [ ] An org that hits its cap gets the same 429 and copy as today, at the new number. An org on its own provider account still skips the daily cap.
- [ ] Existing subscriptions are scheduled onto the new price at renewal, and §6 records them.

## Risks & rollback

- **Prices land above what the market pays.** Detection: conversion and investor feedback. Rollback: a new Stripe price and lookup-key transfer back, then `tier apply`. No code change.
- **A cap raise raises cost before the price rises.** On prod the catalog deploys, then `tier apply` sets caps and price ids together, so the gap is minutes. A Redis outage keeps the turn ceiling's fail-open policy. At 200 a day that's bounded by the minute cap: 20 a minute for one org, at about $0.07 a turn.
- **`tier apply` fails on a missing lookup key** (`TierApplyMissingPricesError`) if the Stripe step was skipped. That fails safe: nothing is written. Run the Stripe step first.
- **Moving a subscription charges the wrong amount.** `proration_behavior=none`, and the move is checked on the subscription's `items` before and after.

## Files touched

- Edit `packages/core/src/registries/tier-catalog.ts`.
- Edit `packages/core/src/__tests__/registries/tier-catalog.test.ts`.
- Edit `docs/TIER_PRICING_MODEL.md`.
- New `release-notes/unreleased/1227-reprice-tiers.md`.
- Operator, no files: Stripe (local, app-dev, prod) and `portalops tier apply` (local, app-dev, then prod after the release).

## Next step

`docs/TIER_REPRICING.plan.md` carves four slices on this branch:
1. The pricing doc's projection pass: §2–§7 with the arithmetic, and the decision recorded.
2. The catalog caps and comments, test first, plus the release note.
3. Local and app-dev: the Stripe prices and portal, `tier apply`, and the Billing-card check.
4. The prod runbook entry: Stripe live, subscription moves, and `tier apply --confirm-prod` after the release, executed by you at release time.
