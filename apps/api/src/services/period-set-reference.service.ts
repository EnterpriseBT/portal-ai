/**
 * The period-set reference registry (#1350): what uses each stored set, so
 * a set in use can't be deleted out from under it.
 *
 * #1370's period functions register the sets a pin or curated view's SQL
 * names when it's saved, and #1351's as-of reads will do the same, through
 * `replaceForReferrer`. A delete reads the registry through `referrersOf`
 * in the same locked transaction, naming the referrers the caller can read
 * and only counting the rest.
 */

import { and, eq, inArray } from "drizzle-orm";

import type {
  PeriodSetInUseDetails,
  PeriodSetReferrerType,
} from "@portalai/core/contracts";
import { RESERVED_PERIOD_SET_KEYS } from "@portalai/core/models";

import type { DbClient } from "../db/repositories/base.repository.js";
import { db } from "../db/client.js";
import { curatedViews, periodSets, portalResults } from "../db/schema/index.js";
import { DbService } from "./db.service.js";
import { ObjectAccessService, type OwnedRow } from "./object-access.service.js";
import type { PermissionSet } from "./permission-set.js";
import { lockPeriodSets } from "../utils/period-set-lock.util.js";
import { unknownPeriodSetError } from "./portal-sql-parse.util.js";

const repos = () => DbService.repository;

const isReserved = (key: string) =>
  (RESERVED_PERIOD_SET_KEYS as readonly string[]).includes(key);

export class PeriodSetReferenceService {
  /**
   * Records that a referrer uses exactly the sets named by `setKeys`,
   * replacing what it used before. Built-in keys aren't stored, so they're
   * accepted and not recorded; any other key the org doesn't have comes
   * back in `unknownKeys` for the caller to refuse. Runs on the caller's
   * transaction, under the org's period-set lock, so it can't race a delete.
   */
  static async replaceForReferrer(
    organizationId: string,
    referrerType: PeriodSetReferrerType,
    referrerId: string,
    setKeys: string[],
    tx: DbClient
  ): Promise<{ unknownKeys: string[] }> {
    await lockPeriodSets(organizationId, tx);
    const keys = [...new Set(setKeys)].filter((k) => !isReserved(k));
    const rows =
      keys.length === 0
        ? []
        : await (tx as typeof db)
            .select({ id: periodSets.id, key: periodSets.key })
            .from(periodSets)
            .where(
              and(
                eq(periodSets.organizationId, organizationId),
                inArray(periodSets.key, keys)
              )
            );
    const found = new Set(rows.map((r) => r.key));
    await repos().periodSetReferences.replaceForReferrer(
      organizationId,
      referrerType,
      referrerId,
      rows.map((r) => r.id),
      tx
    );
    return { unknownKeys: keys.filter((k) => !found.has(k)) };
  }

  /**
   * #1370: registers the period sets a pin's or curated view's SQL names
   * (`collectPeriodSetKeys`), in the write's transaction. A key the org
   * doesn't have refuses the write (400 `unknown_period_set`, naming the
   * keys it does have), so the caller's transaction rolls back with it.
   */
  static async registerSql(
    organizationId: string,
    referrerType: "pin" | "curated_view",
    referrerId: string,
    setKeys: string[],
    tx: DbClient
  ): Promise<void> {
    const { unknownKeys } = await this.replaceForReferrer(
      organizationId,
      referrerType,
      referrerId,
      setKeys,
      tx
    );
    if (unknownKeys.length === 0) return;
    const stored = await (tx as typeof db)
      .select({ key: periodSets.key })
      .from(periodSets)
      .where(eq(periodSets.organizationId, organizationId));
    throw unknownPeriodSetError(unknownKeys, [
      ...RESERVED_PERIOD_SET_KEYS,
      ...stored.map((r) => r.key),
    ]);
  }

  /** Forgets everything a referrer used (it was deleted). */
  static async removeForReferrer(
    organizationId: string,
    referrerType: PeriodSetReferrerType,
    referrerId: string,
    tx: DbClient
  ): Promise<void> {
    await lockPeriodSets(organizationId, tx);
    await repos().periodSetReferences.removeForReferrer(
      referrerType,
      referrerId,
      tx
    );
  }

  /**
   * What uses a set, as a delete refusal reports it: referrers `set` can
   * read are named, the rest counted. A referrer that no longer exists
   * doesn't hold the set.
   */
  static async referrersOf(
    organizationId: string,
    periodSetId: string,
    set: PermissionSet,
    tx: DbClient
  ): Promise<PeriodSetInUseDetails> {
    const refs = await repos().periodSetReferences.findBySet(periodSetId, tx);
    const idsOf = (type: PeriodSetReferrerType) =>
      refs.filter((r) => r.referrerType === type).map((r) => r.referrerId);

    const pinIds = idsOf("pin");
    const viewIds = idsOf("curated_view");
    const setIds = idsOf("period_set");
    const [pins, views, sets] = await Promise.all([
      pinIds.length
        ? repos().portalResults.findMany(
            inArray(portalResults.id, pinIds),
            {},
            tx
          )
        : [],
      viewIds.length
        ? repos().curatedViews.findMany(
            inArray(curatedViews.id, viewIds),
            {},
            tx
          )
        : [],
      setIds.length
        ? repos().periodSets.findMany(inArray(periodSets.id, setIds), {}, tx)
        : [],
    ]);

    const details: PeriodSetInUseDetails = { referrers: [], hiddenCount: 0 };
    const add = (
      type: PeriodSetReferrerType,
      rows: Array<OwnedRow & { name: string }>,
      permissionType: "pin" | "curated_view" | null
    ) => {
      for (const row of rows) {
        if (row.organizationId !== organizationId) continue;
        if (
          permissionType &&
          !ObjectAccessService.readableInOrg(
            set,
            organizationId,
            permissionType,
            row
          )
        ) {
          details.hiddenCount += 1;
          continue;
        }
        details.referrers.push({ type, id: row.id, name: row.name });
      }
    };
    add("pin", pins, "pin");
    add(
      "curated_view",
      views.map((v) => ({ ...v, name: v.label })),
      "curated_view"
    );
    // Period sets are readable by every member, so they're always named.
    add("period_set", sets, null);
    return details;
  }
}
