import { z } from "zod";

import { keyField, nameField } from "./text-limits.contract.js";

import { withCapabilities } from "./capabilities.contract.js";

import { ColumnDefinitionSchema } from "../models/column-definition.model.js";
import { RunningJobSummarySchema } from "./connector-instance.contract.js";
import { ConnectorEntitySchema } from "../models/connector-entity.model.js";
import { ConnectorInstanceSchema } from "../models/connector-instance.model.js";
import { FieldMappingSchema } from "../models/field-mapping.model.js";
import {
  PaginatedResponsePayloadSchema,
  PaginationRequestQuerySchema,
} from "./pagination.contract.js";

// ── Enriched schemas (entity + nested field mappings + column defs) ──

export const FieldMappingWithColumnDefinitionSchema = FieldMappingSchema.extend(
  {
    columnDefinition: ColumnDefinitionSchema.nullable(),
  }
);

export type FieldMappingWithColumnDefinition = z.infer<
  typeof FieldMappingWithColumnDefinitionSchema
>;

export const ConnectorEntityWithMappingsSchema = ConnectorEntitySchema.extend({
  fieldMappings: z.array(FieldMappingWithColumnDefinitionSchema),
});

export type ConnectorEntityWithMappings = z.infer<
  typeof ConnectorEntityWithMappingsSchema
>;

// ── Enriched schema (entity + connector instance name) ───────────────

export const ConnectorEntityWithInstanceSchema = ConnectorEntitySchema.extend({
  connectorInstance: ConnectorInstanceSchema,
});

// ── List ──────────────────────────────────────────────────────────────

export const ConnectorEntityListRequestQuerySchema =
  PaginationRequestQuerySchema.extend({
    sortBy: z.enum(["key", "label", "created"]).optional().default("created"),
    connectorInstanceIds: z.string().optional(),
    include: z.string().optional(),
    tagIds: z.string().optional(),
    /** #829: `write` keeps only entities the caller may write. */
    capability: z.enum(["write"]).optional(),
  });

export type ConnectorEntityListRequestQuery = z.infer<
  typeof ConnectorEntityListRequestQuerySchema
>;

export const ConnectorEntityListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    /** #688: each row with the caller's capabilities. */
    connectorEntities: z.array(withCapabilities(ConnectorEntitySchema)),
  });

export type ConnectorEntityListResponsePayload = z.infer<
  typeof ConnectorEntityListResponsePayloadSchema
>;

export const ConnectorEntityListWithMappingsResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    connectorEntities: z.array(
      withCapabilities(ConnectorEntityWithMappingsSchema)
    ),
  });

export type ConnectorEntityListWithMappingsResponsePayload = z.infer<
  typeof ConnectorEntityListWithMappingsResponsePayloadSchema
>;

export const ConnectorEntityListWithInstanceResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    connectorEntities: z.array(
      withCapabilities(ConnectorEntityWithInstanceSchema)
    ),
  });

export type ConnectorEntityListWithInstanceResponsePayload = z.infer<
  typeof ConnectorEntityListWithInstanceResponsePayloadSchema
>;

// ── Get ───────────────────────────────────────────────────────────────

export const ConnectorEntityGetResponsePayloadSchema = z.object({
  connectorEntity: withCapabilities(ConnectorEntitySchema),
});

export type ConnectorEntityGetResponsePayload = z.infer<
  typeof ConnectorEntityGetResponsePayloadSchema
>;

// ── Create ────────────────────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const ConnectorEntityCreateRequestBodySchema = z
  .object({
    connectorInstanceId: z.string(),
    key: keyField().regex(/^[a-z][a-z0-9_]*$/),
    label: nameField("Label"),
  })
  .strict();

export type ConnectorEntityCreateRequestBody = z.infer<
  typeof ConnectorEntityCreateRequestBodySchema
>;

