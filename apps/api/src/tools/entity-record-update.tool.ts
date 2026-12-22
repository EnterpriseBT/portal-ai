/* eslint-disable @typescript-eslint/no-explicit-any -- escape hatches for drizzle ORM and JSONB typings; values are validated upstream. */
import { z } from "zod";
import { tool } from "ai";

import { Tool } from "../types/tools.js";
import { DbService } from "../services/db.service.js";
import {
  assertStationScope,
  assertWriteCapability,
} from "../utils/resolve-capabilities.util.js";
import { Repository } from "../db/repositories/base.repository.js";
import { ApiError } from "../services/http.service.js";
import { EntityRecordCountCache } from "../services/entity-record-count.cache.js";
import { RecordWriteService } from "../services/record-write.service.js";
import { NormalizationService } from "../services/normalization.service.js";
import { toolFailure } from "./tool-error.util.js";
import { unknownDataKeysError } from "./record-data-keys.util.js";

const ItemSchema = z.object({
  connectorEntityId: z
    .string()
    .describe("The connector entity the record belongs to"),
  entityRecordId: z.string().describe("The record ID to update"),
  data: z
    .record(z.string(), z.unknown())
    .describe(
      "Updated record data keyed by each column's `normalizedKey` from `station_context`"
    ),
});

const InputSchema = z.object({
  items: z
    .array(ItemSchema)
    .min(1)
    .max(100)
    .describe("Records to update (1–100)"),
});

export class EntityRecordUpdateTool extends Tool<typeof InputSchema> {
  slug = "entity_record_update";
  name = "Entity Record Update Tool";
  description =
    "Updates entity records (1–100); to set the same values on more, or on every record matching a filter, use bulk_action_start. A geometry field takes a GeoJSON geometry or null; anything else fails the whole call. Needs write permission on the record's entity, whoever created the record.";

  get schema() {
    return InputSchema;
  }

  build(stationId: string, userId: string) {
    return tool({
      description: this.description,
      inputSchema: this.schema,
      execute: async (input) => {
        try {
          const { items } = this.validate(input);

          // ── Phase 1: Validate ──────────────────────────────────────
          const groups = new Map<string, typeof items>();
          for (const item of items) {
            const group = groups.get(item.connectorEntityId) ?? [];
            group.push(item);
            groups.set(item.connectorEntityId, group);
          }

          const failures: { index: number; error: string }[] = [];

          // Scope checks once per entity
          for (const connectorEntityId of groups.keys()) {
            try {
              await assertStationScope(stationId, connectorEntityId);
              await assertWriteCapability(connectorEntityId);
              // #1232: a key no mapping has is refused, not dropped.
              const mappings =
                await NormalizationService.loadMappings(connectorEntityId);
              for (const item of groups.get(connectorEntityId)!) {
                const error = unknownDataKeysError(mappings, item.data);
                if (error) {
                  failures.push({ index: items.indexOf(item), error });
                }
              }
            } catch (err: any) {
              const groupItems = groups.get(connectorEntityId)!;
              for (const item of groupItems) {
                failures.push({
                  index: items.indexOf(item),
                  ...toolFailure(err, {
                    tool: "entity_record_update",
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

          // Verify each record exists and belongs to its entity, so a bad id
          // is reported per item before anything is written.
          for (let i = 0; i < items.length; i++) {
            const item = items[i];
            const existing = await DbService.repository.entityRecords.findById(
              item.entityRecordId
            );
            if (
              !existing ||
              existing.connectorEntityId !== item.connectorEntityId
            ) {
              failures.push({
                index: i,
                error: "Record not found or does not belong to entity",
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
          // #760: the same write as PATCH /records/:id. Each item merges into
          // the record's stored `data` under a row lock, and the normalized
          // values and validity land on both stores. One transaction: a
          // refused item rolls back every item.
          await Repository.transaction(async (tx) => {
            for (const [idx, item] of items.entries()) {
              try {
                await RecordWriteService.patchRecord(tx, {
                  connectorEntityId: item.connectorEntityId,
                  recordId: item.entityRecordId,
                  patch: { normalizedData: item.data },
                  userId,
                });
              } catch (err) {
                // #757: in a multi-item call, say which item to fix.
                if (err instanceof ApiError && items.length > 1) {
                  throw new ApiError(
                    err.status ?? 400,
                    err.code,
                    `items[${idx}] (record ${item.entityRecordId}): ${err.message}; nothing was written`,
                    err.details
                  );
                }
                throw err;
              }
            }
          });
          // After the commit, so a count read can't cache the old validity
          // totals (#1232, #1304).
          for (const id of new Set(items.map((i) => i.connectorEntityId))) {
            await EntityRecordCountCache.invalidate(id);
          }

          // #1349: report what was stored, not what was sent, so a value the
          // column rounded (9.995 at 2 places is 10.00) reads as stored.
          const stored = await Promise.all(
            items.map(async (item) => {
              const row =
                await DbService.repository.entityRecords.findHydratedById(
                  item.entityRecordId,
                  item.connectorEntityId
                );
              const normalized = (row?.normalizedData ?? {}) as Record<
                string,
                unknown
              >;
              return Object.fromEntries(
                Object.keys(item.data).map((k) => [k, normalized[k] ?? null])
              );
            })
          );

          return {
            success: true,
            operation: "updated" as const,
            entity: "record",
            count: items.length,
            items: items.map((item, i) => ({
              entityId: item.entityRecordId,
              summary: { fields: Object.keys(item.data), stored: stored[i] },
            })),
          };
        } catch (err: any) {
          return toolFailure(err, {
            tool: "entity_record_update",
            fallback: "Failed to update records",
          });
        }
      },
    });
  }
}
