import { z } from "zod";

/** Non-empty without `minLength`, which some providers' structured output
 *  rejects (#1176): zod still validates it; JSON schema doesn't carry it. */
const nonEmpty = (s: string): boolean => s.length > 0;

/**
 * Response schema the interpretation LLM must conform to for column
 * classification. Consumers validate the model's structured output through
 * this schema before mapping into `ColumnClassification[]`.
 *
 * `confidence` is unconstrained at the schema level — Anthropic's
 * structured-output validator rejects `minimum`/`maximum` on number types,
 * so the [0, 1] contract lives in the prompt and is enforced via a clamp
 * on receipt.
 *
 * Portable across providers (#1176): no unions but `T | null`, no optional
 * fields, no length or number bounds. An absent rationale is `null`.
 */
export const ClassifierResponseSchema = z.object({
  classifications: z.array(
    z.object({
      sourceHeader: z.string().refine(nonEmpty, "Expected a non-empty header"),
      columnDefinitionId: z
        .string()
        .refine(nonEmpty, "Expected a non-empty id")
        .nullable(),
      confidence: z.number(),
      rationale: z.string().nullable(),
    })
  ),
});

export type ClassifierResponse = z.infer<typeof ClassifierResponseSchema>;

/**
 * Response schema for the narrow axis-name recommender sub-call. Validates
 * `{ name, confidence }` before mapping into `RecordsAxisNameSuggestion`.
 * See note on `ClassifierResponseSchema` re: unconstrained `confidence`.
 */
export const AxisNameRecommenderResponseSchema = z.object({
  name: z.string().refine(nonEmpty, "Expected a non-empty name"),
  confidence: z.number(),
});

export type AxisNameRecommenderResponse = z.infer<
  typeof AxisNameRecommenderResponseSchema
>;
