/* eslint-disable @typescript-eslint/no-explicit-any -- escape hatches for drizzle ORM and JSONB typings; values are validated upstream. */

import { eq, and, inArray, isNull, or, sql } from "drizzle-orm";
import type { SQL } from "drizzle-orm";

import {
  connectorEntities,
  connectorInstances,
  fieldMappings,
  columnDefinitions,
} from "../schema/index.js";
import { db } from "../client.js";
import {
  Repository,
  type DbClient,
  type ListOptions,
} from "./base.repository.js";
import { entityTagAssignmentsRepo } from "./entity-tag-assignments.repository.js";
import { ApiCode } from "../../constants/api-codes.constants.js";
import { escapeLike } from "../../utils/filter-sql.util.js";
import { ApiError } from "../../services/http.service.js";
import type {
  ConnectorEntitySelect,
  ConnectorEntityInsert,
  FieldMappingSelect,
  ColumnDefinitionSelect,
} from "../schema/zod.js";

export interface ConnectorEntityListOptions extends ListOptions {
  include?: string[];
}

/**
 * #1480: the refusal for an entity key another connector in the organization
 * already uses. User-facing: the web shows it as is.
 */
export function keyInUseMessage(key: string, connectorName: string): string {
  return `The key "${key}" is already used by the connector "${connectorName}". Pick another entity for this region, or create a new one.`;
}

export class ConnectorEntitiesRepository extends Repository<
  typeof connectorEntities,
  ConnectorEntitySelect,
  ConnectorEntityInsert
