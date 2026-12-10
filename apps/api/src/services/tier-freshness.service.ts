/**
 * Tier freshness probe (#1252).
 *
 * Each API instance caches tier policies (`TierService`, 60 s) and the public
 * site config (`SiteConfigService`, 60 s) in process. A tier write from
 * `portalops`, `psql` or the seed happens outside the API, so nothing tells
 * the instance to drop them. Every {@link TIER_FRESHNESS_INTERVAL_MS} this
 * reads a fingerprint of the `tiers` table and, when it has changed, clears
 * both caches: a write reaches every instance within one interval.
 *
 * Never on a request path. A failed read clears nothing and the caches
 * expire at their own TTL, which is the behaviour without this probe.
 */

import { DbService } from "./db.service.js";
import { SiteConfigService } from "./site-config.service.js";
import { TierService } from "./tier.service.js";
import { createLogger } from "../utils/logger.util.js";

const logger = createLogger({ module: "tier-freshness" });

export const TIER_FRESHNESS_INTERVAL_MS = 5_000;
export const TIER_FRESHNESS_STATEMENT_TIMEOUT_MS = 2_000;

/** No baseline read yet (distinct from a `null` fingerprint: no rows). */
const UNSET = Symbol("unset");

export class TierFreshnessService {
  private static baseline: string | null | typeof UNSET = UNSET;
  private static failing = false;
  private static inFlight = false;
  private static timer: NodeJS.Timeout | null = null;

  /**
   * Read the fingerprint; on a change since the last probe, clear the tier
   * caches. Resolves `true` when it cleared. Never throws.
   */
  static async probe(): Promise<boolean> {
    // A slow read (a busy pool) skips the next tick rather than stacking.
    if (TierFreshnessService.inFlight) return false;
    TierFreshnessService.inFlight = true;
    try {
      const fingerprint = await DbService.repository.tiers.changeFingerprint({
        statementTimeoutMs: TIER_FRESHNESS_STATEMENT_TIMEOUT_MS,
      });
      if (TierFreshnessService.failing) {
        TierFreshnessService.failing = false;
        logger.info({}, "Tier freshness probe recovered");
      }
      const previous = TierFreshnessService.baseline;
      TierFreshnessService.baseline = fingerprint;
      if (previous === UNSET || previous === fingerprint) return false;
      TierService.invalidate();
      SiteConfigService.clearCache();
      logger.info({}, "Tier change detected; tier caches cleared");
      return true;
    } catch (err) {
      if (!TierFreshnessService.failing) {
        TierFreshnessService.failing = true;
        logger.warn(
          { err },
          "Tier freshness probe failed; caches fall back to their TTL"
        );
      }
      return false;
    } finally {
      TierFreshnessService.inFlight = false;
    }
  }

  /** One probe now, then every `intervalMs` (unref'd). Idempotent. */
  static start(intervalMs: number = TIER_FRESHNESS_INTERVAL_MS): void {
    if (TierFreshnessService.timer) return;
    void TierFreshnessService.probe();
    TierFreshnessService.timer = setInterval(() => {
      void TierFreshnessService.probe();
    }, intervalMs);
    TierFreshnessService.timer.unref();
  }

  /** Stop the timer (shutdown and tests). */
  static stop(): void {
    if (TierFreshnessService.timer) {
      clearInterval(TierFreshnessService.timer);
      TierFreshnessService.timer = null;
    }
  }

  /** Test seam: forget the baseline and any failure streak. */
  static resetForTests(): void {
    TierFreshnessService.stop();
    TierFreshnessService.baseline = UNSET;
    TierFreshnessService.failing = false;
    TierFreshnessService.inFlight = false;
  }
}
