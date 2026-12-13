import { z } from "zod";
import { TierPolicySchema, TierCtaSchema } from "../models/tier.model.js";
import { AiModelRoleSchema } from "../registries/ai-model-roles.js";
import { AiModelChoiceSchema } from "./organization-ai-models.contract.js";

/**
 * Billing endpoint contracts (#176, enriched #241) — the self-serve
 * subscription surface.
 *
 * `GET /api/billing/tiers` returns whole-tier objects so tier policy (#241)
 * and entitlements (#214) add a field, not a reshape.
 */

/** One plan-list entry. Carries the whole assembled {@link TierPolicySchema}
 *  (#241) so every card dimension — allocations per cost class (units +
 *  per-minute rate; `null` = unlimited), perToolCaps, overage, period,
 *  entitlements — is projected, plus an operator blurb and a single-source-of-
 *  truth `cta`. `cta` is distinct from `price` so a Stripe outage (price
 *  `null`) can't be confused with a non-`subscribe` card. */
/** The models a plan lets one AI feature use (#1180), as this install's
 *  catalog serves them: the feature's default first, then each model the
 *  plan adds, so a card can say what an upgrade adds. */
export const BillingTierRoleModelsSchema = z.object({
  role: AiModelRoleSchema,
  models: z.array(AiModelChoiceSchema),
});
export type BillingTierRoleModels = z.infer<typeof BillingTierRoleModelsSchema>;

export const BillingTierSchema = z.object({
  slug: z.string(),
  displayName: z.string(),
  /** The whole assembled tier policy (#241). */
  policy: TierPolicySchema,
  /** Operator-authored blurb; `null` renders cleanly (no blurb). */
  description: z.string().nullable(),
  /** The card's call-to-action — the single source of truth for its action
   *  (replaces the old derived `purchasable`). */
  cta: TierCtaSchema,
  /** Null: non-`subscribe` tier OR price fetch degraded (Stripe outage). */
  price: z
    .object({
      unitAmount: z.number().int(), // cents
      currency: z.string(),
      interval: z.enum(["month", "year"]),
    })
    .nullable(),
  /** Each AI feature's models on this plan (#1180), in feature order. */
  models: z.array(BillingTierRoleModelsSchema),
});
export type BillingTier = z.infer<typeof BillingTierSchema>;

/** Response payload for `GET /api/billing/tiers`. */
export const BillingTiersGetResponseSchema = z.object({
  tiers: z.array(BillingTierSchema),
});
export type BillingTiersGetResponse = z.infer<
  typeof BillingTiersGetResponseSchema
>;

/** Request body for `POST /api/billing/checkout` — the tier slug to buy. */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const BillingCheckoutRequestSchema = z
  .object({ tier: z.string() })
  .strict();
export type BillingCheckoutRequest = z.infer<
  typeof BillingCheckoutRequestSchema
>;

/** Request body for `POST /api/billing/portal` (#260). No `tier` → Manage
 *  (portal home). A `tier` → open the subscription-update flow to that tier's
 *  price (in-app upgrade/downgrade). */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const BillingPortalRequestSchema = z
  .object({
    tier: z.string().optional(),
  })
  .strict();
export type BillingPortalRequest = z.infer<typeof BillingPortalRequestSchema>;

/** Response payload for `POST /api/billing/checkout` — hosted session URL. */
export const BillingCheckoutResponseSchema = z.object({ url: z.string() });
export type BillingCheckoutResponse = z.infer<
  typeof BillingCheckoutResponseSchema
>;

/** Response payload for `POST /api/billing/portal` — hosted portal URL. */
export const BillingPortalResponseSchema = z.object({ url: z.string() });
export type BillingPortalResponse = z.infer<typeof BillingPortalResponseSchema>;

/** Request body for `POST /api/billing/sync` (#939) — nothing to send. */
// #745: an unknown key is a 400 naming it, not silently dropped.
export const BillingSyncRequestSchema = z.object({}).strict();
export type BillingSyncRequest = z.infer<typeof BillingSyncRequestSchema>;

/** Response payload for `POST /api/billing/sync` (#939): the org's plan after
 *  converging from Stripe, and what the customer's subscriptions amount to.
 *  `live` — one governs the plan; `pending` — only ones that block a new
 *  checkout without granting (e.g. `incomplete`, payment still processing);
 *  `none` — nothing blocks a new checkout. */
export const BillingSyncResponseSchema = z.object({
  tier: z.string(),
  subscription: z.enum(["live", "pending", "none"]),
});
export type BillingSyncResponse = z.infer<typeof BillingSyncResponseSchema>;