/**
 * #1480: `POST /api/connector-entities/keys-in-use`. Which of these entity
 * keys another entity in the organization already uses, so the region editor
 * can propose a free key before Commit. `includeNumbered` also reports any
 * `<key>_<n>` in use, for stepping to a free suffix.
 */
export const CONNECTOR_ENTITY_KEYS_IN_USE_MAX = 500;

export const ConnectorEntityKeysInUseRequestBodySchema = z
  .object({
    keys: z
      .array(keyField().regex(/^[a-z][a-z0-9_]*$/))
      .min(1)
      .max(CONNECTOR_ENTITY_KEYS_IN_USE_MAX),
    includeNumbered: z.boolean().optional(),
  })
  .strict();

export type ConnectorEntityKeysInUseRequestBody = z.infer<
  typeof ConnectorEntityKeysInUseRequestBodySchema
>;

/** A key in use, and the connector whose entity holds it: names only. */
export const ConnectorEntityKeyInUseSchema = z.object({
  key: z.string(),
  connectorInstanceId: z.string(),
  connectorName: z.string(),
});

export const ConnectorEntityKeysInUseResponsePayloadSchema = z.object({
  inUse: z.array(ConnectorEntityKeyInUseSchema),
});

export type ConnectorEntityKeysInUseResponsePayload = z.infer<
  typeof ConnectorEntityKeysInUseResponsePayloadSchema
>;

export const ConnectorEntityCreateResponsePayloadSchema = z.object({
  connectorEntity: ConnectorEntitySchema,
});

export type ConnectorEntityCreateResponsePayload = z.infer<
  typeof ConnectorEntityCreateResponsePayloadSchema
>;

// ── Update ───────────────────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const ConnectorEntityPatchRequestBodySchema = z
  .object({
    label: nameField("Label").optional(),
  })
  .strict();

export type ConnectorEntityPatchRequestBody = z.infer<
  typeof ConnectorEntityPatchRequestBodySchema
>;

export const ConnectorEntityPatchResponsePayloadSchema = z.object({
  connectorEntity: ConnectorEntitySchema,
});

export type ConnectorEntityPatchResponsePayload = z.infer<
  typeof ConnectorEntityPatchResponsePayloadSchema
>;

// ── Delete ───────────────────────────────────────────────────────────

export const ConnectorEntityDeleteResponsePayloadSchema = z.object({
  id: z.string(),
  /** What the delete tombstoned in its request. */
  cascaded: z.object({
    fieldMappings: z.number(),
    entityTagAssignments: z.number(),
    entityGroupMembers: z.number(),
    /** #802: the entity's curated views, deleted with it. */
    curatedViews: z.number(),
  }),
  /** #802: the `entity_data_delete` job removing the entity's records and
   *  wide table in the background. */
  recordsJobId: z.string(),
});

export type ConnectorEntityDeleteResponsePayload = z.infer<
  typeof ConnectorEntityDeleteResponsePayloadSchema
>;

// ── Impact ───────────────────────────────────────────────────────────

export const ConnectorEntityImpactResponsePayloadSchema = z.object({
  entityRecords: z.number(),
  fieldMappings: z.number(),
  entityTagAssignments: z.number(),
  entityGroupMembers: z.number(),
  refFieldMappings: z.number(),
  /** #802: live curated views over the entity — all of them, readable or
   *  not; the delete removes every one. */
  curatedViews: z.number(),
});

export type ConnectorEntityImpactResponsePayload = z.infer<
  typeof ConnectorEntityImpactResponsePayloadSchema
>;

/**
 * Response from `GET /api/connector-entities/:id/running-jobs` (#453).
 * The union of instance-level and entity-targeted locks — empty means
 * the entity is free to mutate. Same summary shape as the instance
 * variant so the frontend reuses one renderer.
 */
export const ConnectorEntityRunningJobsResponseSchema = z.object({
  runningJobs: z.array(RunningJobSummarySchema),
});
export type ConnectorEntityRunningJobsResponse = z.infer<
  typeof ConnectorEntityRunningJobsResponseSchema
>;
