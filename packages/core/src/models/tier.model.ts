import { z } from "zod";
import { AI_MODEL_ROLES } from "../registries/ai-model-roles.js";
import { CoreModel, CoreSchema, ModelFactory } from "./base.model.js";

/**
 * Subscription tier — the per-org unit-allocation contract.
 *
 * Two shapes live here:
 *
 * - {@link TierSchema} is the **flat DB-row** shape (hybrid storage: a scalar
 *   cost-class charge grid + a JSONB `perToolCaps`). It must stay in sync with
 *   the Drizzle `tiers` table — enforced at compile time via
 *   `apps/api/src/db/schema/type-checks.ts`. Its `periodKind`/`overage` fields
 *   are `string` because the DB columns are `text` (CHECK-constrained); the
 *   narrowed enums live on {@link TierPolicySchema}.
 * - {@link TierPolicySchema} is the **assembled, nested** shape that consumers
 *   read — the cost gate (#169) for allocations, the Settings display for
 *   what-you-get. `resolveTier` maps a row into a policy.
 *
 * See `docs/SUBSCRIPTION_TIER_POLICY.spec.md`.
 */

/** One cost class's allocation. `null` = unlimited (no cap) for that dimension. */
export const AllocationSchema = z.object({
  unitsPerPeriod: z.number().int().nonnegative().nullable(),
  ratePerMin: z.number().int().nonnegative().nullable(),
});
export type Allocation = z.infer<typeof AllocationSchema>;

/** The billing window. v1 ships only `monthly`; `anchorDay` lets a payment
 *  provider later set a real per-org anchor without a schema change. */
export const TierPeriodSchema = z.object({
  kind: z.literal("monthly"),
  anchorDay: z.number().int().min(1).max(28),
});
export type TierPeriod = z.infer<typeof TierPeriodSchema>;

/** Behavior when an allocation is exhausted. Per-tier for v1. */
export const OverageSchema = z.enum(["hard-deny", "soft-alert"]);
export type Overage = z.infer<typeof OverageSchema>;

/**
 * The card call-to-action (#241) — the single source of truth for what a
 * tier's Settings card offers. `subscribe` ⇒ self-serve Stripe checkout
 * (requires a price); `contact` ⇒ a "Contact support" path (custom/enterprise
 * tiers); `none` ⇒ the free default (no CTA). Narrowed here for the billing
 * contract; the flat DB row stores it as `cta: string` (a `text` column),
 * exactly as `overage`/`periodKind` do. */
export const TierCtaSchema = z.enum(["subscribe", "contact", "none"]);
export type TierCta = z.infer<typeof TierCtaSchema>;

/** Optional finer caps on individual tools (built-in or custom), by tool name. */
export const PerToolCapsSchema = z.record(
  z.string(),
  z.object({ unitsPerPeriod: z.number().int().nonnegative() })
);
export type PerToolCaps = z.infer<typeof PerToolCapsSchema>;

/**
 * AI models a tier lets each role use on the platform's account (#1177),
 * beyond the role's default, which every tier allows without listing it. A
 * role left out gets its default only. Ids are catalog ids from the install's
 * AI catalog (`apps/api/src/config/ai-catalog.config.ts`); like
 * `builtinToolpacks` they are data, so an id the install doesn't hold is
 * ignored (with a warn), never an error. Org-account selections aren't
 * governed by these lists: `byoModelCredentials` gates them (#1181).
 */
export const AllowedModelsSchema = z.partialRecord(
  z.enum(AI_MODEL_ROLES),
  z.array(z.string().min(1))
);
export type AllowedModels = z.infer<typeof AllowedModelsSchema>;

/**
 * Toolpack availability per tier (#214) — the tier contract's second axis
 * (availability, alongside #172's allocation numbers).
 *
 * `builtinToolpacks` is an explicit allowlist of built-in pack slugs: a pack
 * absent from the list is unavailable on the tier (fail-closed). Entries are
 * plain strings, not a slug enum — rows are data and may carry slugs for
 * packs that ship in a later deploy; unknown slugs are ignored (with a warn)
 * at enforcement time. `customToolpacks` gates registering/using custom
 * (webhook) toolpacks; existing registrations go inert — never deleted —
 * when it is false.
 */
export const TierEntitlementsSchema = z.object({
  builtinToolpacks: z.array(z.string()),
  customToolpacks: z.boolean(),
  /** #622: custom RBAC authoring (roles/policies/groups). Fail-closed. */
  customRbac: z.boolean(),
  /** #644: advanced (SQL) curated-view row filters. Fail-closed. */
  advancedViewFilters: z.boolean(),
  /** #1177: extra models per role on the platform's account. */
  allowedModels: AllowedModelsSchema,
  /** #1177: whether orgs may run models on their own provider accounts
   *  (enforced by #1181). Fail-closed. */
  byoModelCredentials: z.boolean(),
});
export type TierEntitlements = z.infer<typeof TierEntitlementsSchema>;

/**
 * The assembled tier policy handed to consumers. Allocations are keyed by the
 * three cost classes (`free | metered | expensive`, the `CostHintSchema`
 * vocabulary).
 */
