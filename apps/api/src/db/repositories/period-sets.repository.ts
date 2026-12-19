/**
 * Repository for `period_sets` (#1350): an organization's stored period
 * sets. Rows are hard-deleted (their periods cascade), so a deleted set's
 * key is free again at once.
 */

import { and, asc, count, eq, isNull, sql } from "drizzle-orm";

import { periodSets } from "../schema/index.js";
import type { PeriodSetInsert, PeriodSetSelect } from "../schema/zod.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";

export class PeriodSetsRepository extends Repository<
  typeof periodSets,
  PeriodSetSelect,
  PeriodSetInsert
> {
  constructor() {
    super(periodSets);
  }

  /** The org's live sets, by name then id. */
  async findByOrganizationId(
    organizationId: string,
    client: DbClient = db
  ): Promise<PeriodSetSelect[]> {
    return (client as typeof db)
      .select()
      .from(periodSets)
      .where(
        and(
          eq(periodSets.organizationId, organizationId),
          isNull(periodSets.deleted)
        )
      )
      .orderBy(asc(periodSets.name), asc(periodSets.id));
  }

  /** One of the org's sets by id; null when it's another org's or gone. */
  async findInOrganization(
    organizationId: string,
    id: string,
    client: DbClient = db
  ): Promise<PeriodSetSelect | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(periodSets)
      .where(
        and(
          eq(periodSets.id, id),
          eq(periodSets.organizationId, organizationId),
          isNull(periodSets.deleted)
        )
      );
    return row ?? null;
  }

  async findByKey(
    organizationId: string,
    key: string,
    client: DbClient = db
  ): Promise<PeriodSetSelect | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(periodSets)
      .where(
        and(
          eq(periodSets.organizationId, organizationId),
          eq(periodSets.key, key),
          isNull(periodSets.deleted)
        )
      );
    return row ?? null;
  }

  /** The set marked as the org's fiscal year, if any. */
  async findFiscalYear(
    organizationId: string,
    client: DbClient = db
  ): Promise<PeriodSetSelect | null> {
    const [row] = await (client as typeof db)
      .select()
      .from(periodSets)
      .where(
        and(
          eq(periodSets.organizationId, organizationId),
          eq(periodSets.isFiscalYear, true),
          isNull(periodSets.deleted)
        )
      );
    return row ?? null;
  }

  /** The org's sets that follow the fiscal year (`anchor.type = fiscal_year`). */
  async findFollowingFiscalYear(
    organizationId: string,
    client: DbClient = db
  ): Promise<PeriodSetSelect[]> {
    return (client as typeof db)
      .select()
      .from(periodSets)
      .where(
        and(
          eq(periodSets.organizationId, organizationId),
          isNull(periodSets.deleted),
          sql`${periodSets.definition} -> 'anchor' ->> 'type' = 'fiscal_year'`
        )
      )
      .orderBy(asc(periodSets.name), asc(periodSets.id));
  }

  async countByOrganization(
    organizationId: string,
    client: DbClient = db
  ): Promise<number> {
    const [row] = await (client as typeof db)
      .select({ n: count() })
      .from(periodSets)
      .where(
        and(
          eq(periodSets.organizationId, organizationId),
          isNull(periodSets.deleted)
        )
      );
    return Number(row?.n ?? 0);
  }

  /** Unmarks the org's fiscal year, so another set can take the mark. */
  async clearFiscalYear(
    organizationId: string,
    updatedBy: string,
    client: DbClient = db
  ): Promise<void> {
    await (client as typeof db)
      .update(periodSets)
      .set({ isFiscalYear: false, updated: Date.now(), updatedBy })
      .where(
        and(
          eq(periodSets.organizationId, organizationId),
          eq(periodSets.isFiscalYear, true),
          isNull(periodSets.deleted)
        )
      );
  }
}

export const periodSetsRepo = new PeriodSetsRepository();
