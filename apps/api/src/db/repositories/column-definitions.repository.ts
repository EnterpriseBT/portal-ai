/**
 * Repository for the `column_definitions` table.
 *
 * Extends the generic {@link Repository} with organization-scoped queries
 * and key-based upserts.
 */

import { eq, and, inArray, isNull } from "drizzle-orm";
import type { IndexColumn } from "drizzle-orm/pg-core";

import { columnDefinitions } from "../schema/index.js";
import { db } from "../client.js";
import { Repository, type DbClient } from "./base.repository.js";
import type {
  ColumnDefinitionSelect,
  ColumnDefinitionInsert,
} from "../schema/zod.js";

export class ColumnDefinitionsRepository extends Repository<
  typeof columnDefinitions,
  ColumnDefinitionSelect,
  ColumnDefinitionInsert
> {
  constructor() {
    super(columnDefinitions);
  }

  /**
   * #832: the authorization columns of live column definitions, in one query
   * (the agent permission gate's reference check).
   */
  async findAuthRows(
    ids: string[],
    client: DbClient = db
  ): Promise<Array<{ id: string; organizationId: string; createdBy: string }>> {
    if (ids.length === 0) return [];
    return client
      .select({
        id: columnDefinitions.id,
        organizationId: columnDefinitions.organizationId,
        createdBy: columnDefinitions.createdBy,
      })
      .from(columnDefinitions)
      .where(
        and(
          inArray(columnDefinitions.id, ids),
          isNull(columnDefinitions.deleted)
        )
      );
  }

  /** Find all column definitions for an organization. */
  async findByOrganizationId(
    organizationId: string,
    client: DbClient = db
  ): Promise<ColumnDefinitionSelect[]> {
    return (await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(columnDefinitions.organizationId, organizationId),
          this.notDeleted()
        )
      )) as ColumnDefinitionSelect[];
  }

  /** Find a single column definition by organization + key. */
  async findByKey(
    organizationId: string,
    key: string,
    client: DbClient = db
  ): Promise<ColumnDefinitionSelect | undefined> {
    const [row] = await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(columnDefinitions.organizationId, organizationId),
          eq(columnDefinitions.key, key),
          this.notDeleted()
        )
      )
      .limit(1);
    return row as ColumnDefinitionSelect | undefined;
  }

  /**
   * Insert a column definition or update it if a row with the same
   * `(organization_id, key)` already exists. Returns the resulting row.
   */
  async upsertByKey(
    data: ColumnDefinitionInsert,
    client: DbClient = db
  ): Promise<ColumnDefinitionSelect> {
    const [row] = await (client as typeof db)
      .insert(this.table)
      .values(data as never)
      .onConflictDoUpdate({
        target: [
          columnDefinitions.organizationId,
          columnDefinitions.key,
        ] as IndexColumn[],
        targetWhere: isNull(columnDefinitions.deleted),
        set: {
          label: data.label,
          type: data.type,
          description: data.description,
          validationPattern: data.validationPattern,
          validationMessage: data.validationMessage,
          canonicalFormat: data.canonicalFormat,
          // #414: `geoRole` and `system` were absent here, so an upsert onto an
          // existing row silently left them at whatever the row already held —
          // meaning a re-seed could not converge the two fields #316 added.
          // Spread conditionally: both are optional on the insert type, and an
          // explicit `undefined` in a `set` clause must not be mistaken for an
          // instruction to null the column.
          ...(data.geoRole !== undefined ? { geoRole: data.geoRole } : {}),
          ...(data.system !== undefined ? { system: data.system } : {}),
          // #1349: a re-seed converges number columns' scale and unit too.
          ...(data.scale !== undefined ? { scale: data.scale } : {}),
          ...(data.unitCurrency !== undefined
            ? { unitCurrency: data.unitCurrency }
            : {}),
          ...(data.unitBuiltin !== undefined
            ? { unitBuiltin: data.unitBuiltin }
            : {}),
          updated: data.updated ?? Date.now(),
          updatedBy: data.updatedBy,
        } as never,
      })
      .returning();
    return row as ColumnDefinitionSelect;
  }
}

/** Singleton instance. */
export const columnDefinitionsRepo = new ColumnDefinitionsRepository();