export const TierPolicySchema = z.object({
  tier: z.string(), // the slug that resolved
  period: TierPeriodSchema,
  allocations: z.object({
    free: AllocationSchema,
    metered: AllocationSchema,
    expensive: AllocationSchema,
  }),
  perToolCaps: PerToolCapsSchema.nullable(),
  overage: OverageSchema,
  /** Toolpack availability (#214). */
  entitlements: TierEntitlementsSchema,
  /** #498: un-charged agent-turn send ceiling — fixed UTC-minute/day windows,
   *  an abuse/exposure bound (never billed). Top-level, not an allocation:
   *  turns are not a cost class. null = unlimited. */
  agentTurns: z.object({
    perMin: z.number().int().nonnegative().nullable(),
    perDay: z.number().int().nonnegative().nullable(),
  }),
  /** #584: max org seats (accepted members + pending invites). null =
   *  unlimited. Carried on the resolved policy so both the billing tier card
   *  and the org usage panel can surface it from the same resolution that
   *  already handles org-scoped custom tiers. */
  maxSeats: z.number().int().min(1).nullable(),
});
export type TierPolicy = z.infer<typeof TierPolicySchema>;

/**
 * The flat `tiers` DB-row shape (hybrid). Scalar charge grid so "change a
 * charge" is a plain SQL `UPDATE`; JSONB only for the variable `perToolCaps`.
 * `null` in the grid means unlimited for that class/dimension.
 */
export const TierSchema = CoreSchema.extend({
  slug: z.string(),
  displayName: z.string(),
  periodKind: z.string(), // text column; narrowed to "monthly" on TierPolicy
  periodAnchorDay: z.number().int().min(1).max(28),
  overage: z.string(), // text column; narrowed to Overage on TierPolicy
  freeUnitsPerPeriod: z.number().int().nonnegative().nullable(),
  freeRatePerMin: z.number().int().nonnegative().nullable(),
  meteredUnitsPerPeriod: z.number().int().nonnegative().nullable(),
  meteredRatePerMin: z.number().int().nonnegative().nullable(),
  expensiveUnitsPerPeriod: z.number().int().nonnegative().nullable(),
  expensiveRatePerMin: z.number().int().nonnegative().nullable(),
  /** #498: un-charged agent-turn ceiling (fixed UTC windows). null =
   *  unlimited (enterprise + org-scoped custom tiers). */
  agentTurnsPerMin: z.number().int().nonnegative().nullable(),
  agentTurnsPerDay: z.number().int().nonnegative().nullable(),
  perToolCaps: PerToolCapsSchema.nullable(),
  /** Stripe price mapped to this tier (#176). Null = not purchasable
   *  (standard, bespoke). */
  stripePriceId: z.string().nullable(),
  /** Listed in the self-serve plan list (#176). Custom/enterprise rows are
   *  false. */
  selectable: z.boolean(),
  /** Built-in toolpack slugs available on this tier (#214). Explicit
   *  allowlist — absent = unavailable; intersected with the registry at
   *  build time. */
  builtinToolpacks: z.array(z.string()),
  /** Whether orgs on this tier may register/use custom (webhook)
   *  toolpacks (#214). */
  customToolpacks: z.boolean(),
  /** Whether orgs on this tier may author custom RBAC (roles/policies/groups)
   *  (#622). Fail-closed default false. DB column `custom_rbac`. */
  customRbac: z.boolean(),
  /** #644: advanced (SQL) curated-view row filters entitlement. */
  advancedViewFilters: z.boolean(),
  /** #1177: extra models per role on the platform's account. jsonb column
   *  `allowed_models`, fail-closed default `{}` (defaults only). */
  allowedModels: AllowedModelsSchema,
  /** #1177: own provider accounts entitlement (#1181 enforces). DB column
   *  `byo_model_credentials`, fail-closed default false. */
  byoModelCredentials: z.boolean(),
  /** Card call-to-action (#241). `text` column, CHECK-constrained to the
   *  {@link TierCtaSchema} set; narrowed to the enum on the billing contract
   *  (kept `string` here so the dual-schema `IsAssignable` guard holds — the
   *  DB column is `text`, like `overage`/`periodKind`). */
  cta: z.string(),
  /** #311: served to anonymous visitors by `GET /api/public/site-config`.
   *  Fail-closed default false; a public tier can never be org-scoped
   *  (`tiers_public_org_check`). DB column `is_public`. */
  public: z.boolean(),
  /** #311: marketing pricing-card order, ascending. */
  displayOrder: z.number().int(),
  /** Operator-authored plan blurb (#241). Null = no blurb. Deliberately
   *  excluded from `tier apply` convergence so an apply never clobbers copy. */
  description: z.string().nullable(),
  /** Per-client custom-tier scoping (#241): the org this tier is visible to.
   *  Null = public (all orgs). Set = private to that one org. */
  visibleToOrganizationId: z.string().nullable(),
  /** Max org seats (accepted members + pending invites) on this tier (#584).
   *  Null = unlimited (enterprise/custom), mirroring the allocation grid. DB
   *  column `max_seats`, CHECK `max_seats IS NULL OR max_seats >= 1`. */
  maxSeats: z.number().int().min(1).nullable(),
});
export type Tier = z.infer<typeof TierSchema>;

export class TierModel extends CoreModel<Tier> {
  get schema() {
    return TierSchema;
  }

  parse(): Tier {
    return this.schema.parse(this._model);
  }

  validate(): z.ZodSafeParseResult<Tier> {
    return this.schema.safeParse(this._model);
  }
}

export class TierModelFactory extends ModelFactory<Tier, TierModel> {
  create(createdBy: string): TierModel {
    const baseModel = this._coreModelFactory.create(createdBy);
    return new TierModel(baseModel.toJSON());
  }
}
