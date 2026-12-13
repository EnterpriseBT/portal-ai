# Tier re-pricing on projected cost — Plan

**This plan applies the #1227 caps and prices.**
- The pricing doc records the projection and its decision.
- The catalog raises the caps, with tests written first.
- Local and app-dev get the new Stripe prices and a `tier apply`.
- Prod's Stripe and `tier apply` steps are written into a runbook entry for you to run at release time.

Spec: `docs/TIER_REPRICING.spec.md`. Discovery: `docs/TIER_REPRICING.discovery.md`. Issue: #1227. It builds on the model epic #1175 (live in v1.7.0) and #1232's smaller prompt prefix.

The plan has 4 slices. Each sits behind a green test suite and leaves the repo compilable. They land as **commits on `chore/1227-reprice-tiers`**: one ticket, one PR.

Run tests from each package with the npm scripts, never jest directly:

```bash
cd packages/core && npm run test:unit -- --testPathPattern tier-catalog
cd apps/api && npm run test:unit -- --testPathPattern tier.service
cd apps/api && npm run test:integration -- --testPathPattern agent-turn-gate
```

Each slice follows the same loop:
1. Write the failing tests.
2. Make the smallest change that greens them.
3. Run the focused tests.
4. Run `npm run lint && npm run type-check` at the boundary.

Sequencing rationale:
1. **The doc comes first.** It holds the arithmetic every number in slice 2 cites, and it's where you harden the assumptions later.
2. **The catalog comes second.** It's the only shipped-source change, so the release note lands with it.
3. **Local and app-dev come third.** They need the catalog on the branch (local) and merged to `main` (app-dev).
4. **Prod comes last.** It's documentation now and operator work at release time, because prod `tier apply` must run after the release that carries the catalog.

---

## Slice 1 — The pricing doc's projection pass

`docs/TIER_PRICING_MODEL.md` gets §2–§7 as the spec's Surface describes them. This slice has no code.

**Files**
- Edit: `docs/TIER_PRICING_MODEL.md`:
  - the status line;
  - §2 re-verified (a `describe-stacks` read for prod sizes, plus the non-AWS fixed lines);
  - §3 projection inputs and per-profile costs;
  - §4 G1–G4;
  - §5's "#1227 projection" table;
  - §6's decision, with the Stripe execution left to fill in after slices 3 and 4;
  - §7's model-mix step and the `ai.usage` query.

**Steps**
1. **Check (in place of tests).** Recompute §5 from §3's inputs with a scratch script, and confirm the published numbers:
   - Plus: G1 71.9%, G2 0.81.
   - Pro: G1 70.1%, G2 0.88.
   - Standard: $12.42, under its $13 budget.
   - G4: about 3.5 Plus-equivalents cover the fixed cost and 10 free orgs.
2. Run `npm run lint:doc-pointers`.

**Done when:** every G1–G4 row shows its inputs and passes, and §6 states the caps, prices, price rule, subscriber posture and "best estimates pending investor review".

**Risk:** §2's prod read needs `aws login`. If credentials have lapsed, ask before using the 2026-09-02 figures.

---

## Slice 2 — Catalog caps, with tests first

**Files**
- Edit: `packages/core/src/__tests__/registries/tier-catalog.test.ts`. Update the pinned caps (:47-48, :78-79, :138-139) and add two cases:
  - caps never fall below #498's (3/9 · 5/13 · 10/26);
  - caps ascend from standard to plus to pro in each window.
- Edit: `packages/core/src/registries/tier-catalog.ts`. Caps go to 5/25 · 10/75 · 20/200, and the comments change at :41-43, :60-64, :217 and :251, as the spec gives them.
- New: `release-notes/unreleased/1227-reprice-tiers.md` (`kind: update`), with the spec's sentence.

**Steps**
1. **Tests.** Update the pinned values to the new caps and add the two cases. Run: the pinned rows fail, and the floor and ascending cases pass against today's values.
2. **Implement** the catalog values and comments. Green.
3. Run the api checks: `tier.service` (unit) and `agent-turn-gate` (integration). Both use their own fixtures, so they should be unchanged and green. Also run `tier-catalog-models`.
4. Rebuild core (`npm run build` in `packages/core`), because the API and CLI read its dist. Then run `lint`, `type-check` and `lint:release-notes`.

**Done when:** the core catalog suite is green with the new cases, the api suites are unchanged and green, and the release note validates.

