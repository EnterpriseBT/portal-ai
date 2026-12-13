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
/** The whole read, pool wait included; a little over the statement cap. */
const READ_DEADLINE_MS = TIER_FRESHNESS_STATEMENT_TIMEOUT_MS + 500;

/** No baseline read yet (distinct from a `null` fingerprint: no rows). */
const UNSET = Symbol("unset");

export class TierFreshnessService {
  private static baseline: string | null | typeof UNSET = UNSET;
  private static failing = false;
  /** The fingerprint read in progress, settled either way. */
  private static running: Promise<void> | null = null;
  private static timer: NodeJS.Timeout | null = null;

  /**
   * Read the fingerprint; on a change since the last probe, clear the tier
   * caches. The first successful probe clears too, dropping anything cached
   * before there was a baseline. Resolves `true` when a change was found.
   * Never throws.
   */
  static async probe(): Promise<boolean> {
    // A read still waiting (a busy pool) skips this tick rather than
    // stacking a second one behind it.
    if (TierFreshnessService.running) return false;
    const read = DbService.repository.tiers.changeFingerprint({
      statementTimeoutMs: TIER_FRESHNESS_STATEMENT_TIMEOUT_MS,
    });
    TierFreshnessService.running = read
      .then(
        () => undefined,
        () => undefined
      )
      .finally(() => {
        TierFreshnessService.running = null;
      });

    // statement_timeout bounds the query once it runs, not the wait for a
    // pool connection, so bound the whole read here as well.
    let deadline: NodeJS.Timeout | undefined;
    const timedOut = new Promise<never>((_, reject) => {
      deadline = setTimeout(
        () =>
          reject(
            new Error(
              `tier fingerprint read took over ${READ_DEADLINE_MS} ms (pool busy?)`
            )
          ),
        READ_DEADLINE_MS
      );
    });

    let fingerprint: string | null;
    try {
      fingerprint = await Promise.race([read, timedOut]);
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
      clearTimeout(deadline);
    }

    if (TierFreshnessService.failing) {
      TierFreshnessService.failing = false;
      logger.info({}, "Tier freshness probe recovered");
    }
    const previous = TierFreshnessService.baseline;
    TierFreshnessService.baseline = fingerprint;
    if (previous === fingerprint) return false;
    TierService.invalidate();
    SiteConfigService.clearCache();
    if (previous === UNSET) return false; // the baseline: not a change
    logger.info({}, "Tier change detected; tier caches cleared");
    return true;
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

  /** Stop the timer; resolves once any probe in progress has finished, so
   *  shutdown can close the pool after it. */
  static stop(): Promise<void> {
    if (TierFreshnessService.timer) {
      clearInterval(TierFreshnessService.timer);
      TierFreshnessService.timer = null;
    }
    return TierFreshnessService.running ?? Promise.resolve();
  }

  /** Test seam: forget the baseline and any failure streak. */
  static resetForTests(): void {
    void TierFreshnessService.stop();
    TierFreshnessService.baseline = UNSET;
    TierFreshnessService.failing = false;
    TierFreshnessService.running = null;
  }
}
