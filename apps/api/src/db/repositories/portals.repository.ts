/**
 * Repository for the `portals` table.
 *
 * Extends the generic {@link Repository} with station-scoped and
 * org-scoped portal lookups.
 */

import {
  and,
  eq,
  getTableColumns,
  inArray,
  isNull,
  sql,
  type SQL,
} from "drizzle-orm";

import { portals, stations } from "../schema/index.js";
import { db } from "../client.js";
import {
  Repository,
  type DbClient,
  type ListOptions,
} from "./base.repository.js";
import type { PortalSelect, PortalInsert } from "../schema/zod.js";

/** #1080: station ids per grouped activity read. */
const LAST_ACTIVITY_CHUNK = 1000;

export class PortalsRepository extends Repository<
  typeof portals,
  PortalSelect,
  PortalInsert
> {
  constructor() {
    super(portals);
  }

  // ── Override: include support ──────────────────────────────────

  override async findMany(
    where?: SQL,
    opts: ListOptions = {},
    client: DbClient = db
  ): Promise<PortalSelect[]> {
    if (opts.include?.includes("station")) {
      return this.findManyWithStation(
        where,
        opts,
        client
      ) as unknown as PortalSelect[];
    }
    return super.findMany(where, opts, client);
  }

  // ── Join queries ─────────────────────────────────────────────

  /**
   * Return portals with their associated station name attached.
   * Uses a LEFT JOIN so portals are returned even if the station is missing.
   */
  private async findManyWithStation(
    where: SQL | undefined,
    opts: ListOptions = {},
    client: DbClient = db
  ): Promise<(PortalSelect & { stationName: string | null })[]> {
    const conditions = this.withSoftDelete(where, opts.includeDeleted);

    let query = (client as typeof db)
      .select({
        portal: getTableColumns(portals),
        stationName: stations.name,
      })
      .from(portals)
      .leftJoin(stations, eq(portals.stationId, stations.id))
      .where(conditions)
      .$dynamic();

    // #1142: the base ordering (NULLS LAST on a nullable column, then id),
    // so include=station never changes a list's order.
    if (opts.orderBy) query = query.orderBy(...this.orderClauses(opts.orderBy));
    if (opts.limit !== undefined) query = query.limit(opts.limit);
    if (opts.offset !== undefined) query = query.offset(opts.offset);

    const rows = await query;

    return rows.map((row) => ({
      ...row.portal,
      stationName: row.stationName,
    }));
  }

  // ── Custom queries ───────────────────────────────────────────

  /** Return non-deleted portals for a station. */
  async findByStation(
    stationId: string,
    opts: ListOptions = {},
    client: DbClient = db
  ): Promise<PortalSelect[]> {
    return this.findMany(eq(portals.stationId, stationId), opts, client);
  }

  /** Return the most recent portals for an organization, ordered by lastOpened desc. */
  async findRecentByOrg(
    organizationId: string,
    limit: number = 10,
    client: DbClient = db
  ): Promise<PortalSelect[]> {
    return this.findMany(
      eq(portals.organizationId, organizationId),
      { limit, orderBy: { column: this.cols.lastOpened, direction: "desc" } },
      client
    );
  }

  /**
   * #1080: each station's latest activity among one user's live portals in an
   * org: MAX(COALESCE(last_opened, created)), in one grouped read. Stations
   * with none are absent from the map. Served by
   * `portals_org_creator_station_idx`.
   */
  async lastActivityByStation(
    organizationId: string,
    userId: string,
    stationIds: string[],
    client: DbClient = db
  ): Promise<Map<string, number>> {
    const result = new Map<string, number>();
    if (stationIds.length === 0) return result;
    const latest =
      sql<number>`MAX(COALESCE(${portals.lastOpened}, ${portals.created}))`.mapWith(
        Number
      );
    // A list page passes at most 100 ids; chunk anyway so a larger caller
    // can't build an unbounded IN list.
    for (let i = 0; i < stationIds.length; i += LAST_ACTIVITY_CHUNK) {
      const chunk = stationIds.slice(i, i + LAST_ACTIVITY_CHUNK);
      const rows = await (client as typeof db)
        .select({ stationId: portals.stationId, latest })
        .from(portals)
        .where(
          and(
            eq(portals.organizationId, organizationId),
            eq(portals.createdBy, userId),
            inArray(portals.stationId, chunk),
            isNull(portals.deleted)
          )
        )
        .groupBy(portals.stationId);
      for (const row of rows) result.set(row.stationId, row.latest);
    }
    return result;
  }
}

/** Singleton instance. */
export const portalsRepo = new PortalsRepository();
