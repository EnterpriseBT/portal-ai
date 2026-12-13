import { z } from "zod";

import { TierCtaSchema } from "../models/tier.model.js";
import {
  AiConnectionTypeSchema,
  AiModelRoleSchema,
} from "../registries/ai-model-roles.js";

/**
 * Public site-config contract (#311) — the wire shape of the anonymous
 * `GET /api/public/site-config`, consumed by the marketing site's build
 * (`apps/site`) and baked into static HTML.
 *
 * A **presentation snapshot**, deliberately NOT a serialized `TierPolicy`:
 * the charge grid, `perToolCaps`, period fields, and `overage` are billing
 * internals whose shape (#172/#214) must be free to move without breaking
 * a published static site. Schemas are STRICT so leakage of an internal
 * field is a contract-test failure, not a silent addition. New public
 * facts land as required fields: the prod site builds from the release tag
 * prod's API is running, after its deploy (#1183), so both sides share one
 * contract. Strict parsing on the site means a mismatch either way fails
 * the build, leaving the published site as it was.
 */

/** Stripe-resolved display price (mirrors `BillingTierSchema.price`). */
export const PublicSitePriceSchema = z.strictObject({
  unitAmount: z.number().int(), // cents
  currency: z.string(),
  interval: z.enum(["month", "year"]),
});
export type PublicSitePrice = z.infer<typeof PublicSitePriceSchema>;

/** One AI feature's models on a plan (#1183), default first, as the app's
 *  Billing cards list them (`AiModelSelectionService.tierModels`). No
 *  retirement dates: the app's model picker owns those. */
export const PublicSiteRoleModelsSchema = z.strictObject({
  role: AiModelRoleSchema,
  models: z.array(
    z.strictObject({
      modelId: z.string().min(1),
      displayName: z.string().min(1),
      provider: AiConnectionTypeSchema,
    })
  ),
});
export type PublicSiteRoleModels = z.infer<typeof PublicSiteRoleModelsSchema>;

/** One marketing pricing card. */
export const PublicSiteTierSchema = z.strictObject({
  slug: z.string(),
  displayName: z.string(),
  /** Operator-authored blurb; null renders cleanly (no blurb). */
  description: z.string().nullable(),
  cta: TierCtaSchema,
  /** Pricing-card order, ascending (`tiers.display_order`). */
  displayOrder: z.number().int(),
  /** Monthly credit allocation per charged class; null = unlimited. The
   *  `free` class is deliberately absent — never charged, never marketed. */
  credits: z.strictObject({
    metered: z.number().int().nullable(),
    expensive: z.number().int().nullable(),
  }),
  /** Built-in pack slugs; the site maps slugs → display copy via
   *  `@portalai/core/registries` at build time. */
  builtinToolpacks: z.array(z.string()),
  customToolpacks: z.boolean(),
  /** Custom roles and policies (`tiers.custom_rbac`, #622). The pricing page
   *  lists it on the cards that carry it (#615).
   *
   *  Defaults to false when absent, from when the prod site build raced the
   *  API deploy (#615). Since #1183 it builds after the deploy; the default
   *  stays so an older snapshot still parses. */
  customRbac: z.boolean().default(false),
  /** Advanced (SQL) curated-view filters (`tiers.advanced_view_filters`,
   *  #644). Listed on the cards that carry it (#615). Defaults like
   *  `customRbac`, for the same reason. */
  advancedViewFilters: z.boolean().default(false),
  /** Seat cap; null = unlimited (`tiers.max_seats`, #584). */
  seats: z.number().int().positive().nullable(),
  /** Agent-turn caps (#498, #1227); null = no cap in that window. */
  agentTurns: z.strictObject({
    perMin: z.number().int().nonnegative().nullable(),
    perDay: z.number().int().nonnegative().nullable(),
  }),
  /** Per AI feature, the models the plan offers on the platform's account,
   *  default first (#1180). */
  models: z.array(PublicSiteRoleModelsSchema),
  /** The providers an org on this plan may run on its own accounts (#1181):
   *  the plan's entitlement AND the install's policy, as Settings applies
   *  it. Empty = not offered. */
  ownProviderAccounts: z.array(AiConnectionTypeSchema),
  /** null ⇔ the tier has no Stripe price (the bespoke contact card). An
   *  unresolvable non-null price is a 503 upstream, never a null here —
   *  the split rule that keeps a Stripe outage from being published as a
   *  pricing change. */
  price: PublicSitePriceSchema.nullable(),
});
export type PublicSiteTier = z.infer<typeof PublicSiteTierSchema>;

/** The whole response payload — ONE atomic snapshot, fetched once per site
 *  build and threaded to every page so pages can never disagree. */
export const PublicSiteConfigResponseSchema = z.strictObject({
  tiers: z.array(PublicSiteTierSchema),
  /** ISO timestamp of snapshot assembly — stamped into the site's
   *  `portal:build` meta tag for staleness forensics. */
  generatedAt: z.string(),
});
export type PublicSiteConfigResponse = z.infer<
  typeof PublicSiteConfigResponseSchema
>;
