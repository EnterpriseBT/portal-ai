/* eslint-disable @typescript-eslint/no-explicit-any -- escape hatches for drizzle ORM and JSONB typings; values are validated upstream. */
import { z } from "zod";
import { tool } from "ai";

import { keyField } from "@portalai/core/contracts";

import { Tool } from "../types/tools.js";
import { DbService } from "../services/db.service.js";
import { FieldMappingValidationService } from "../services/field-mapping-validation.service.js";
import { FieldMappingModelFactory } from "@portalai/core/models";
import {
  assertStationScope,
  assertWriteCapability,
} from "../utils/resolve-capabilities.util.js";
import { Repository } from "../db/repositories/base.repository.js";
import { wideTableReconcilerService } from "../services/wide-table-reconciler.service.js";
import { createLogger } from "../utils/logger.util.js";
import { unwrapPgError } from "../utils/pg-error.util.js";
import { ApiError } from "../services/http.service.js";
import { ApiCode } from "../constants/api-codes.constants.js";
import { toolFailure } from "./tool-error.util.js";

const logger = createLogger({ module: "field-mapping-create-tool" });

const ItemSchema = z.object({
  connectorEntityId: z
    .string()
    .describe("The connector entity to create the mapping for"),
  columnDefinitionId: z.string().describe("The column definition to map to"),
  sourceField: z
    .string()
    .min(1)
    .describe("The source field name in the raw data"),
  isPrimaryKey: z
    .boolean()
    .optional()
    .describe("Whether this mapping is a primary key"),
  normalizedKey: keyField("Normalized key")
    .regex(/^[a-z][a-z0-9_]*$/)
    .refine((s) => !/^c_/.test(s), {
      message:
        "normalizedKey must NOT start with `c_` — the system reserves that prefix for the physical wide-table column name and adds it automatically. Use the base name (e.g. `diameter_avg_km`, not `c_diameter_avg_km`).",
    })
    .describe(
      "Base snake_case key, e.g. `diameter_avg_km`. **No `c_` prefix**: " +
        "the system adds one for the SQL column."
    ),
  required: z.boolean().optional().describe("Whether this field is required"),
  defaultValue: z
    .string()
    .nullable()
    .optional()
    .describe("Default value for the field"),
  format: z
    .string()
    .nullable()
    .optional()
    .describe("Format string for the field"),
  enumValues: z
    .array(z.string())
    .nullable()
    .optional()
    .describe("Allowed enum values for the field"),
});

const InputSchema = z.object({
  items: z
    .array(ItemSchema)
    .min(1)
    .max(100)
    .describe("Field mappings to create (1–100)"),
});

/** #825: the per-item refusal for a key the entity already maps. */
function alreadyExists(normalizedKey: string | null): string {
  return (
    (normalizedKey
      ? `A field mapping "${normalizedKey}" already exists on this entity`
      : "A field mapping with one of these keys already exists on this entity") +
    ". This tool only creates mappings; use field_mapping_update to change an existing one."
  );
}

export class FieldMappingCreateTool extends Tool<typeof InputSchema> {
  slug = "field_mapping_create";
  name = "Field Mapping Create Tool";
  description =
    "Creates field mappings from source fields to column definitions (1–100). An existing key is refused; use `field_mapping_update`. Take `columnDefinitionId`s from `station_context`'s `columnDefinitions`, and map an entity's columns before creating records, or they won't be queryable. Needs write permission on the entity; read alone is refused.";

  get schema() {
    return InputSchema;
  }

