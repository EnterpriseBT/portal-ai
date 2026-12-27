import { isEqual } from "lodash-es";
import { z } from "zod";

import { withCapabilities } from "./capabilities.contract.js";

import { ColumnDataTypeEnum } from "../models/column-definition.model.js";
import { ResolvedUnitSchema } from "../models/unit.model.js";
import {
  EntityRecordSchema,
  EntityRecordListItemSchema,
} from "../models/entity-record.model.js";
import {
  PaginatedResponsePayloadSchema,
  PaginationRequestQuerySchema,
} from "./pagination.contract.js";

// ── Resolved column (merges column-definition + field-mapping fields) ─

export const ResolvedColumnSchema = z.object({
  /** Column definition key. */
  key: z.string(),
  /** Column definition label. */
  label: z.string(),
  /** Column definition data type. */
  type: ColumnDataTypeEnum,
  /** Key used in normalizedData JSONB — may differ from `key` (field-mapping-level). */
  normalizedKey: z.string(),
  /** Whether this field is required (field-mapping-level). */
  required: z.boolean(),
  /** Allowed values (field-mapping-level). */
  enumValues: z.array(z.string()).nullable(),
  /** Default fill value (field-mapping-level). */
  defaultValue: z.string().nullable(),
  /** Per-source parse format hint, e.g. "YYYY-MM-DD", "email" (field-mapping-level). */
  format: z.string().nullable(),
  /** Regex validation pattern (column-definition-level). */
  validationPattern: z.string().nullable(),
  /** Display/storage format (column-definition-level). */
  canonicalFormat: z.string().nullable(),
  /**
   * #1349, number columns: decimal places (null keeps the value as stored)
   * and the resolved unit. The API always sends both; absent reads as
   * neither.
   */
  scale: z.number().int().nullable().optional(),
  unit: ResolvedUnitSchema.nullable().optional(),
});

export type ResolvedColumn = z.infer<typeof ResolvedColumnSchema>;

/**
 * The validation error a record carries for a required field with no value
 * (#1410). Every other error on a field whose normalized value is null means
 * the stored value couldn't be read as the column's type, which the record
 * Edit dialog tells apart by this text.
 */
export const RECORD_REQUIRED_FIELD_MISSING_ERROR = "Required field is missing";

/** @deprecated Use `ResolvedColumnSchema` instead. */
export const ColumnDefinitionSummarySchema = ResolvedColumnSchema;
/** @deprecated Use `ResolvedColumn` instead. */
export type ColumnDefinitionSummary = ResolvedColumn;

// ── List records ────────────────────────────────────────────────────

export const EntityRecordListRequestQuerySchema =
  PaginationRequestQuerySchema.extend({
    columns: z.string().optional(),
    /** Base64-encoded JSON string containing a FilterExpression. Decoded and validated at the API layer. */
    filters: z.string().optional(),
    /** Filter by validation status. Query params are strings; parsed to boolean in the router. */
    isValid: z.enum(["true", "false"]).optional(),
  });

export type EntityRecordListRequestQuery = z.infer<
  typeof EntityRecordListRequestQuerySchema
>;

export const EntityRecordListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    /**
     * List items omit the raw `data` payload (#433) — the table renders from
     * `normalizedData`, and shipping `data` cost ~2KB/row on the wire and a
     * disk-spilling hash join in the query. Fetch a single record for it.
     */
    /** #688: each row with the caller's capabilities. */
    records: z.array(withCapabilities(EntityRecordListItemSchema)),
    columns: z.array(ResolvedColumnSchema),
    source: z.enum(["cache", "live"]),
  });

export type EntityRecordListResponsePayload = z.infer<
  typeof EntityRecordListResponsePayloadSchema
>;

// ── Count records ───────────────────────────────────────────────────

export const EntityRecordCountResponsePayloadSchema = z.object({
  total: z.number(),
});

