import { z } from "zod";

import {
  IsoDateSchema,
  PERIOD_SET_KEY_PATTERN,
  PeriodSetDefinitionSchema,
  PeriodSetSchema,
} from "../models/period-set.model.js";
import { keyField, nameField } from "./text-limits.contract.js";

/**
 * Period sets (#1350): `/api/organization/period-sets`. Reads are open to
 * every member; writes need the `org.write` permission.
 */

export const PeriodSetCreateRequestSchema = z
  .object({
    key: keyField().regex(
      PERIOD_SET_KEY_PATTERN,
      "Use lowercase letters, digits and _, starting with a letter"
    ),
    name: nameField(),
    definition: PeriodSetDefinitionSchema,
    isFiscalYear: z.boolean().optional(),
  })
  .strict();
export type PeriodSetCreateRequest = z.infer<
  typeof PeriodSetCreateRequestSchema
>;

/** A key is fixed once a set exists, so it isn't accepted here. */
export const PeriodSetUpdateRequestSchema = z
  .object({
    name: nameField().optional(),
    definition: PeriodSetDefinitionSchema.optional(),
    isFiscalYear: z.boolean().optional(),
  })
  .strict();
export type PeriodSetUpdateRequest = z.infer<
  typeof PeriodSetUpdateRequestSchema
>;

/** `GET /:id/periods`: the periods overlapping `[from, to]`, at most 500. */
export const PeriodSetPeriodsQuerySchema = z
  .object({
    from: IsoDateSchema.optional(),
    to: IsoDateSchema.optional(),
  })
  .strict()
  .refine((q) => !q.from || !q.to || q.from <= q.to, {
    message: "from must be on or before to",
    path: ["to"],
  });
export type PeriodSetPeriodsQuery = z.infer<typeof PeriodSetPeriodsQuerySchema>;

export const GeneratedPeriodSchema = z.object({
  name: z.string(),
  ordinal: z.number().int(),
  fiscalYear: z.number().int(),
  start: z.string(),
  end: z.string(),
});

export const PeriodSetSummarySchema = PeriodSetSchema.and(
  z.object({
    periodCount: z.number().int(),
    firstStart: z.string().nullable(),
    lastEnd: z.string().nullable(),
  })
);
export type PeriodSetSummary = z.infer<typeof PeriodSetSummarySchema>;

export const BuiltinPeriodSetSummarySchema = z.object({
  key: z.string(),
  name: z.string(),
});
export type BuiltinPeriodSetSummary = z.infer<
  typeof BuiltinPeriodSetSummarySchema
>;

export const PeriodSetListResponseSchema = z.object({
  periodSets: z.array(PeriodSetSummarySchema),
  builtins: z.array(BuiltinPeriodSetSummarySchema),
  /** The marked set's key, or `calendar_year` when none is marked. */
  fiscalYearKey: z.string(),
});
export type PeriodSetListResponse = z.infer<typeof PeriodSetListResponseSchema>;

export const PeriodSetGetResponseSchema = z.object({
  periodSet: PeriodSetSchema,
});
export type PeriodSetGetResponse = z.infer<typeof PeriodSetGetResponseSchema>;

export const PeriodSetPeriodsResponseSchema = z.object({
  periods: z.array(GeneratedPeriodSchema),
  /** More periods overlap the window than the 500 returned: narrow it. */
  truncated: z.boolean(),
});
export type PeriodSetPeriodsResponse = z.infer<
  typeof PeriodSetPeriodsResponseSchema
>;

/** What uses a set, in a delete refusal. Referrers the caller can't read are
 *  only counted, so the refusal never reveals their names. */
export const PeriodSetReferrerTypeSchema = z.enum([
  "period_set",
  "pin",
  "curated_view",
]);
export type PeriodSetReferrerType = z.infer<typeof PeriodSetReferrerTypeSchema>;

export const PeriodSetInUseDetailsSchema = z.object({
  referrers: z.array(
    z.object({
      type: PeriodSetReferrerTypeSchema,
      id: z.string(),
      name: z.string(),
    })
  ),
  hiddenCount: z.number().int().nonnegative(),
});
export type PeriodSetInUseDetails = z.infer<typeof PeriodSetInUseDetailsSchema>;

/** A date's period in one set, as `current_time` and `period_lookup` return
 *  it. `period` is null in a gap or outside the generated span. */
export const PeriodResolutionSchema = z.object({
  set: z.string(),
  setName: z.string(),
  fiscalYear: z.boolean(),
  builtin: z.boolean(),
  period: z
    .object({ name: z.string(), start: z.string(), end: z.string() })
    .nullable(),
});
export type PeriodResolution = z.infer<typeof PeriodResolutionSchema>;
