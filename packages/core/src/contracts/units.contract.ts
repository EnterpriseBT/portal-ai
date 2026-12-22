import { z } from "zod";

import { OrgUnitSchema } from "../models/unit.model.js";
import { keyField, nameField } from "./text-limits.contract.js";

/**
 * Org units (#1349): `/api/units`. An organization's own named units, beside
 * the built-ins in `registries/units.ts`. A key is what columns, queries and
 * formulas name, so it can't change once created.
 */

export const UNIT_SUFFIX_MAX_LENGTH = 16;

const suffixField = () =>
  z
    .string()
    .trim()
    .min(1, "Suffix is required")
    .max(
      UNIT_SUFFIX_MAX_LENGTH,
      `Suffix must be ${UNIT_SUFFIX_MAX_LENGTH} characters or fewer`
    );

export const UnitCreateRequestBodySchema = z
  .object({
    key: keyField().regex(
      /^[a-z][a-z0-9_]*$/,
      "Use lowercase letters, numbers and underscores, starting with a letter"
    ),
    label: nameField("Label"),
    suffix: suffixField(),
  })
  .strict();
export type UnitCreateRequestBody = z.infer<typeof UnitCreateRequestBodySchema>;

export const UnitUpdateRequestBodySchema = z
  .object({
    label: nameField("Label").optional(),
    suffix: suffixField().optional(),
  })
  .strict();
export type UnitUpdateRequestBody = z.infer<typeof UnitUpdateRequestBodySchema>;

export const UnitListQuerySchema = z
  .object({
    search: z.string().optional(),
    limit: z.coerce.number().int().min(1).max(200).optional(),
    offset: z.coerce.number().int().min(0).optional(),
  })
  .strict();
export type UnitListQuery = z.infer<typeof UnitListQuerySchema>;

export const UnitListResponsePayloadSchema = z.object({
  units: z.array(OrgUnitSchema),
  total: z.number().int().nonnegative(),
});
export type UnitListResponsePayload = z.infer<
  typeof UnitListResponsePayloadSchema
>;

export const UnitResponsePayloadSchema = z.object({ unit: OrgUnitSchema });
export type UnitResponsePayload = z.infer<typeof UnitResponsePayloadSchema>;

/** What uses a unit, in a delete refusal. Columns the caller can't read are
 *  only counted, so the refusal never reveals their names. */
export const UnitInUseDetailsSchema = z.object({
  referrers: z.array(
    z.object({
      type: z.literal("column_definition"),
      id: z.string(),
      name: z.string(),
    })
  ),
  hiddenCount: z.number().int().nonnegative(),
});
export type UnitInUseDetails = z.infer<typeof UnitInUseDetailsSchema>;
