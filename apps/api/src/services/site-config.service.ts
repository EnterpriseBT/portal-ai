/**
 * SiteConfigService (#311) — assembles the public site-config snapshot
 * served by `GET /api/public/site-config` and baked into the marketing
 * site's static HTML at build time.
 *
 * The snapshot is a PRESENTATION projection of the public tier rows
 * (`tiersRepo.findPublic`) — never a serialized `TierPolicy` (see
 * `site-config.contract.ts`). Amounts resolve from the persisted
 * `stripePriceId` via `StripeService.getPrice`, with the SPLIT rule
 * (discovery D4):
 *
 * - `stripePriceId === null` → a legitimately amountless tier; served with
 *   `price: null` (the bespoke "contact us" card).
 * - `stripePriceId` set but unresolvable → **503
 *   `SITE_CONFIG_PRICE_UNRESOLVED`** (fail closed). A Stripe outage must
 *   fail the site build, not silently republish "Pro — $X/mo" as
 *   "Pro — let's talk".
 *
 * In-process TTL snapshot cache (`priceCache` shape): bounds DB/Stripe/SSM
 * load regardless of anonymous request rate. Errors are never cached.
 */

import type { PublicSiteConfigResponse } from "@portalai/core/contracts";
import { TierCtaSchema } from "@portalai/core/models";

import { DbService } from "./db.service.js";
import { StripeService } from "./stripe.service.js";
import { TierService } from "./tier.service.js";
import { AiModelSelectionService } from "./ai-model-selection.service.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "site-config-service" });

/** 60 s — matches PRICE_CACHE_TTL_MS's posture; staleness of the published
 *  site is bounded by rebuild cadence, not by this. */
const SITE_CONFIG_CACHE_TTL_MS = 60_000;

interface SnapshotCacheEntry {
  snapshot: PublicSiteConfigResponse;
  expires: number;
}

export class SiteConfigService {
  private static cache: SnapshotCacheEntry | null = null;
  /** Bumped by every clear (#1252 review): a load that began before a clear
   *  isn't stored after it. */
  private static generation = 0;

  /**
   * The atomic snapshot: `{ tiers, generatedAt }`. Throws
   * `ApiError(503, SITE_CONFIG_PRICE_UNRESOLVED)` per the split rule;
   * every other upstream degradation is handled below this layer
   * (findPublic errors bubble as 500).
   */
  static async getSiteConfig(): Promise<PublicSiteConfigResponse> {
    const now = Date.now();
    const cached = SiteConfigService.cache;
    if (cached && cached.expires > now) {
      return cached.snapshot;
    }

    const generation = SiteConfigService.generation;
    const rows = await DbService.repository.tiers.findPublic();

    const tiers = await Promise.all(
      rows.map(async (row) => {
        let price = null;
        if (row.stripePriceId) {
          price = await StripeService.getPrice(row.stripePriceId);
          if (!price) {
            // Split rule: "has a price id but it won't resolve" is an
            // outage/misconfiguration, NOT an amountless tier.
            logger.error(
              { slug: row.slug, stripePriceId: row.stripePriceId },
              "Public tier price unresolvable; failing closed"
            );
            throw new ApiError(
              503,
              ApiCode.SITE_CONFIG_PRICE_UNRESOLVED,
              `Price for public tier '${row.slug}' could not be resolved`
            );
          }
        }
        // #1183: the plan facts come through the same policy the app
        // enforces and Billing shows, so the pricing page can't drift from it.
        const policy = TierService.tierPolicyFromRow(row);
        const { entitlements } = policy;
        return {
          slug: row.slug,
          displayName: row.displayName,
          description: row.description,
          cta: TierCtaSchema.parse(row.cta),
          displayOrder: row.displayOrder,
          credits: {
            metered: row.meteredUnitsPerPeriod,
            expensive: row.expensiveUnitsPerPeriod,
          },
          // #1050: with the always-entitled packs, whatever the row says.
          builtinToolpacks: entitlements.builtinToolpacks,
          customToolpacks: entitlements.customToolpacks,
          customRbac: entitlements.customRbac,
          advancedViewFilters: entitlements.advancedViewFilters,
          seats: policy.maxSeats,
          agentTurns: policy.agentTurns,
          models: AiModelSelectionService.tierModels(
            entitlements.allowedModels,
            now
          ).map(({ role, models }) => ({
            role,
            models: models.map(({ modelId, displayName, provider }) => ({
              modelId,
              displayName,
              provider,
            })),
          })),
          ownProviderAccounts: AiModelSelectionService.ownProviders(
            entitlements.byoModelCredentials
          ),
          price,
        };
      })
    );

    const snapshot: PublicSiteConfigResponse = {
      tiers,
      generatedAt: new Date(now).toISOString(),
    };
    if (generation === SiteConfigService.generation) {
      SiteConfigService.cache = {
        snapshot,
        expires: now + SITE_CONFIG_CACHE_TTL_MS,
      };
    }
    return snapshot;
  }

  /** Drop the snapshot. Production code relies on it: the tier freshness
   *  probe calls it when the `tiers` table changes (#1252). Tests use it too. */
  static clearCache(): void {
    SiteConfigService.generation += 1;
    SiteConfigService.cache = null;
  }
}