> {
  constructor() {
    super(connectorEntities);
  }

  /**
   * #829: the authorization columns of live entities (plus the container
   * key), in one query.
   */
  async findAuthRows(
    ids: string[],
    client: DbClient = db
  ): Promise<
    Array<{
      id: string;
      organizationId: string;
      createdBy: string;
      connectorInstanceId: string;
    }>
  > {
    if (ids.length === 0) return [];
    return client
      .select({
        id: connectorEntities.id,
        organizationId: connectorEntities.organizationId,
        createdBy: connectorEntities.createdBy,
        connectorInstanceId: connectorEntities.connectorInstanceId,
      })
      .from(connectorEntities)
      .where(
        and(
          inArray(connectorEntities.id, ids),
          isNull(connectorEntities.deleted)
        )
      );
  }

  /**
   * Find entities matching `where`, with optional eager-loaded relations.
   * Pass `include` to attach any combination of `connectorInstance`, `fieldMappings`, and `tags`.
   */
  override async findMany(
    where?: SQL,
    opts: ConnectorEntityListOptions = {},
    client: DbClient = db
  ): Promise<ConnectorEntitySelect[]> {
    const entities = await super.findMany(where, opts, client);
    const { include } = opts;
    if (entities.length === 0 || !include || include.length === 0)
      return entities;

    const entityIds = entities.map((e) => e.id);
    const includes = new Set(include);

    const [instanceMap, fieldMappingsByEntity, tagsByEntity] =
      await Promise.all([
        includes.has("connectorInstance")
          ? (client as typeof db)
              .select()
              .from(connectorInstances)
              .where(
                inArray(connectorInstances.id, [
                  ...new Set(entities.map((e) => e.connectorInstanceId)),
                ])
              )
              .then((rows) => new Map(rows.map((i) => [i.id, i])))
          : Promise.resolve(null),
        includes.has("fieldMappings")
          ? this.findFieldMappingsByEntityIds(entityIds, client)
          : Promise.resolve(null),
        includes.has("tags")
          ? entityTagAssignmentsRepo.findByTargetIds(
              "entity",
              entityIds,
              client
            )
          : Promise.resolve(null),
      ]);

    return entities.map((entity) => ({
      ...entity,
      ...(instanceMap && {
        connectorInstance: instanceMap.get(entity.connectorInstanceId) ?? null,
      }),
      ...(fieldMappingsByEntity && {
        fieldMappings: fieldMappingsByEntity.get(entity.id) ?? [],
      }),
      ...(tagsByEntity && { tags: tagsByEntity.get(entity.id) ?? [] }),
    })) as ConnectorEntitySelect[];
  }

  async findByConnectorInstanceId(
    connectorInstanceId: string,
    client: DbClient = db
  ): Promise<ConnectorEntitySelect[]> {
    return (await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(connectorEntities.connectorInstanceId, connectorInstanceId),
          this.notDeleted()
        )
      )) as ConnectorEntitySelect[];
  }

  /**
   * #825: the live entity holding `key` in the organization, if any. Keys
   * are unique per org (the match `upsertByKey` uses), so this is the
   * existing-key check for a create that must never modify an existing row.
   */
  async findByOrganizationAndKey(
    organizationId: string,
    key: string,
    client: DbClient = db
  ): Promise<ConnectorEntitySelect | undefined> {
    const [row] = await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(connectorEntities.organizationId, organizationId),
          eq(connectorEntities.key, key),
          this.notDeleted()
        )
      )
      .limit(1);
    return row as ConnectorEntitySelect | undefined;
  }

  /**
   * #1480: which of `keys` a live entity in the organization holds, with the
   * owning connector's id and name, and nothing else of the entity. With
   * `includeNumbered`, also any `<key>_<digits>` in use, so a caller can step
   * to a free suffix.
   */
  async findKeysInUse(
    organizationId: string,
    keys: string[],
    options: { includeNumbered?: boolean } = {},
    client: DbClient = db
  ): Promise<
    { key: string; connectorInstanceId: string; connectorName: string }[]
  > {
    if (keys.length === 0) return [];
    // The stem matches literally (#1039): `_` in a key is LIKE's
    // single-character wildcard. The filter below keeps only `<key>_<digits>`.
    const numbered = options.includeNumbered
      ? keys.map(
          (k) =>
            sql`${connectorEntities.key} LIKE ${escapeLike(k) + "\\_%"} ESCAPE '\\'`
        )
      : [];
    const rows = await (client as typeof db)
      .select({
        key: connectorEntities.key,
        connectorInstanceId: connectorEntities.connectorInstanceId,
        connectorName: connectorInstances.name,
      })
      .from(this.table)
      .innerJoin(
        connectorInstances,
        eq(connectorInstances.id, connectorEntities.connectorInstanceId)
      )
      .where(
        and(
          eq(connectorEntities.organizationId, organizationId),
          isNull(connectorEntities.deleted),
          or(inArray(connectorEntities.key, keys), ...numbered)
        )
      );
    const requested = new Set(keys);
    return rows.filter((r) => {
      if (requested.has(r.key)) return true;
      const m = /^(.*)_\d+$/.exec(r.key);
      return m !== null && requested.has(m[1]!);
    });
  }

  async findByKey(
    connectorInstanceId: string,
    key: string,
    client: DbClient = db
  ): Promise<ConnectorEntitySelect | undefined> {
    const [row] = await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(connectorEntities.connectorInstanceId, connectorInstanceId),
          eq(connectorEntities.key, key),
          this.notDeleted()
        )
      )
      .limit(1);
    return row as ConnectorEntitySelect | undefined;
  }

  /**
   * Batch-load field mappings (with column definitions) for a list of entity IDs.
   * Returns a Map keyed by entity ID.
   */
  async findFieldMappingsByEntityIds(
    entityIds: string[],
    client: DbClient = db
  ): Promise<
    Map<
      string,
      (FieldMappingSelect & {
        columnDefinition: ColumnDefinitionSelect | null;
      })[]
    >
  > {
    if (entityIds.length === 0) return new Map();

    const mappings = await (client as typeof db)
      .select()
      .from(fieldMappings)
      .where(
        and(
          inArray(fieldMappings.connectorEntityId, entityIds),
          isNull(fieldMappings.deleted)
        )
      );

    const uniqueColDefIds = [
      ...new Set(mappings.map((m) => m.columnDefinitionId)),
    ];
    const colDefs =
      uniqueColDefIds.length > 0
        ? await (client as typeof db)
            .select()
            .from(columnDefinitions)
            .where(
              and(
                inArray(columnDefinitions.id, uniqueColDefIds),
                isNull(columnDefinitions.deleted)
              )
            )
        : [];

    const colDefMap = new Map(colDefs.map((cd) => [cd.id, cd]));
    const result = new Map<
      string,
      (FieldMappingSelect & {
        columnDefinition: ColumnDefinitionSelect | null;
      })[]
    >();
    for (const m of mappings) {
      const enriched = {
        ...(m as FieldMappingSelect),
        columnDefinition: colDefMap.get(m.columnDefinitionId) ?? null,
      };
      const list = result.get(m.connectorEntityId) ?? [];
      list.push(enriched);
      result.set(m.connectorEntityId, list);
    }
    return result;
  }

  /**
   * Soft-delete all entities for a given connector instance.
   * Returns the number of affected rows.
   */
  async softDeleteByConnectorInstanceId(
    connectorInstanceId: string,
    deletedBy: string,
    client: DbClient = db
  ): Promise<number> {
    const now = Date.now();
    // #423: count from the driver — `RETURNING` here streamed every
    // matched row (with its payload) into Node just to call `.length`.
    const result = await (client as typeof db)
      .update(this.table)
      .set({ deleted: now, deletedBy } as any)
      .where(
        and(
          eq(connectorEntities.connectorInstanceId, connectorInstanceId),
          this.notDeleted()
        )
      );
    return result.count;
  }

  /**
   * Insert a connector entity or update it when the same connector instance
   * already owns this `(organization_id, key)`. Under C2 the key is unique
   * per organization, so a collision from a *different* connector in the
   * same org is a hard error — throws
   * `CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR`.
   *
   * #1480: `label` is written only on insert. Once the entity exists its label
   * is the user's, renamed only through PATCH, so a recommit or sync that
   * upserts the same key never resets it.
   */
  async upsertByKey(
    data: ConnectorEntityInsert,
    client: DbClient = db
  ): Promise<ConnectorEntitySelect> {
    const [existing] = (await (client as typeof db)
      .select()
      .from(this.table)
      .where(
        and(
          eq(connectorEntities.organizationId, data.organizationId),
          eq(connectorEntities.key, data.key),
          isNull(connectorEntities.deleted)
        )
      )
      .limit(1)) as ConnectorEntitySelect[];

    if (!existing) {
      const [row] = await (client as typeof db)
        .insert(this.table)
        .values(data as never)
        .returning();
      return row as ConnectorEntitySelect;
    }

    if (existing.connectorInstanceId !== data.connectorInstanceId) {
      // #1480: name the owning connector, which the user knows, not its id.
      const [owner] = await (client as typeof db)
        .select({ name: connectorInstances.name })
        .from(connectorInstances)
        .where(eq(connectorInstances.id, existing.connectorInstanceId))
        .limit(1);
      const connectorName = owner?.name ?? "another connector";
      throw new ApiError(
        409,
        ApiCode.CONNECTOR_ENTITY_KEY_IN_USE_BY_OTHER_CONNECTOR,
        keyInUseMessage(data.key, connectorName),
        {
          key: data.key,
          conflictingConnectorInstanceId: existing.connectorInstanceId,
          conflictingConnectorName: connectorName,
        }
      );
    }

    const [updated] = await (client as typeof db)
      .update(this.table)
      .set({
        updated: data.updated ?? Date.now(),
        updatedBy: data.updatedBy,
      } as never)
      .where(eq(connectorEntities.id, existing.id))
      .returning();
    return updated as ConnectorEntitySelect;
  }

  /**
   * #1083: the `id` + `label` (as `name`) of the live entities among `ids`
   * in the org that `visible` admits (the caller's visibility predicate),
   * to name a job's target.
   */
  async findNamesByIds(
    ids: string[],
    organizationId: string,
    visible: SQL | undefined,
    client: DbClient = db
  ): Promise<{ id: string; name: string }[]> {
    if (ids.length === 0) return [];
    return (client as typeof db)
      .select({ id: connectorEntities.id, name: connectorEntities.label })
      .from(connectorEntities)
      .where(
        and(
          inArray(connectorEntities.id, ids),
          eq(connectorEntities.organizationId, organizationId),
          isNull(connectorEntities.deleted),
          visible
        )
      );
  }
}

export const connectorEntitiesRepo = new ConnectorEntitiesRepository();
