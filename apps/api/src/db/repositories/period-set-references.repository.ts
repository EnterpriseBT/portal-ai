/**
 * Repository for `period_set_references` (#1350): which pins and views (and,
 * later, other objects) use each period set. The `RESTRICT` foreign key
 * stops a referenced set's row being deleted even if a check is missed.
 */

import { and, asc, count, eq } from "drizzle-orm";

import type { PeriodSetReferrerType } from "@portalai/core/contracts";

import { periodSetReferences } from "../schema/index.js";
import type { PeriodSetReferenceSelect } from "../schema/zod.js";
import { db } from "../client.js";
import type { DbClient } from "./base.repository.js";

export class PeriodSetReferencesRepository {
  /** Replaces everything one referrer uses with `periodSetIds`. */
  async replaceForReferrer(
    organizationId: string,
    referrerType: PeriodSetReferrerType,
    referrerId: string,
    periodSetIds: string[],
    client: DbClient = db
  ): Promise<void> {
    const c = client as typeof db;
    await this.removeForReferrer(referrerType, referrerId, c);
    const unique = [...new Set(periodSetIds)];
    if (unique.length === 0) return;
    const now = Date.now();
    await c.insert(periodSetReferences).values(
      unique.map((periodSetId) => ({
        periodSetId,
        organizationId,
        referrerType,
        referrerId,
        created: now,
      }))
    );
  }

  async removeForReferrer(
    referrerType: PeriodSetReferrerType,
    referrerId: string,
    client: DbClient = db
  ): Promise<void> {
    await (client as typeof db)
      .delete(periodSetReferences)
      .where(
        and(
          eq(periodSetReferences.referrerType, referrerType),
          eq(periodSetReferences.referrerId, referrerId)
        )
      );
  }

  /** Drops every reference to a set: on its delete, once none holds it. */
  async removeForSet(periodSetId: string, client: DbClient = db) {
    await (client as typeof db)
      .delete(periodSetReferences)
      .where(eq(periodSetReferences.periodSetId, periodSetId));
  }

  /** What uses a set, oldest first. */
  async findBySet(
    periodSetId: string,
    client: DbClient = db
  ): Promise<PeriodSetReferenceSelect[]> {
    return (client as typeof db)
      .select()
      .from(periodSetReferences)
      .where(eq(periodSetReferences.periodSetId, periodSetId))
      .orderBy(
        asc(periodSetReferences.created),
        asc(periodSetReferences.referrerType),
        asc(periodSetReferences.referrerId)
      );
  }

  async countBySet(
    periodSetId: string,
    client: DbClient = db
  ): Promise<number> {
    const [row] = await (client as typeof db)
      .select({ n: count() })
      .from(periodSetReferences)
      .where(eq(periodSetReferences.periodSetId, periodSetId));
    return Number(row?.n ?? 0);
  }
}

export const periodSetReferencesRepo = new PeriodSetReferencesRepository();
