import { inArray } from "drizzle-orm";

import { resolveColumnUnit } from "@portalai/core/models";
import type {
  ColumnDataType,
  ColumnDefinition,
  OrgUnit,
} from "@portalai/core/models";

import { columnDefinitions, units } from "../db/schema/index.js";
import { unitsRepo } from "../db/repositories/units.repository.js";
import type { DbClient } from "../db/repositories/base.repository.js";
import { fieldMappingsRepo } from "../db/repositories/field-mappings.repository.js";
import { columnDefinitionsRepo } from "../db/repositories/column-definitions.repository.js";
import type { ResolvedColumn } from "../adapters/adapter.interface.js";
import type {
  ColumnDefinitionSelect,
  FieldMappingSelect,
} from "../db/schema/zod.js";

/**
 * #1349: the org units the given column definitions name, by id, in one read
 * (none when no column names one).
 */
export async function loadColumnOrgUnits(
  colDefs: ReadonlyArray<Pick<ColumnDefinition, "unitOrgUnitId">>,
  client?: DbClient
): Promise<Map<string, OrgUnit>> {
  const ids = [
    ...new Set(
      colDefs
        .map((cd) => cd.unitOrgUnitId)
        .filter((id): id is string => typeof id === "string" && id !== "")
    ),
  ];
  if (ids.length === 0) return new Map();
  const rows = await unitsRepo.findMany(
    inArray(units.id, ids),
    undefined,
    client
  );
  return new Map(rows.map((u) => [u.id, u as OrgUnit]));
}

/** #1349: a resolved column's scale and unit (both null off number columns). */
export function numberColumnDisplay(
  cd: Pick<
    ColumnDefinition,
    "type" | "scale" | "unitCurrency" | "unitBuiltin" | "unitOrgUnitId"
  >,
  orgUnits: ReadonlyMap<string, OrgUnit>
): Pick<ResolvedColumn, "scale" | "unit"> {
  if (cd.type !== "number") return { scale: null, unit: null };
  return { scale: cd.scale, unit: resolveColumnUnit(cd, orgUnits) };
}

/**
 * Each mapping joined to its column definition, in mapping order. A mapping
 * whose definition isn't in `colDefs` is left out.
 */
export function toResolvedColumns(
  mappings: readonly FieldMappingSelect[],
  colDefs: readonly ColumnDefinitionSelect[],
  orgUnits: ReadonlyMap<string, OrgUnit>
): ResolvedColumn[] {
  const colDefMap = new Map(colDefs.map((cd) => [cd.id, cd]));
  return mappings.reduce<ResolvedColumn[]>((acc, m) => {
    const cd = colDefMap.get(m.columnDefinitionId);
    if (!cd) return acc;
    acc.push({
      key: cd.key,
      label: cd.label,
      type: cd.type as ColumnDataType,
      normalizedKey: m.normalizedKey,
      required: m.required,
      enumValues: m.enumValues ?? null,
      defaultValue: m.defaultValue ?? null,
      format: m.format ?? null,
      validationPattern: cd.validationPattern ?? null,
      canonicalFormat: cd.canonicalFormat ?? null,
      ...numberColumnDisplay(cd, orgUnits),
    });
    return acc;
  }, []);
}

/**
 * Resolve an entity's columns (field mapping ⋈ column definition) into the
 * `ResolvedColumn[]` shape the filter layer + record serialization consume.
 *
 * Extracted from `entity-record.router` (#599 slice 4) so curated-view row
 * filters can build the same `normalizedKey → ColumnDataType` map the entity-
 * records filter uses. One batched column-definition read (#433) — not one
 * round-trip per column.
 */
export async function resolveColumns(
  connectorEntityId: string
): Promise<ResolvedColumn[]> {
  const mappings =
    await fieldMappingsRepo.findByConnectorEntityId(connectorEntityId);
  if (mappings.length === 0) return [];

  const colDefIds = [...new Set(mappings.map((m) => m.columnDefinitionId))];
  const colDefs = await columnDefinitionsRepo.findMany(
    inArray(columnDefinitions.id, colDefIds)
  );

  return toResolvedColumns(
    mappings,
    colDefs,
    await loadColumnOrgUnits(colDefs)
  );
}
