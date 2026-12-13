import { z } from "zod";

import {
  AiAccountSchema,
  AiConnectionTypeSchema,
  AiModelRoleSchema,
} from "../registries/ai-model-roles.js";

/**
 * The org's AI model settings (#1179): `GET` / `PATCH
 * /api/organization/ai-models`.
 */

/** A saved choice for a role: a catalog model on an explicit account. The
 *  org's own account names the credential it runs on (#1181). */
export const AiModelSelectionSchema = z
  .object({
    modelId: z.string().min(1),
    account: AiAccountSchema,
    credentialId: z.string().min(1).optional(),
  })
  .strict()
  .refine((s) => (s.account === "org") === (s.credentialId !== undefined), {
    message: "credentialId is required for the org's account and only there",
    path: ["credentialId"],
  });
export type AiModelSelection = z.infer<typeof AiModelSelectionSchema>;

/** A catalog model as offered for a role. `retiresOn` is the catalog's
 *  deprecation date (ISO), `null` when it isn't deprecated. */
export const AiModelChoiceSchema = z.object({
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  retiresOn: z.string().nullable(),
  /** The provider serving the model (#1180), named by `AI_PROVIDER_NAMES`. */
  provider: AiConnectionTypeSchema,
});
export type AiModelChoice = z.infer<typeof AiModelChoiceSchema>;

/** Why a saved choice isn't serving: the install doesn't offer it for the
 *  role, it is retired, or the org's plan doesn't include it. On the org's
 *  own account (#1181), `credential_unavailable`: the account can't serve
 *  the role (a rejected or missing key, a plan or install that no longer
 *  allows it, a model the account can't run), and the role fails closed
 *  rather than running on the platform's account. */
export const AiModelFallbackReasonSchema = z.enum([
  "not_in_install",
  "retired",
  "not_in_plan",
  "credential_unavailable",
]);
export type AiModelFallbackReason = z.infer<typeof AiModelFallbackReasonSchema>;

/** Why the org's own account can't serve a role, when the fallback is
 *  `credential_unavailable` (#1181), in the order they're checked: the
 *  install doesn't allow the provider, the plan doesn't include own
 *  accounts, the account is gone, the account can't run the role's model,
 *  its saved key can't be decrypted (the installation's encryption keys
 *  changed), or the provider rejected its key. The settings and the failed
 *  call say the same thing from it. */
export const AiOrgAccountProblemSchema = z.enum([
  "not_allowed",
  "not_entitled",
  "missing",
  "model_unavailable",
  "unreadable",
  "rejected",
]);
export type AiOrgAccountProblem = z.infer<typeof AiOrgAccountProblemSchema>;

export const OrganizationAiModelRoleSchema = z.object({
  role: AiModelRoleSchema,
  name: z.string(),
  description: z.string(),
  /** What the role sends to its model (#1180). */
  sends: z.string(),
  /** The install's default for the role; always allowed on every plan. */
  default: AiModelChoiceSchema,
  /** The saved choice as stored; `null` when the role follows its default.
   *  `displayName` is `null` when the saved model has left the catalog, so
   *  the section shows its id (#1180). */
  selected: z
    .object({
      modelId: z.string().min(1),
      account: AiAccountSchema,
      /** The org credential, on the org's account (#1181). */
      credentialId: z.string().nullable(),
      /** The org credential's name; null on the platform's account, or when
       *  the credential is gone. */
      accountName: z.string().nullable(),
      displayName: z.string().nullable(),
    })
    .nullable(),
  /** What the role's next call will run on. When `fallback` is
   *  `credential_unavailable`, what would run once the account is usable:
   *  the role runs on nothing until then. */
  effective: AiModelChoiceSchema.extend({
    account: AiAccountSchema,
    credentialId: z.string().nullable(),
    accountName: z.string().nullable(),
  }),
  /** Set only when a saved choice isn't serving. Computed, never stored: the
   *  saved choice serves again once the plan or install allows it. */
  fallback: z
    .object({
      reason: AiModelFallbackReasonSchema,
      /** Set with `credential_unavailable` only: why the account can't
       *  serve the role. */
      accountProblem: AiOrgAccountProblemSchema.optional(),
    })
    .nullable(),
  /** What the org's plan offers for the role, the default first. */
  choices: z.array(AiModelChoiceSchema),
  /** Models the platform offers for the role that the plan leaves out,
   *  in catalog order (#1180). */
  excluded: z.array(AiModelChoiceSchema),
  /** The models the role can run on the org's own accounts (#1181): every
   *  catalog entry for the role whose provider the org may use, own-account
   *  only models included, in catalog order. Empty without the plan's
   *  entitlement. Each entry's `provider` matches it to a credential. */
  orgChoices: z.array(AiModelChoiceSchema),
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
