import { eq, and, sql, type SQL } from "drizzle-orm";

import { entityRecords } from "../db/schema/index.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { ApiError } from "./http.service.js";
import {
  wideTableStatementCache,
  type CachedStatements,
} from "./wide-table-statement.cache.js";
import { resolveColumns } from "../utils/resolve-columns.util.js";
import {
  parseFilterPayload,
  buildFilterSqlForEntity,
  isFilterError,
  ilikeContains,
} from "../utils/filter-sql.util.js";
import type { ResolvedColumn } from "../adapters/adapter.interface.js";

/** What narrows an entity's record list: the list query's own fields. */
export interface EntityRecordFilterQuery {
  search?: string;
  /** The list query's base64 filter expression. */
  filters?: string;
  isValid?: boolean;
}

/**
 * #1304: the WHERE the record list builds, shared with a bulk action's "all
 * matching" selection so the two can't match different rows. The SQL reads
 * `entity_records` and the entity's wide table aliased `"w"`, as
 * `entityRecords.findHydratedMany` / `countHydrated` join it.
 */
export class EntityRecordFilterService {
  /**
   * Build the WHERE for `connectorEntityId`'s records matching `q`. A caller
   * that already resolved the entity's columns or statements passes them.
   * Throws the list route's `400 ENTITY_RECORD_INVALID_FILTER` for a filter
   * it can't parse or apply.
   */
  static async buildWhere(
    connectorEntityId: string,
    q: EntityRecordFilterQuery,
    ctx: { columnDefs?: ResolvedColumn[]; stmt?: CachedStatements } = {}
  ): Promise<SQL> {
    const stmt =
      ctx.stmt ?? (await wideTableStatementCache.get(connectorEntityId));
    const conditions: SQL[] = [
      eq(entityRecords.connectorEntityId, connectorEntityId),
    ];

    if (q.isValid !== undefined) {
      conditions.push(eq(entityRecords.isValid, q.isValid));
    }

    if (q.search) {
      // #821: a case-insensitive **literal** substring across the entity's
      // text columns (string/enum/reference), as curated-view search does
      // (#649). Each column is matched on its own with no cast, so its
      // trigram index serves the branch; one unindexed branch (an array or
      // json cell cast to text) would scan the table anyway, so those are
      // reached through typed filters instead. `\ % _` are escaped so the
      // term matches literally. With no text column a search matches
      // nothing rather than being silently ignored.
      const search = q.search;
      const clauses = stmt.columns
        .filter((c) => c.pgType === "text")
        .map((c) =>
          ilikeContains(
            sql.raw(`"w"."${c.columnName.replace(/"/g, '""')}"`),
            search
          )
        );
      conditions.push(
        clauses.length > 0 ? sql`(${sql.join(clauses, sql` OR `)})` : sql`FALSE`
      );
    }

    // Parse + validate advanced filters; build typed-column WHERE.
    if (q.filters) {
      const columnDefs =
        ctx.columnDefs ?? (await resolveColumns(connectorEntityId));
      const parsed = parseFilterPayload(q.filters, columnDefs);
      if ("message" in parsed) {
        throw new ApiError(
          400,
          ApiCode.ENTITY_RECORD_INVALID_FILTER,
          parsed.message
        );
      }
      const built = buildFilterSqlForEntity(
        parsed.expression,
        stmt,
        parsed.columnTypes
      );
      if (isFilterError(built)) {
        throw new ApiError(
          400,
          ApiCode.ENTITY_RECORD_INVALID_FILTER,
          built.message
        );
      }
      conditions.push(built.where);
    }

    return and(...conditions)!;
  }

  /** Only search and filters read the wide table; a count without them needs no JOIN. */
  static requiresWideTable(q: EntityRecordFilterQuery): boolean {
    return Boolean(q.search || q.filters);
  }
}
