/**
 * Repository for the `portal_results` table.
 *
 * Extends the generic {@link Repository} with station-scoped lookups
 * for saved/pinned analytics results.
 */

import { and, eq, getTableColumns, inArray, type SQL } from "drizzle-orm";

import {
  connectorEntities,
  curatedViews,
  portalResults,
  portals,
} from "../schema/index.js";
import { db } from "../client.js";
import {
  Repository,
  type DbClient,
  type ListOptions,
} from "./base.repository.js";
import type { PortalResultSelect, PortalResultInsert } from "../schema/zod.js";

/** #1389: what a pin was made from, as `include=source` names it. Every
 *  reader of the pin sees the name: it carries no record data. */
export interface PinSourceDescription {
  sourceKind: "station" | "curated_view" | "connector_entity";
  sourceName: string | null;
  sourceDeleted: boolean;
}

/** A pin list's options: `portalVisibility` is the caller's `portal` read
 *  predicate, applied to the `include=portal` join (#694). */
export interface PortalResultListOptions extends ListOptions {
  portalVisibility?: SQL;
}

export class PortalResultsRepository extends Repository<
  typeof portalResults,
  PortalResultSelect,
  PortalResultInsert
> {
  constructor() {
    super(portalResults);
  }

  // ── Override: include support ──────────────────────────────────

  override async findMany(
    where?: SQL,
    opts: PortalResultListOptions = {},
    client: DbClient = db
  ): Promise<PortalResultSelect[]> {
    const rows = opts.include?.includes("portal")
      ? ((await this.findManyWithPortal(
          where,
          opts,
          client
        )) as unknown as PortalResultSelect[])
      : await super.findMany(where, opts, client);
    if (!opts.include?.includes("source")) return rows;
    return (await this.withSources(rows, client)) as PortalResultSelect[];
  }

  /**
   * #1389: each pin with its source described: a station (a portal result),
   * or the view or entity it was made from, by label, deleted or not.
   * Batch-loaded, one query per kind, deleted rows included.
   */
  async withSources<
    T extends Pick<
      PortalResultSelect,
      "curatedViewId" | "connectorEntityId" | "organizationId"
    >,
  >(
    rows: T[],
    client: DbClient = db
  ): Promise<Array<T & PinSourceDescription>> {
    const viewIds = [
      ...new Set(
        rows.flatMap((r) => (r.curatedViewId ? [r.curatedViewId] : []))
      ),
    ];
    const entityIds = [
      ...new Set(
        rows.flatMap((r) => (r.connectorEntityId ? [r.connectorEntityId] : []))
      ),
    ];
    const pick = {
      id: curatedViews.id,
      organizationId: curatedViews.organizationId,
      label: curatedViews.label,
      deleted: curatedViews.deleted,
    };
    const [views, entities] = await Promise.all([
      viewIds.length
        ? (client as typeof db)
            .select(pick)
            .from(curatedViews)
            .where(inArray(curatedViews.id, viewIds))
        : Promise.resolve([]),
      entityIds.length
        ? (client as typeof db)
            .select({
              id: connectorEntities.id,
              organizationId: connectorEntities.organizationId,
              label: connectorEntities.label,
              deleted: connectorEntities.deleted,
            })
            .from(connectorEntities)
            .where(inArray(connectorEntities.id, entityIds))
        : Promise.resolve([]),
    ]);
    const byId = new Map(
      [...views, ...entities].map((r) => [r.id, r] as const)
    );
    return rows.map((row) => {
      const id = row.curatedViewId ?? row.connectorEntityId;
      if (!id) {
        return {
          ...row,
          sourceKind: "station" as const,
          sourceName: null,
          sourceDeleted: false,
        };
      }
      const found = byId.get(id);
      // Org-scoped by the pin's own org; the FK makes another org's id
      // unreachable, but a name never crosses orgs.
      const same = found && found.organizationId === row.organizationId;
      return {
        ...row,
        sourceKind: row.curatedViewId
          ? ("curated_view" as const)
          : ("connector_entity" as const),
        sourceName: same ? found.label : null,
        sourceDeleted: !same || found.deleted !== null,
      };
    });
  }

  // ── Join queries ─────────────────────────────────────────────

  /**
   * Return portal results with their source portal name attached.
   * Uses a LEFT JOIN so results are returned even if the portal is missing,
   * unreadable to the caller (`opts.portalVisibility`), or portalId is null.
   */
  private async findManyWithPortal(
    where: SQL | undefined,
    opts: PortalResultListOptions = {},
    client: DbClient = db
  ): Promise<(PortalResultSelect & { portalName: string | null })[]> {
    const conditions = this.withSoftDelete(where, opts.includeDeleted);

    let query = (client as typeof db)
      .select({
        result: getTableColumns(portalResults),
        portalName: portals.name,
      })
      .from(portalResults)
      // #694: a pin can be shared with someone who can't read its source
      // portal; the predicate in the ON clause leaves `portalName` null then.
      .leftJoin(
        portals,
        and(eq(portalResults.portalId, portals.id), opts.portalVisibility)
      )
      .where(conditions)
      .$dynamic();

    // #1142: the base ordering (NULLS LAST on a nullable column, then id).
    if (opts.orderBy) query = query.orderBy(...this.orderClauses(opts.orderBy));
    if (opts.limit !== undefined) query = query.limit(opts.limit);
    if (opts.offset !== undefined) query = query.offset(opts.offset);

    const rows = await query;

    return rows.map((row) => ({
      ...row.result,
      portalName: row.portalName,
    }));
  }

  // ── Custom queries ───────────────────────────────────────────

  /** Return non-deleted results for a station. */
  async findByStation(
    stationId: string,
    opts: ListOptions = {},
    client: DbClient = db
  ): Promise<PortalResultSelect[]> {
    return this.findMany(eq(portalResults.stationId, stationId), opts, client);
  }
}

/** Singleton instance. */
export const portalResultsRepo = new PortalResultsRepository();
