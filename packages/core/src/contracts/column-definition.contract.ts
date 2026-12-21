import { z } from "zod";

import {
  descriptionField,
  keyField,
  nameField,
} from "./text-limits.contract.js";

import { withCapabilities } from "./capabilities.contract.js";

import {
  ColumnDataTypeEnum,
  ColumnDefinitionSchema,
  GeoRoleSchema,
} from "../models/column-definition.model.js";
import {
  PaginatedResponsePayloadSchema,
  PaginationRequestQuerySchema,
} from "./pagination.contract.js";
import {
  BuiltinUnitKeySchema,
  CurrencyCodeSchema,
} from "../registries/units.js";
import { MAX_SCALE } from "../utils/decimal.util.js";

// ── Number scale and unit (#1349) ────────────────────────────────────

const scaleField = () => z.number().int().min(0).max(MAX_SCALE).nullable();

const NUMBER_ONLY_FIELDS = [
  "scale",
  "unitCurrency",
  "unitBuiltin",
  "unitOrgUnitId",
] as const;

interface NumberFieldsBody {
  type?: string;
  canonicalFormat?: string | null;
  scale?: number | null;
  unitCurrency?: string | null;
  unitBuiltin?: string | null;
  unitOrgUnitId?: string | null;
}

/**
 * Scale and unit belong to number columns, which carry no canonical format
 * (their display follows the scale and unit). A column names at most one
 * named unit. A body without `type` (an update) is checked against the
 * stored type by the route.
 */
export function refineNumberFields(
  body: NumberFieldsBody,
  ctx: z.RefinementCtx
): void {
  if (body.type !== undefined && body.type !== "number") {
    for (const field of NUMBER_ONLY_FIELDS) {
      if (body[field] != null) {
        ctx.addIssue({
          code: "custom",
          path: [field],
          message: "Only number columns have decimal places and a unit",
        });
      }
    }
  }
  if (body.type === "number" && body.canonicalFormat != null) {
    ctx.addIssue({
      code: "custom",
      path: ["canonicalFormat"],
      message:
        "Number columns set decimal places and a unit instead of a format",
    });
  }
  if (body.unitBuiltin != null && body.unitOrgUnitId != null) {
    ctx.addIssue({
      code: "custom",
      path: ["unitOrgUnitId"],
      message: "Pick one unit",
    });
  }
}

// ── List ──────────────────────────────────────────────────────────────

export const ColumnDefinitionListRequestQuerySchema =
  PaginationRequestQuerySchema.extend({
    sortBy: z
      .enum(["key", "label", "type", "created"])
      .optional()
      .default("created"),
    type: z.string().optional(),
    system: z.enum(["true", "false"]).optional(),
  });

export type ColumnDefinitionListRequestQuery = z.infer<
  typeof ColumnDefinitionListRequestQuerySchema
>;

export const ColumnDefinitionListResponsePayloadSchema =
  PaginatedResponsePayloadSchema.extend({
    /** #688: each row with the caller's capabilities. */
    columnDefinitions: z.array(withCapabilities(ColumnDefinitionSchema)),
  });

export type ColumnDefinitionListResponsePayload = z.infer<
  typeof ColumnDefinitionListResponsePayloadSchema
>;

// ── Get ───────────────────────────────────────────────────────────────

export const ColumnDefinitionGetResponsePayloadSchema = z.object({
  columnDefinition: withCapabilities(ColumnDefinitionSchema),
});

export type ColumnDefinitionGetResponsePayload = z.infer<
  typeof ColumnDefinitionGetResponsePayloadSchema
>;

// ── Create ────────────────────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const ColumnDefinitionCreateRequestBodySchema = z
  .object({
    key: keyField().regex(/^[a-z][a-z0-9_]*$/),
    label: nameField("Label"),
    type: ColumnDataTypeEnum,
    description: descriptionField().nullable().optional().default(null),
    validationPattern: z.string().nullable().optional().default(null),
    validationMessage: descriptionField("Validation message")
      .nullable()
      .optional()
      .default(null),
    canonicalFormat: z.string().nullable().optional().default(null),
    geoRole: GeoRoleSchema.nullable().optional().default(null),
    scale: scaleField().optional().default(null),
    unitCurrency: CurrencyCodeSchema.nullable().optional().default(null),
    unitBuiltin: BuiltinUnitKeySchema.nullable().optional().default(null),
    unitOrgUnitId: z.string().nullable().optional().default(null),
  })
  .strict()
  .superRefine(refineNumberFields);

export type ColumnDefinitionCreateRequestBody = z.infer<
  typeof ColumnDefinitionCreateRequestBodySchema
>;

export const ColumnDefinitionCreateResponsePayloadSchema = z.object({
  columnDefinition: ColumnDefinitionSchema,
});

export type ColumnDefinitionCreateResponsePayload = z.infer<
  typeof ColumnDefinitionCreateResponsePayloadSchema
>;

// ── Update ────────────────────────────────────────────────────────────

// #745: an unknown key is a 400 naming it, not silently dropped.
export const ColumnDefinitionUpdateRequestBodySchema = z
  .object({
    label: nameField("Label").optional(),
    type: ColumnDataTypeEnum.optional(),
    description: descriptionField().nullable().optional(),
    validationPattern: z.string().nullable().optional(),
    validationMessage: descriptionField("Validation message")
      .nullable()
      .optional(),
    canonicalFormat: z.string().nullable().optional(),
    geoRole: GeoRoleSchema.nullable().optional(),
    scale: scaleField().optional(),
    unitCurrency: CurrencyCodeSchema.nullable().optional(),
    unitBuiltin: BuiltinUnitKeySchema.nullable().optional(),
    unitOrgUnitId: z.string().nullable().optional(),
  })
  .strict()
  .superRefine(refineNumberFields);

export type ColumnDefinitionUpdateRequestBody = z.infer<
  typeof ColumnDefinitionUpdateRequestBodySchema
>;

export const ColumnDefinitionUpdateResponsePayloadSchema = z.object({
  columnDefinition: ColumnDefinitionSchema,
  warnings: z.array(z.string()).optional(),
  /** #1349: entities whose stored values a change should re-check, but a
   *  running job held when the edit saved. Empty when nothing was skipped. */
  revalidation: z.object({ pendingEntityIds: z.array(z.string()) }),
});

export type ColumnDefinitionUpdateResponsePayload = z.infer<
  typeof ColumnDefinitionUpdateResponsePayloadSchema
>;

// ── Impact ───────────────────────────────────────────────────────────

export const ColumnDefinitionImpactResponsePayloadSchema = z.object({
  fieldMappings: z.number(),
  refFieldMappings: z.number(),
  entityRecords: z.number(),
});

export type ColumnDefinitionImpactResponsePayload = z.infer<
  typeof ColumnDefinitionImpactResponsePayloadSchema
>;

// ── Delete ───────────────────────────────────────────────────────────

export const ColumnDefinitionDeleteResponsePayloadSchema = z.object({
  id: z.string(),
});

export type ColumnDefinitionDeleteResponsePayload = z.infer<
  typeof ColumnDefinitionDeleteResponsePayloadSchema
>;
