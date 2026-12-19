/**
 * #1389: reading a pin of a saved view or an entity.
 *
 * Such a pin stores no query. Its base is its one source's rows, derived each
 * time it's read for whoever the pin runs as, so it follows the view's
 * current definition. A station pin (a pin of a portal result) never comes
 * here: it replays the query its agent wrote.
 */

import { eq } from "drizzle-orm";

import { pinSourceOf } from "@portalai/core/models";

import { DbService } from "./db.service.js";
import { ApiError } from "./http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import {
  PortalSqlService,
  SOURCE_VIEW_KEY,
  type SessionOptions,
  type SessionPrincipal,
  type SessionSource,
  type SourceBase,
} from "./portal-sql.service.js";
import { quoteIdent } from "./portal-sql-order.util.js";
import { curatedViews } from "../db/schema/curated-views.table.js";
import { connectorEntities } from "../db/schema/connector-entities.table.js";
import type { PortalResultSelect } from "../db/schema/zod.js";

/** The source a pin was made from was deleted. Every reader is told. */
export class SourceDeletedError extends ApiError {
  constructor() {
    super(
      422,
      ApiCode.PORTAL_RESULT_SOURCE_DELETED,
      "This pin's source was deleted."
    );
  }
}

/**
 * Whoever the pin runs as can't read its source (or the source projects no
 * column). `PinDefinerService.unavailableError` words it per reader, like a
 * lost view on a station pin.
 */
export class SourceUnreadableError extends Error {
  constructor(readonly portalResultId: string) {
    super(`pin ${portalResultId}: its source isn't readable`);
    this.name = "SourceUnreadableError";
  }
}

type SourceRow = Pick<
  PortalResultSelect,
  "id" | "organizationId" | "stationId" | "curatedViewId" | "connectorEntityId"
>;

/** What one read of a source pin runs: its SQL and the session it needs. */
export interface SourcePlan {
  sql: string;
  session: SessionOptions;
  /** The columns, in projection order, as the pin's table shows them. */
  columns: string[];
}

export class PinSourceService {
  /** The pin's source, or null for a pin of a portal result (a station). */
  static sourceOf(row: SourceRow): SessionSource | null {
    if (!row.curatedViewId && !row.connectorEntityId) return null;
    const source = pinSourceOf({
      stationId: row.stationId ?? null,
      curatedViewId: row.curatedViewId ?? null,
      connectorEntityId: row.connectorEntityId ?? null,
    });
    return source.kind === "station" ? null : source;
  }

  /** Refuse with {@link SourceDeletedError} when the source is gone. */
  static async assertLive(
    row: SourceRow,
    source: SessionSource
  ): Promise<void> {
    const [found] =
      source.kind === "curated_view"
        ? await DbService.repository.curatedViews.findMany(
            eq(curatedViews.id, source.curatedViewId),
            { includeDeleted: true, limit: 1 }
          )
        : await DbService.repository.connectorEntities.findMany(
            eq(connectorEntities.id, source.connectorEntityId),
            { includeDeleted: true, limit: 1 }
          );
    if (
      !found ||
      found.organizationId !== row.organizationId ||
      found.deleted !== null
    ) {
      throw new SourceDeletedError();
    }
  }

  /**
   * The SQL one read runs: the source's columns, each named by its field key,
   * in a stable order for paging. Throws {@link SourceUnreadableError} when
   * the principal reads none of it.
   */
  static async plan(
    row: SourceRow,
    source: SessionSource,
    principal: SessionPrincipal,
    base?: SourceBase | null
  ): Promise<SourcePlan> {
    const scope = { kind: "source" as const, source, base: base ?? null };
    const { views } = await PortalSqlService.resolveGrantedViewColumns(
      scope,
      row.organizationId,
      principal
    );
    const [entry] = views;
    if (!entry || entry.columns.length === 0) {
      throw new SourceUnreadableError(row.id);
    }
    const projections = entry.columns.map(
      (c) => `${quoteIdent(c.columnName)} AS ${quoteIdent(c.normalizedKey)}`
    );
    return {
      sql:
        `SELECT ${projections.join(", ")} FROM ${quoteIdent(SOURCE_VIEW_KEY)}` +
        ` ORDER BY "_record_id"`,
      session: { source: { source, base: base ?? null } },
      columns: entry.columns.map((c) => c.normalizedKey),
    };
  }
}
