# Tier re-pricing on projected cost — Discovery

**Issue:** [EnterpriseBT/portal-ai#1227](https://github.com/EnterpriseBT/portal-ai/issues/1227) · Task · full

**Why this exists.** The tier prices (Plus $29, Pro $99) and agent-turn caps (9 / 13 / 26 a day) were set in the 2026-09-02 pricing pass on an estimated $0.035 agent turn. The #1226 walk measured the real turn: about $0.24 when the prompt prefix is cold, $0.012–0.04 warm. #1232 then shrank the prefix (cold now about $0.206). The AI model epic (#1175, live in v1.7.0) added a second cost driver: Plus can run the agent on Haiku, Pro on Haiku or Opus (about 2.2× Sonnet), and Plus and Pro can bring their own provider account, whose turns cost the platform nothing.

The caps are also the most annoying limit users hit, so they should rise significantly. Measured usage won't arrive in time to set prices: prod has logged `ai.usage` only since v1.7.0 (2026-12-13), and nothing yet. This ticket therefore prices each tier from a **projection**: what the platform costs to run, what an org on each tier is expected to use, and the margin that makes the business profitable. It is the pricing pass that replaces §5/§6 of `docs/TIER_PRICING_MODEL.md` with projected, cap-raised numbers.

## The current shape

### The pricing model doc (`docs/TIER_PRICING_MODEL.md`)

| Section | Holds | State |
|---|---|---|
| §1 (:7) | Vendor rates. Sonnet 4.6 $3 / $15 / read $0.30 / 1h write $6; Haiku 4.5 one-third of that; Opus 4.8 $5 / $25 / $0.50 / $10, plus about 30% more tokens (:13-30) | current |
| §2 (:44) | Fixed prod infra, about **$165/mo** (AWS). Kept out of per-org arithmetic and entered as a break-even line (:60-66) | 2026-09-02, memory cut since (#1160) |
| §3 (:68) | Turn cost: measured cold $0.239 and warm $0.012–0.038 (:88-95); after #1232, cold $0.206 and station-cold $0.025 (:117-121); per model, Haiku cold $0.069 and Opus cold $0.446 (:128-132); expected turns a month 100 / 130 / 400 (:136-140) | the scenario rows still use $0.035 a turn |
| §4 (:142) | T1 margin ≥ 80% on expected cost; T2 ceiling (all-cold at the cap) ≤ 2× price; T3 Standard expected cost ≤ $5; break-even | the gates this ticket revisits |
| §5 (:160) | #1226/#1232 re-run: Plus 74% / 66% margin, ceiling $106 against $58; Pro 75% / 68%, ceiling $296; with Pro at Opus the ceiling is $483 and Pro needs about $242 (:174-182) | failing |
| §6 (:202) | Decisions: Plus $29, Pro $99 (:207-216); #498 caps (:221); #1177 "a turn is a turn" (:227) | to be superseded |
| §7 (:231) | Re-run procedure, including replacing estimates with `ai.usage` (:236) | keeps working |

### Caps and the catalog (`packages/core/src/registries/tier-catalog.ts`)

| Tier | Turns min / day | Metered / expensive units | Seats | Lookup key | Agent models |
|---|---|---|---|---|---|
| standard (:137) | 3 / 9 (:149-150) | 500 / 100 | 5 | — | default (Sonnet) |
| plus (:179) | 5 / 13 (:191-192) | 3,000 / 2,000 | 25 | `plus_monthly` (:223) | + Haiku (:218) |
| pro (:231) | 10 / 26 (:243-244) | 15,000 / 20,000 | ∞ | `pro_monthly` (:257) | + Haiku, Opus (:252) |
| enterprise (:263) | ∞ | ∞ | ∞ | contact | all |

The schema comment says "each tier's costliest `agent` model sizes its turn caps" (:60-64); the Plus and Pro comments repeat it (:217, :251). Catalog values reach each env's `tiers` rows through `portalops tier apply`.

### Enforcement

`agent-turn-ceiling.service.ts` counts per **org** in fixed UTC minute and day windows in Redis (:40, :52-93). It counts denied attempts too (:36-37) and fails open on a Redis error (:97-103). An org whose agent runs on its own provider account skips the daily cap and keeps the minute cap (#1181, :68-79). At the cap the message POST returns `429 AGENT_TURN_LIMITED` with `Retry-After` (`portal.router.ts:1081-1097`), and the copy says the limit resets at midnight UTC (:113-115). The caps appear nowhere in the web app or on the site.

### Prices

Prices exist only in Stripe, under the lookup keys. `tier apply` resolves each key to a price id (`devops-cli/src/stripe.ts:70-89`) and stores it on the tier row. Billing cards (`billing.service.ts:483`) and the site (`site-config.service.ts:69`, read once per site build) fetch the amount from Stripe. No amount is hard-coded.

### Usage signal

`ai.usage` (`ai.service.ts:397-420`) logs one line per model call: model, role, account (platform or org), and tokens including `cacheRead` and `cacheWrite1h`, which separate cold from warm. It has no cost field. It is the source for the §7 re-run once prod has traffic; this ticket doesn't wait for it.

## The design space

### Decision 1 — What usage the prices are built on

- **A. Single expected org (today's model).** One "expected" turn count per tier.
  - Cheap to compute.
  - Hides the fact that raised caps mostly matter for the heavy users who drive cost.
- **B. Usage profiles and a mix.** Each tier gets three profiles: typical, heavy and at-cap (cap × 22 working days). A share of orgs sits on each (lean 75 / 20 / 5). Each tier also gets a model mix and a cold-turn share `f`.
  - The price covers the expected cost across the tier's orgs.
  - Each assumption is a number the user can change.
- **C. Wait for prod `ai.usage`.** Has no data and no date.

| | A | B | C |
|---|---|---|---|
| Reflects raised caps | no | yes | yes |
| Available now | yes | yes | no |
| Assumptions visible | one number | every lever | — |

**Lean: B.** Raising caps shifts cost to the heavy tail, and only a mix prices that.

The levers, with leans:
- `f = 0.2`. A session of about five turns starts cold at today's traffic. Since #1232 the cache is shared across the deployment, so `f` falls as traffic grows. That makes 0.2 the conservative end.
- Plus runs 80% Sonnet and 20% Haiku. Pro runs 70% Sonnet, 15% Haiku and 15% Opus.
- Gated-tool cost stays at §3's $0.35 / $1 / $5 for a typical org, and three times that for heavy and at-cap orgs.

### Decision 2 — The profitability gates (replacing T1–T3)

Today's T2 (an org at its cap, every turn cold, costs at most 2× its price) can't hold with significantly raised caps. Plus at 75 a day would need about $230. The all-cold case is adversarial: it requires rotating toolpack sets so every turn misses a cache another turn warmed.

- **A. Keep T1–T3.** Caps can barely rise.
- **B. Margin across the mix, plus a bounded per-org loss.**
  - **G1:** gross margin across the mix ≥ M per paid tier, after Stripe's fee.
  - **G2:** an at-cap org at realistic `f` costs at most 2× its price. The minute cap and the per-org day window still bound the adversarial case.
  - **G3:** Standard's cost across the mix is at most a stated acquisition budget per org.
  - **G4:** break-even, where paying orgs × average contribution ≥ fixed cost.
- **C. Margin across the mix only.** Leaves no bound on any single org's cost.

**Lean: B.** It prices for profit across the tier's orgs while still capping how much one org can cost.

### Decision 3 — The margin target M

At the projected mix (caps 25 / 75 / 200, `f` 0.2):

| Tier | Typical | Heavy | At cap | Mix-expected cost | Price at 80% | Price at 70% | G2 floor (at cap ≤ 2× price) |
|---|---|---|---|---|---|---|---|
| plus | $18 | $71 | $96 | $32 | $167 | $112 | $48 |
| pro | $61 | $225 | $323 | $107 | $551 | $368 | $162 |

**Lean: M = 70%, priced on the mix,** with the heavy share as the main lever to revisit. 80% is a classic-SaaS target that AI-cost products rarely meet. The table shows the result moves more with the heavy share and the heavy profile than with the caps.

### Decision 4 — Cap levels

- **A. About 3× today** (25 / 40 / 80 a day).
- **B. Significantly raised** (25 / 75 / 200).
- **C. Unlimited daily on paid tiers.** Keeps only the minute cap.

**Lean: B.** A cap should be well above what a heavy user hits in a working day, and cost should come into pricing through the mix, not the cap.
- Plus at 75 and Pro at 200 are about 6× and 8× today.
- Standard at 25 is about 3×. It's a free tier, and G3 is its budget.
- Minute caps rise in proportion: 5 / 10 / 20.
- C leaves G2 without a bound.

### Decision 5 — Models and bring-your-own accounts

Two changes come with the model epic:
- **How caps are sized.** Today the costliest allowed model sizes the caps ("Pro's caps are priced at Opus"). The lean prices on the mix instead, which means rewriting the catalog comment at :60-64.
- **Bring-your-own.** Turns on an org's own account cost the platform nothing, and the daily cap already doesn't apply to them (#1181).

**Lean:**
- Price every paid tier on platform-account usage, and treat bring-your-own as margin upside, not a discount.
- Price Opus on Pro by its share of turns, not as the cap-sizing model.
- Keep "a turn is a turn": no per-model cap.

### Decision 6 — The Standard tier's budget

At 25 a day, Standard's cost across the mix is about $12 an org a month (typical $6.87, at cap $37), against T3's $5.
- **A.** Raise the budget to about $12, treated as acquisition cost.
- **B.** Run Standard's agent on Haiku: about $2.50 typical. That reopens #1177's model lists and lowers free-tier quality at first use.
- **C.** Keep Standard's cap low.

**Lean: A.** A low free-tier cap is "the most annoying block". The budget is a marketing number, and G4 has to cover it.

## Tradeoff comparison

| | Mix projection | G1–G4 | M = 70% | Caps 25 / 75 / 200 | Price on mix, BYO as upside | Standard budget about $12 |
|---|---|---|---|---|---|---|
| Spread to spec | yes | yes | yes | yes | yes | yes |
| Needs the user's call | profile numbers | — | yes | yes | — | yes |

## Recommendation

1. Prices come from a usage projection, not from logs. Each tier has typical, heavy and at-cap profiles with shares of 75 / 20 / 5, a model mix, and `f = 0.2`. All are stated in §3 of `docs/TIER_PRICING_MODEL.md` and replaced by `ai.usage` measurements in a later §7 re-run.
2. §4's T1–T3 are replaced by G1–G4:
   - G1: gross margin across the mix ≥ 70% per paid tier.
   - G2: an at-cap org's realistic cost ≤ 2× its price.
   - G3: Standard's cost across the mix ≤ its acquisition budget.
   - G4: break-even against the fixed cost.
3. Agent-turn caps rise to 25 / 75 / 200 a day and 5 / 10 / 20 a minute (standard / plus / pro). Enterprise stays unlimited.
4. Paid tiers are priced on platform-account usage across their model mix. Bring-your-own turns are uncounted upside. The catalog's "costliest model sizes caps" rule becomes "the model mix prices the tier".
5. New prices are created in Stripe for each env, and `plus_monthly` / `pro_monthly` move to them (`transfer_lookup_key`). `portalops tier apply` runs per env for the new caps and price ids. The site picks up prices on its next build.
6. §2's fixed cost is re-verified, including non-AWS fixed spend (Auth0 plan, email, domains), before G4 is computed.

## Open questions

1. **What heavy usage looks like.** Is a heavy Plus org about 1,200 turns a month (about 55 a working day), and a heavy Pro org about 3,000? Prices move most with these numbers and the 20% heavy share. Lean: as stated, reviewed with you in the spec.
2. **Existing subscribers.** Prod is pre-revenue (two orgs). Do current paid subscriptions keep their price? Lean: move them to the new price at renewal, after checking prod Stripe's active subscriptions.
3. **Showing the caps.** Caps appear nowhere in the app or on the site. Do the Billing cards and the pricing page list "agent turns a day"? Lean: yes on Billing in this ticket; the site follows in #1183.
4. **Projected prices above the market.** If the projected prices land above what you want to charge (for example Pro above about $300), which lever moves first? Lean: the heavy share and profile before the margin, and the margin before the caps.

## Enterprise-scale considerations

- **Concurrency & correctness:** N/A, because counting is unchanged; only cap values move. The Redis counter is already atomic per org and window.
- **Accuracy & auditability:**
  - Lean: prices stay in Stripe and caps in the catalog. The pricing doc records the projection's inputs, so any price can be traced to its assumptions.
  - `ai.usage` is the durable record for later re-runs; it has no cost field, so the re-run derives cost from §1's rates.
- **Failure modes:** Lean: unchanged. The turn ceiling fails open on a Redis outage; higher caps make the window's exposure larger but don't change the policy.
- **Scale & unbounded growth:** Lean: G2 bounds one org's realistic cost. The minute cap bounds burst cost, and an at-cap org at 200 a day stays within $323 a month.
- **Multi-tenancy:** Lean: caps stay per org. An org's seat count doesn't raise its turn allowance; Pro has unlimited seats, so the heavy profile is per org.
- **Contract stability:** Lean: caps and prices keep their existing fields and lookup keys. No schema change. Price-ids change through `tier apply`.
- **Data lifecycle:** Lean: the daily window stays a UTC day. A monthly allowance aligned to the billing period is the better long-run shape, but it changes the refusal contract, so it's deferred.

## What this doesn't decide

- Per-model caps or a turn weighting for Opus. "A turn is a turn" stays (#1177).
- Annual prices, seat-based pricing and Enterprise deals. Enterprise stays contact-sales.
- Marketing-site copy, beyond prices arriving on the next build (#1183).
- A monthly turn allowance in place of the daily window.
- Cache TTLs and prompt-prefix size (#1226, #1232).

## Next step

`docs/TIER_REPRICING.spec.md` fixes:
- the projection inputs you confirm;
- G1–G4;
- the resulting caps and prices for each env.

`docs/TIER_REPRICING.plan.md` slices it into:
1. The pricing doc's §2–§6 pass, with the arithmetic shown.
2. The catalog caps and comments, with the tier-catalog tests and `tier apply` dry-runs.
3. Billing-card cap display, if open question 3 holds.
4. The Stripe price creation and lookup-key transfer, plus `tier apply`, per env (an operator runbook step, with `--yes` / `--confirm-prod`).