  /**
   * `portalId` is the portal session running the tool, recorded on the row as
   * provenance (#641). It never affects ownership: `createdBy` is the caller.
   */
  build(
    stationId: string,
    organizationId: string,
    userId: string,
    portalId: string | null
  ) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        try {
          const { items } = this.validate(input);

          // ── Phase 1: Validate ──────────────────────────────────────
          const failures: { index: number; error: string }[] = [];

          // Group by connectorEntityId for scope checks
          const entityGroups = new Map<string, typeof items>();
          for (const item of items) {
            const group = entityGroups.get(item.connectorEntityId) ?? [];
            group.push(item);
            entityGroups.set(item.connectorEntityId, group);
          }

          for (const connectorEntityId of entityGroups.keys()) {
            try {
              await assertStationScope(stationId, connectorEntityId);
              await assertWriteCapability(connectorEntityId);
            } catch (err: any) {
              for (const item of entityGroups.get(connectorEntityId)!) {
                failures.push({
                  index: items.indexOf(item),
                  ...toolFailure(err, {
                    tool: "field_mapping_create",
                    fallback: "Scope/capability check failed",
                  }),
                });
              }
            }
          }

          if (failures.length > 0) {
            return {
              success: false,
              error: `${failures.length} of ${items.length} items failed validation`,
              failures,
            };
          }

          // Batch-load unique column definitions
          const uniqueColDefIds = [
            ...new Set(items.map((item) => item.columnDefinitionId)),
          ];
          const colDefMap = new Map<string, any>();
          for (const id of uniqueColDefIds) {
            const colDef =
              await DbService.repository.columnDefinitions.findById(id);
            if (colDef) colDefMap.set(id, colDef);
          }

          // Validate each item's column definition
          for (let i = 0; i < items.length; i++) {
            const colDef = colDefMap.get(items[i].columnDefinitionId);
            if (!colDef || colDef.organizationId !== organizationId) {
              failures.push({ index: i, error: "Column definition not found" });
              continue;
            }
            // #1349: the same format rule as the route (decimal places
            // belong to the column, never a number mapping's format).
            try {
              FieldMappingValidationService.validateFormat(
                items[i].format,
                colDef.type
              );
            } catch (err) {
              failures.push({ index: i, error: (err as Error).message });
            }
          }

          // #825: a create never modifies an existing mapping. The permission
          // gate authorized "a new mapping the caller owns", not a change to a
          // mapping someone else may own, so an existing key is refused and
          // the agent is pointed at the update tool, which checks write on it.
          // A key repeated within this batch would trip the unique index on
          // the second insert; refuse it up front, naming the repeat.
          const seenKeys = new Set<string>();
          for (const [index, item] of items.entries()) {
            const batchKey = `${item.connectorEntityId}:${item.normalizedKey}`;
            if (seenKeys.has(batchKey)) {
              failures.push({
                index,
                error: `This batch repeats mapping key "${item.normalizedKey}" for the same entity; send each mapping once.`,
              });
              continue;
            }
            seenKeys.add(batchKey);
            const existing =
              await DbService.repository.fieldMappings.findByEntityAndNormalizedKey(
                item.connectorEntityId,
                item.normalizedKey
              );
            if (existing) {
              failures.push({
                index,
                error: alreadyExists(item.normalizedKey),
              });
            }
          }

          if (failures.length > 0) {
            return {
              success: false,
              error: `${failures.length} of ${items.length} items failed validation`,
              failures,
            };
          }

          // ── Phase 2: Execute ───────────────────────────────────────
          const factory = new FieldMappingModelFactory();
          const results: { id: string }[] = [];

          await Repository.transaction(async (tx) => {
            for (const item of items) {
              const model = factory.create(userId);
              model.update({
                organizationId,
                connectorEntityId: item.connectorEntityId,
                columnDefinitionId: item.columnDefinitionId,
                sourceField: item.sourceField,
                isPrimaryKey: item.isPrimaryKey ?? false,
                normalizedKey: item.normalizedKey,
                required: item.required ?? false,
                defaultValue: item.defaultValue ?? null,
                format: item.format ?? null,
                enumValues: item.enumValues ?? null,
                refNormalizedKey: null,
                refEntityKey: null,
                sourcePortalId: portalId,
              });
              const result = await DbService.repository.fieldMappings.create(
                model.parse(),
                tx
              );
              results.push(result);
            }
          }).catch((err: unknown) => {
            // A key taken between the check above and this insert trips the
            // unique index: still "already exists", never an update.
            if (unwrapPgError(err).code === "23505") {
              // #1161: a 409 refusal, so toolFailure relays its message.
              throw new ApiError(
                409,
                ApiCode.FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY,
                alreadyExists(null)
              );
            }
            throw err;
          });

          // Reconcile the wide-table for each affected entity so the
          // new field mappings materialize as physical `c_<key>` columns
          // on `er__<entity_id>`. Without this the wide-table statement
          // cache stays empty for those columns, the entity-data view built
          // by `resolveViewsForSession` projects nothing, and the agent sees
          // `entity_record_create` fail or `sql_query` return empty
          // projections. Per-entity failures don't abort the result —
          // the field-mapping rows are already persisted; we just log
          // so the gap is visible.
          const affectedEntityIds = [
            ...new Set(items.map((item) => item.connectorEntityId)),
          ];
          for (const entityId of affectedEntityIds) {
            try {
              await wideTableReconcilerService.reconcileEntity(entityId);
            } catch (err) {
              logger.error(
                {
                  connectorEntityId: entityId,
                  err,
                },
                "reconcileEntity failed after field_mapping_create"
              );
            }
          }

          return {
            success: true,
            operation: "created" as const,
            entity: "field mapping",
            count: results.length,
            items: items.map((item, idx) => ({
              entityId: results[idx].id,
              summary: {
                sourceField: item.sourceField,
                columnLabel: colDefMap.get(item.columnDefinitionId)?.label,
                isPrimaryKey: item.isPrimaryKey ?? false,
              },
            })),
          };
        } catch (err: unknown) {
          return toolFailure(err, {
            tool: "field_mapping_create",
            fallback: "Failed to create field mappings",
          });
        }
      },
    });
  }
}
