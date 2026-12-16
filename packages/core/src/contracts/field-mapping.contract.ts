import { z } from "zod";

import { keyField } from "./text-limits.contract.js";

import { withCapabilities } from "./capabilities.contract.js";

import { ConnectorEntitySchema } from "../models/connector-entity.model.js";
import { ConnectorInstanceSchema } from "../models/connector-instance.model.js";
import { FieldMappingSchema } from "../models/field-mapping.model.js";
import { FieldMappingWithColumnDefinitionSchema } from "./connector-entity.contract.js";
import {
  PaginatedResponsePayloadSchema,
  PaginationRequestQuerySchema,
} from "./pagination.contract.js";

// ── Enriched schemas ─────────────────────────────────────────────────

export const FieldMappingWithConnectorEntitySchema = FieldMappingSchema.extend({
  connectorEntity: ConnectorEntitySchema.extend({
    connectorInstance: ConnectorInstanceSchema.pick({
      id: true,
      enabledCapabilityFlags: true,
    })
      .extend({
        /** #1276: whether the install offers the connection's type. */
        connectorDefinition: z.object({ isActive: z.boolean() }).optional(),
      })
      .optional(),
  }).nullable(),
});

export type FieldMappingWithConnectorEntity = z.infer<
  typeof FieldMappingWithConnectorEntitySchema
>;

// ── List ──────────────────────────────────────────────────────────────

export const FieldMappingListRequestQuerySchema =
  PaginationRequestQuerySchema.extend({
    sortBy: z.enum(["sourceField", "created"]).optional().default("created"),
    connectorEntityId: z.string().optional(),
    columnDefinitionId: z.string().optional(),
    include: z.string().optional(),
  });

export type FieldMappingListRequestQuery = z.infer<
  typeof FieldMappingListRequestQuerySchema
>;

export const FieldMappingListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    /** #688: each row with the caller's capabilities. */
    fieldMappings: z.array(withCapabilities(FieldMappingSchema)),
  });

export type FieldMappingListResponsePayload = z.infer<
  typeof FieldMappingListResponsePayloadSchema
>;

export const FieldMappingListWithConnectorEntityResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    fieldMappings: z.array(
      withCapabilities(FieldMappingWithConnectorEntitySchema)
    ),
  });

export type FieldMappingListWithConnectorEntityResponsePayload = z.infer<
  typeof FieldMappingListWithConnectorEntityResponsePayloadSchema
>;

export const FieldMappingListWithColumnDefinitionResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    fieldMappings: z.array(
      withCapabilities(FieldMappingWithColumnDefinitionSchema)
    ),
  });

export type FieldMappingListWithColumnDefinitionResponsePayload = z.infer<
  typeof FieldMappingListWithColumnDefinitionResponsePayloadSchema
>;

// ── Get ───────────────────────────────────────────────────────────────

export const FieldMappingGetResponsePayloadSchema = z.object({
  fieldMapping: withCapabilities(FieldMappingSchema),
});

export type FieldMappingGetResponsePayload = z.infer<
  typeof FieldMappingGetResponsePayloadSchema
>;

// ── Create ────────────────────────────────────────────────────────────

const nullableString = z
  .string()
  .nullable()
  .transform((v) => (v === "" ? null : v));

/**
 * Shared validation for the `normalizedKey` field across field-mapping
 * create/update contracts.
 *
 * The system uses `c_<normalizedKey>` as the physical wide-table column
 * name — so any normalizedKey already starting with `c_` would yield a
 * `c_c_*` column, corrupting downstream field-mapping resolution.
 * Reject those inputs at the contract layer with an actionable error;
 * `sanitizeColumnName` in the API also strips defensively as a last
 * line of defense.
 */
const normalizedKeyBase = keyField("Normalized key")
  .regex(/^[a-z][a-z0-9_]*$/)
  .refine((s) => !/^c_/.test(s), {
    message:
      "normalizedKey must NOT start with `c_` — the system reserves that prefix for the physical wide-table column name and adds it automatically. Use the base name (e.g. `diameter_avg_km`).",
  });