**Risk:** none beyond the stale core dist after the change (rebuild).

---

## Slice 3 — Local and app-dev: Stripe, Billing Portal and `tier apply`

This slice applies the spec's Stripe steps 1–4 and `tier apply` to the two non-prod envs. It changes no files except §6's execution record.

**Files**
- Edit: `docs/TIER_PRICING_MODEL.md` §6, with the per-env price ids and lookup-key transfers.

**Steps**
1. **Local**, Stripe test mode with the local `.env` account:
   1. Read the prices behind the two lookup keys, their subscriptions and the portal configuration.
   2. Create the $119 and $369 prices with `transfer_lookup_key`, add them to the portal, and move any active test subscription with `proration_behavior=none`.
   3. Run `portalops tier apply --env local --dry-run`, then apply it.
   4. **Check:** on Settings → Billing in the local app, the cards show "5/min · 25/day", "10/min · 75/day" and "20/min · 200/day", at $119 and $369.
2. **App-dev**, the app-dev Sandbox. This runs after this PR merges and Deploy Dev is green, because app-dev must be running the new catalog:
   1. Do the same Stripe steps.
   2. Run `portalops tier apply --env app-dev --dry-run`, then `--yes`.
   3. **Check** the same Billing cards in the QA org.
3. Record the price ids in §6. The app-dev record lands in a follow-up docs commit, or in the release-prep PR.

Each Stripe or `tier apply` mutation is confirmed with you before it runs, and each dry-run's output is shown first.

**Done when:** in both envs the lookup keys resolve to the new amounts and the Billing cards show the new caps and prices.

**Risk:** a lookup key that's been transferred while `tier apply` hasn't run leaves the stored price id on the old price, so Billing shows the old amount until the apply. Run them back to back.

---

## Slice 4 — Prod runbook entry

Spell out the prod steps so release day is mechanical. The docs land now; you run the steps at release time.

**Files**
- Edit: `docs/TIER_PRICING_MODEL.md` §6. Add a "Prod execution (#1227)" checklist, in order:
  1. After the release carrying slice 2 is live, read the live state: the prices behind both lookup keys and their subscription counts. Expect two orgs.
  2. Create the live prices with `transfer_lookup_key`, then add them to the portal configuration.
  3. Run `portalops tier apply --env prod --dry-run`, then `--yes --confirm-prod`.
  4. Move the active live subscriptions with `proration_behavior=none`.
  5. Check the Billing cards on prod.
  6. Rebuild the marketing site, so `/pricing/` shows the new prices.
  7. Record the price ids.
- Add the same items to the next prod release's checklist (the release memory and the release body).

**Steps**
1. **Check.** `lint:doc-pointers`, and read the checklist against the spec's acceptance criteria. Each criterion must map to a step.

**Done when:** the checklist covers every prod acceptance criterion, in order, with no step needing information not on the page.

---

## Sequence summary

| Slice | What lands | Gate |
|---|---|---|
| 1 | Pricing doc: the projection, G1–G4 and the decision | arithmetic re-checked; `lint:doc-pointers` |
| 2 | Catalog caps and comments, release note | core catalog suite (2 new cases, 3 updated rows), api suites unchanged and green |
| 3 | Local, then app-dev after merge: Stripe and `tier apply` | Billing cards show the new caps and prices |
| 4 | Prod runbook checklist | every acceptance criterion maps to a step |

## Cross-slice notes

- **Order in each env:** the catalog deploys, then the Stripe price and lookup-key transfer, then `tier apply`, then subscription moves. `tier apply` refuses a missing lookup key, so a skipped Stripe step fails safe.
- **Amounts never enter code:**
  - only Stripe and the pricing doc hold $119 and $369;
  - the release note names no amounts;
  - the catalog holds only caps.
- **Doc sync:**
  - Help content quotes no cap numbers. A grep found none in glossary, FAQ or troubleshooting.
  - The 429 copy names no number.
  - The site's prices update on its next build; its cap copy is #1183.
  - No README or CLAUDE.md change.
- **Merge gate:** this is a Task.
  - code-review is required;
  - security is waivable (no auth, data access or egress change);
  - smoke is slice 3's Billing-card checks, local before merge;
  - adversarial is waivable, since no input surface changes and the caps go through the existing gate.

## Next step

Implementation starts on this branch with slice 1, once this plan is confirmed.
