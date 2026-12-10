/**
 * TierService — resolves an organization's subscription tier into a
 * {@link TierPolicy} (#172).
 *
 * Definitions live in the DB (`tiers` table), so `resolveTier` is a read.
 * The cost gate (#169) will call it on every tool call, so it is backed by a
 * short in-process TTL cache. An unknown/blank slug falls back to the default
 * tier and never throws — it runs inside the gate prelude on the hot path.
 */

import { AllowedModelsSchema } from "@portalai/core/models";
import type { AllowedModels, TierPolicy } from "@portalai/core/models";
import {
  AI_MODEL_ROLES,
  ALWAYS_ENTITLED_PACKS,
} from "@portalai/core/registries";

import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { createLogger } from "../utils/logger.util.js";
import type { TierSelect } from "../db/schema/zod.js";

const logger = createLogger({ module: "tier-service" });

const CACHE_TTL_MS = 60_000;

interface CacheEntry {
  policy: TierPolicy;
  expires: number;
}

export class TierService {
  static readonly DEFAULT_TIER = "standard";
  private static cache = new Map<string, CacheEntry>();
  /** Bumped by every invalidate (#1252 review): a load that began before a
   *  clear must not be stored after it, or it'd outlive the clear by a TTL. */
  private static generation = 0;

  /** Assemble the nested {@link TierPolicy} from a flat `tiers` row. */
  static tierPolicyFromRow(row: TierSelect): TierPolicy {
    return {
      tier: row.slug,
      period: { kind: "monthly", anchorDay: row.periodAnchorDay },
      allocations: {
        free: {
          unitsPerPeriod: row.freeUnitsPerPeriod,
          ratePerMin: row.freeRatePerMin,
        },
        metered: {
          unitsPerPeriod: row.meteredUnitsPerPeriod,
          ratePerMin: row.meteredRatePerMin,
        },
        expensive: {
          unitsPerPeriod: row.expensiveUnitsPerPeriod,
          ratePerMin: row.expensiveRatePerMin,
        },
      },
      // #498: un-charged send ceiling — fixed UTC windows, never billed.
      agentTurns: {
        perMin: row.agentTurnsPerMin,
        perDay: row.agentTurnsPerDay,
      },
      perToolCaps: row.perToolCaps ?? null,
      // CHECK-constrained at the DB to the valid set.
      overage: row.overage as TierPolicy["overage"],
      // #214: toolpack availability from the row; the tool builder
      // intersects the allowlist with the registry at build time. #1050:
      // plus the always-entitled packs, whatever the stored list says, since
      // a custom tier freezes its list when it's created.
      entitlements: {
        builtinToolpacks: [
          ...new Set([...row.builtinToolpacks, ...ALWAYS_ENTITLED_PACKS]),
        ],
        customToolpacks: row.customToolpacks,
        customRbac: row.customRbac,
        advancedViewFilters: row.advancedViewFilters,
        // #1177: a malformed stored map fails closed to defaults only.
        allowedModels: TierService.allowedModelsFromRow(row),
        byoModelCredentials: row.byoModelCredentials,
      },
      maxSeats: row.maxSeats,
    };
  }

  /** The row's `allowedModels`, kept per role: a role key this release
   *  doesn't know, or a malformed list, is dropped with a warn while the
   *  other roles keep their models. A value that isn't an object maps to
   *  `{}` (each role's default only). Rows are data: a bad value must not
   *  cost the org its tier, nor grant it anything. */
  private static allowedModelsFromRow(row: TierSelect): AllowedModels {
    const raw: unknown = row.allowedModels;
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
      logger.warn(
        { slug: row.slug },
        "Tier allowedModels is malformed; allowing each role's default only"
      );
      return {};
    }
    const result: AllowedModels = {};
    const dropped: string[] = [];
    const roles: readonly string[] = AI_MODEL_ROLES;
    for (const [key, value] of Object.entries(raw)) {
      // Checked by name: the schema accepts a "__proto__" key as `{}`.
      if (!roles.includes(key)) {
        dropped.push(key);
        continue;
      }
      const parsed = AllowedModelsSchema.safeParse({ [key]: value });
      if (parsed.success) Object.assign(result, parsed.data);
      else dropped.push(key);
    }
    if (dropped.length > 0) {
      logger.warn(
        { slug: row.slug, roles: dropped },
        "Tier allowedModels has entries this release can't read; ignoring them"
      );
    }
    return result;
  }

  /**
   * Resolve an org's tier policy. Cached for {@link CACHE_TTL_MS}. Unknown or
   * blank slug → the default tier, logged, never thrown. Only throws if even
   * the default tier is unseeded (a 500-class invariant violation).
   */
  static async resolveTier(
    org: { tier: string },
    now: number = Date.now()
  ): Promise<TierPolicy> {
    const slug = org.tier || TierService.DEFAULT_TIER;

    const hit = TierService.cache.get(slug);
    if (hit && hit.expires > now) return hit.policy;

    const generation = TierService.generation;
    let row = await DbService.repository.tiers.findBySlug(slug);
    if (!row) {
      logger.warn({ slug }, "Unknown tier slug; falling back to default tier");
      if (slug !== TierService.DEFAULT_TIER) {
        row = await DbService.repository.tiers.findBySlug(
          TierService.DEFAULT_TIER
        );
      }
      if (!row) {
        throw new ApiError(
          500,
          ApiCode.TIER_DEFAULT_MISSING,
          "Default subscription tier is not seeded"
        );
      }
    }

    const policy = TierService.tierPolicyFromRow(row);
    if (generation === TierService.generation) {
      TierService.cache.set(slug, { policy, expires: now + CACHE_TTL_MS });
    }
    return policy;
  }

  /**
   * The `"YYYY-MM"` id of the billing period containing `at`, in UTC. The
   * period starts on the effective anchor day; a date before the anchor
   * belongs to the previous month's period.
   *
   * `anchorDayOverride` is the org's `billingAnchorDay` (#176 Q5) — set by
   * the Stripe webhook to the subscription's billing-cycle anchor.
   * Null/undefined falls back to the tier's `period.anchorDay` (the
   * calendar-month default); the slug-keyed policy cache stays
   * override-free.
   */
  static periodIdFor(
    period: TierPolicy["period"],
    at: Date,
    anchorDayOverride?: number | null
  ): string {
    const anchorDay = anchorDayOverride ?? period.anchorDay;
    let year = at.getUTCFullYear();
    let month = at.getUTCMonth(); // 0-based
    if (at.getUTCDate() < anchorDay) {
      month -= 1;
      if (month < 0) {
        month = 11;
        year -= 1;
      }
    }
    return `${year}-${String(month + 1).padStart(2, "0")}`;
  }

  /** Drop cached policies (a specific slug, or all). Call after a tier write. */
  static invalidate(slug?: string): void {
    TierService.generation += 1;
    if (slug) TierService.cache.delete(slug);
    else TierService.cache.clear();
  }
}
