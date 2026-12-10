import { z } from "zod";

import {
  AiAccountSchema,
  AiModelRoleSchema,
} from "../registries/ai-model-roles.js";

/**
 * The org's AI model settings (#1179): `GET` / `PATCH
 * /api/organization/ai-models`.
 */

/** A saved choice for a role: a catalog model on an explicit account. */
export const AiModelSelectionSchema = z
  .object({
    modelId: z.string().min(1),
    account: AiAccountSchema,
  })
  .strict();
export type AiModelSelection = z.infer<typeof AiModelSelectionSchema>;

/** A catalog model as offered for a role. `retiresOn` is the catalog's
 *  deprecation date (ISO), `null` when it isn't deprecated. */
export const AiModelChoiceSchema = z.object({
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  retiresOn: z.string().nullable(),
});
export type AiModelChoice = z.infer<typeof AiModelChoiceSchema>;

/** Why a saved choice isn't serving: the install doesn't offer it for the
 *  role, it is retired, or the org's plan doesn't include it. */
export const AiModelFallbackReasonSchema = z.enum([
  "not_in_install",
  "retired",
  "not_in_plan",
]);
export type AiModelFallbackReason = z.infer<typeof AiModelFallbackReasonSchema>;

export const OrganizationAiModelRoleSchema = z.object({
  role: AiModelRoleSchema,
  name: z.string(),
  description: z.string(),
  /** The install's default for the role; always allowed on every plan. */
  default: AiModelChoiceSchema,
  /** The saved choice as stored; `null` when the role follows its default. */
  selected: AiModelSelectionSchema.nullable(),
  /** What the role's next call will run on. */
  effective: AiModelChoiceSchema.extend({ account: AiAccountSchema }),
  /** Set only when a saved choice isn't serving. Computed, never stored: the
   *  saved choice serves again once the plan or install allows it. */
  fallback: z.object({ reason: AiModelFallbackReasonSchema }).nullable(),
  /** What the org's plan offers for the role, the default first. */
  choices: z.array(AiModelChoiceSchema),
});
export type OrganizationAiModelRole = z.infer<
  typeof OrganizationAiModelRoleSchema
>;

/** All six roles, in `AI_MODEL_ROLES` order. */
export const OrganizationAiModelsGetResponsePayloadSchema = z.object({
  roles: z.array(OrganizationAiModelRoleSchema),
});
export type OrganizationAiModelsGetResponsePayload = z.infer<
  typeof OrganizationAiModelsGetResponsePayloadSchema
>;

/** Change one or more roles at once; `null` resets a role to its default.
 *  Applied all-or-nothing. */
export const OrganizationAiModelsPatchRequestBodySchema = z
  .object({
    selections: z.partialRecord(
      AiModelRoleSchema,
      AiModelSelectionSchema.nullable()
    ),
  })
  .strict()
  .refine((b) => Object.keys(b.selections).length > 0, {
    message: "selections must name at least one role",
    path: ["selections"],
  });
export type OrganizationAiModelsPatchRequestBody = z.infer<
  typeof OrganizationAiModelsPatchRequestBodySchema
>;

export const OrganizationAiModelsPatchResponsePayloadSchema =
  OrganizationAiModelsGetResponsePayloadSchema;
export type OrganizationAiModelsPatchResponsePayload =
  OrganizationAiModelsGetResponsePayload;