// #745: an unknown key is a 400 naming it, not silently dropped.
export const FieldMappingCreateRequestBodySchema = z
  .object({
    connectorEntityId: z.string(),
    columnDefinitionId: z.string(),
    sourceField: z.string().min(1),
    isPrimaryKey: z.boolean().optional().default(false),
    normalizedKey: normalizedKeyBase,
    required: z.boolean().optional().default(false),
    defaultValue: nullableString.optional().default(null),
    format: nullableString.optional().default(null),
    enumValues: z.array(z.string()).nullable().optional().default(null),
    refNormalizedKey: nullableString.optional().default(null),
    refEntityKey: nullableString.optional().default(null),
  })
  .strict();

export type FieldMappingCreateRequestBody = z.infer<
  typeof FieldMappingCreateRequestBodySchema
>;

export const FieldMappingCreateResponsePayloadSchema = z.object({
  fieldMapping: FieldMappingSchema,
});

export type FieldMappingCreateResponsePayload = z.infer<
  typeof FieldMappingCreateResponsePayloadSchema
>;

// ── Update ────────────────────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
// #1061: every field is optional and an editor sends only what it changed, so
// a save can't put back another editor's change to a field it didn't touch.
// The route writes exactly the keys it receives. An empty body changes nothing
// and is refused.
export const FieldMappingUpdateRequestBodySchema = z
  .object({
    sourceField: z.string().min(1).optional(),
    isPrimaryKey: z.boolean().optional(),
    columnDefinitionId: z.string().optional(),
    normalizedKey: normalizedKeyBase.optional(),
    required: z.boolean().optional(),
    defaultValue: nullableString.optional(),
    format: nullableString.optional(),
    enumValues: z.array(z.string()).nullable().optional(),
    refNormalizedKey: nullableString.optional(),
    refEntityKey: nullableString.optional(),
  })
  .strict()
  .refine((body) => Object.keys(body).length > 0, {
    message: "Send at least one field to change",
  });

export type FieldMappingUpdateRequestBody = z.infer<
  typeof FieldMappingUpdateRequestBodySchema
>;

export const FieldMappingUpdateResponsePayloadSchema = z.object({
  fieldMapping: FieldMappingSchema,
});

export type FieldMappingUpdateResponsePayload = z.infer<
  typeof FieldMappingUpdateResponsePayloadSchema
>;

// ── Delete ───────────────────────────────────────────────────────────

export const FieldMappingDeleteResponsePayloadSchema = z.object({
  id: z.string(),
  cascaded: z.object({
    entityGroupMembers: z.number(),
    counterpartCleared: z.boolean(),
  }),
});

export type FieldMappingDeleteResponsePayload = z.infer<
  typeof FieldMappingDeleteResponsePayloadSchema
>;

// ── Impact ───────────────────────────────────────────────────────────

export const FieldMappingImpactResponsePayloadSchema = z.object({
  entityGroupMembers: z.number(),
  entityRecords: z.number(),
  /** #802: live curated views that project this mapping or filter on its
   *  key, limited to the ones the caller can read. Any use blocks the delete. */
  curatedViews: z.array(z.object({ id: z.string(), label: z.string() })),
  /** #802: how many more such views the caller can't read. */
  hiddenCuratedViews: z.number(),
  counterpart: z
    .object({
      id: z.string(),
      sourceField: z.string(),
      normalizedKey: z.string(),
    })
    .nullable(),
});

export type FieldMappingImpactResponsePayload = z.infer<
  typeof FieldMappingImpactResponsePayloadSchema
>;

// ── Bidirectional Validation ──────────────────────────────────────────

export const FieldMappingBidirectionalValidationResponsePayloadSchema =
  z.object({
    isConsistent: z.boolean().nullable(),
    inconsistentRecordIds: z.array(z.string()),
    totalChecked: z.number(),
    reason: z.string().optional(),
  });

export type FieldMappingBidirectionalValidationResponsePayload = z.infer<
  typeof FieldMappingBidirectionalValidationResponsePayloadSchema
>;
