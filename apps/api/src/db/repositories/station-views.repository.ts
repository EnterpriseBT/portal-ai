/**
 * Repository for the `station_views` join table (#599) — a station's data
 * attachment (curated views), replacing `station_instances`.
 */

import { and, eq, inArray, isNull, sql } from "drizzle-orm";

import {
  connectorEntities,
  curatedViews,
  stationViews,
} from "../schema/index.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type { StationViewSelect, StationViewInsert } from "../schema/zod.js";

/**
 * One total order for a station's views (#1215): the oldest attachment
 * first, then the view id, then the row id. A live (station, view) pair is
 * unique, so the first two settle it; the id keeps it total. findMany adds
 * no ORDER BY of its own, so these reads used to come back in whatever order
 * Postgres found the rows.
 */
const VIEW_ORDER = [
  stationViews.created,
  stationViews.curatedViewId,
  stationViews.id,
] as const;

export class StationViewsRepository extends Repository<
  typeof stationViews,
  StationViewSelect,
  StationViewInsert
> {
  constructor() {
    super(stationViews);
  }

  /** Non-deleted view attachments for a station, in `VIEW_ORDER`. */
  async findByStationId(
    stationId: string,
    client: DbClient = db
  ): Promise<StationViewSelect[]> {
    return (await (client as typeof db)
      .select()
      .from(stationViews)
      .where(this.withSoftDelete(eq(stationViews.stationId, stationId)))
      .orderBy(...VIEW_ORDER)) as StationViewSelect[];
  }

  /** #1036: non-deleted view attachments for many stations, in one query. */
  async findByStationIds(
    stationIds: string[],
    client: DbClient = db
  ): Promise<StationViewSelect[]> {
    if (stationIds.length === 0) return [];
    // Each station's views together, each in `VIEW_ORDER`.
    return (await (client as typeof db)
      .select()
      .from(stationViews)
      .where(this.withSoftDelete(inArray(stationViews.stationId, stationIds)))
      .orderBy(stationViews.stationId, ...VIEW_ORDER)) as StationViewSelect[];
  }

  /**
   * #827: the entities behind a station's live views, and their connectors,
   * in one query. Deleted attachments, views and entities don't count.
   */
  async findReachByStationId(
    stationId: string,
    client: DbClient = db
  ): Promise<
    Array<{ connectorEntityId: string; connectorInstanceId: string }>
  > {
    return (client as typeof db)
      .selectDistinct({
        connectorEntityId: connectorEntities.id,
        connectorInstanceId: connectorEntities.connectorInstanceId,
      })
      .from(stationViews)
      .innerJoin(curatedViews, eq(curatedViews.id, stationViews.curatedViewId))
      .innerJoin(
        connectorEntities,
        eq(connectorEntities.id, curatedViews.connectorEntityId)
      )
      .where(
        and(
          eq(stationViews.stationId, stationId),
          isNull(stationViews.deleted),
          isNull(curatedViews.deleted),
          isNull(connectorEntities.deleted)
        )
      );
  }

  /**
   * #674: insert attachments, skipping any already live. The conflict target
   * restates the partial unique index's `WHERE deleted IS NULL`, so a
   * concurrent attach of the same view is a no-op rather than a 23505.
   * Returns only the rows actually inserted.
   */
  async insertManyIgnoreConflicts(
    rows: StationViewInsert[],
    client: DbClient = db
  ): Promise<StationViewSelect[]> {
    if (rows.length === 0) return [];
    return (await (client as typeof db)
      .insert(stationViews)
      .values(rows)
      .onConflictDoNothing({
        target: [stationViews.stationId, stationViews.curatedViewId],
        where: sql`deleted IS NULL`,
      })
      .returning()) as StationViewSelect[];
  }

  /**
   * #674: soft-delete a station's live attachments to the given views.
   * #1036: returns the view ids whose link this call removed — an already
   * removed link (a concurrent detach) isn't counted.
   */
  async softDeleteByStationAndViews(
    stationId: string,
    curatedViewIds: string[],
    deletedBy: string,
    client: DbClient = db
  ): Promise<string[]> {
    if (curatedViewIds.length === 0) return [];
    const rows = await this.updateWhere(
      and(
        eq(stationViews.stationId, stationId),
        inArray(stationViews.curatedViewId, curatedViewIds)
      )!,
      { deleted: Date.now(), deletedBy },
      client
    );
    return rows.map((r) => r.curatedViewId);
  }

  /** #802: soft-delete every live attachment of the given views (the view
   *  delete cascade — every station they're attached to). */
  async softDeleteByCuratedViewIds(
    curatedViewIds: string[],
    deletedBy: string,
    client: DbClient = db
  ): Promise<number> {
    if (curatedViewIds.length === 0) return 0;
    const rows = await this.updateWhere(
      inArray(stationViews.curatedViewId, curatedViewIds),
      { deleted: Date.now(), deletedBy },
      client
    );
    return rows.length;
  }

  /** #674: soft-delete every live view attachment of a station. */
  async softDeleteByStation(
    stationId: string,
    deletedBy: string,
    client: DbClient = db,
    at: number = Date.now()
  ): Promise<number> {
    const rows = await this.updateWhere(
      eq(stationViews.stationId, stationId),
      { deleted: at, deletedBy },
      client
    );
    return rows.length;
  }
}

/** Singleton instance. */
export const stationViewsRepo = new StationViewsRepository();