export type EntityRecordCountResponsePayload = z.infer<
  typeof EntityRecordCountResponsePayloadSchema
>;

// ── Bulk import ─────────────────────────────────────────────────────

export const EntityRecordImportRowSchema = z.object({
  data: z.record(z.string(), z.unknown()),
  normalizedData: z.record(z.string(), z.unknown()),
  sourceId: z.string(),
  checksum: z.string(),
});

// #745: an unknown key is a 400 naming it, not silently dropped.
export const EntityRecordImportRequestBodySchema = z
  .object({
    records: z.array(EntityRecordImportRowSchema).min(1),
  })
  .strict()
  // #1449: one request can't give a key two different rows. Postgres refuses
  // the upsert, and only the caller knows which row it meant, so the request
  // is a 400 naming the key rather than a 500 or a silent pick. An exact copy
  // (same checksum, data and normalizedData) is no conflict: the route keeps
  // the first and counts the key once.
  .superRefine((body, ctx) => {
    const firstIndex = new Map<string, number>();
    body.records.forEach((row, i) => {
      const first = firstIndex.get(row.sourceId);
      if (first === undefined) {
        firstIndex.set(row.sourceId, i);
        return;
      }
      if (isEqual(row, body.records[first])) return;
      ctx.addIssue({
        code: "custom",
        path: ["records", i, "sourceId"],
        message: `${JSON.stringify(row.sourceId)} repeats records.${first} with different values`,
      });
    });
  });

export type EntityRecordImportRequestBody = z.infer<
  typeof EntityRecordImportRequestBodySchema
>;

export const EntityRecordImportResponsePayloadSchema = z.object({
  created: z.number(),
  updated: z.number(),
  unchanged: z.number(),
});

export type EntityRecordImportResponsePayload = z.infer<
  typeof EntityRecordImportResponsePayloadSchema
>;

// ── Get single record ────────────────────────────────────────────────

export const EntityRecordGetResponsePayloadSchema = z.object({
  record: withCapabilities(EntityRecordSchema),
  columns: z.array(ResolvedColumnSchema),
});

export type EntityRecordGetResponsePayload = z.infer<
  typeof EntityRecordGetResponsePayloadSchema
>;

// ── Delete single record ────────────────────────────────────────────

export const EntityRecordDeleteOneResponsePayloadSchema = z.object({
  id: z.string(),
});

export type EntityRecordDeleteOneResponsePayload = z.infer<
  typeof EntityRecordDeleteOneResponsePayloadSchema
>;

// ── Update single record ────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const EntityRecordPatchRequestBodySchema = z
  .object({
    data: z.record(z.string(), z.unknown()).optional(),
    normalizedData: z.record(z.string(), z.unknown()).optional(),
  })
  .strict();

export type EntityRecordPatchRequestBody = z.infer<
  typeof EntityRecordPatchRequestBodySchema
>;

export const EntityRecordPatchResponsePayloadSchema = z.object({
  record: EntityRecordSchema,
});

export type EntityRecordPatchResponsePayload = z.infer<
  typeof EntityRecordPatchResponsePayloadSchema
>;

// ── Create single record ─────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const EntityRecordCreateRequestBodySchema = z
  .object({
    normalizedData: z.record(z.string(), z.unknown()),
    sourceId: z.string().optional(),
  })
  .strict();

export type EntityRecordCreateRequestBody = z.infer<
  typeof EntityRecordCreateRequestBodySchema
>;

export const EntityRecordCreateResponsePayloadSchema = z.object({
  record: EntityRecordSchema,
});

export type EntityRecordCreateResponsePayload = z.infer<
  typeof EntityRecordCreateResponsePayloadSchema
>;

// ── Delete (clear) ──────────────────────────────────────────────────

export const EntityRecordDeleteResponsePayloadSchema = z.object({
  deleted: z.number(),
});

export type EntityRecordDeleteResponsePayload = z.infer<
  typeof EntityRecordDeleteResponsePayloadSchema
>;
