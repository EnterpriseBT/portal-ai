import { z } from "zod";

import {
  AiConnectionTypeSchema,
  AiModelRoleSchema,
} from "../registries/ai-model-roles.js";
import { nameField } from "./text-limits.contract.js";

/**
 * An org's saved AI provider credentials (#1181): `GET` / `POST
 * /api/organization/ai-credentials`, `PUT` / `DELETE …/:id`.
 *
 * Secrets go in and never come out: responses carry a masked `keyHint`
 * only. Each body variant is `.strict()`, so a stray field is a 400 naming
 * it rather than a value the route drops.
 */

/** A required secret; `missing` is what the form and the API's 400 say
 *  when it's empty. */
const secret = (missing: string) =>
  z
    .string()
    .trim()
    .min(1, missing)
    .max(4096, "That's longer than any key we accept");
const name = nameField("Name");
const PROVIDER = { error: "Choose a provider" };

const apiKeyFields = { apiKey: secret("Enter the key") };
const azureFields = {
  apiKey: secret("Enter the key"),
  /** The Azure OpenAI resource: `https://<resourceName>.openai.azure.com`. */
  resourceName: z
    .string()
    .min(1, "Enter the resource name")
    .regex(
      /^[a-z0-9][a-z0-9-]{0,62}[a-z0-9]$/,
      "Use the resource name only, in lowercase letters, numbers and hyphens"
    ),
};
const bedrockFields = {
  accessKeyId: z
    .string()
    .trim()
    .min(1, "Enter the access key ID")
    .regex(/^[A-Z0-9]{16,128}$/, "That isn't an AWS access key ID"),
  secretAccessKey: secret("Enter the secret access key"),
  region: z
    .string()
    .min(1, "Enter the region")
    .regex(/^[a-z]{2}(-[a-z]+)+-\d$/, "Use an AWS region, such as us-east-1"),
};
const vertexFields = {
  /** The service account key file's contents; parsed by the API. */
  serviceAccountJson: z
    .string()
    .trim()
    .min(2, "Add the service account key file")
    .max(16_384, "That's larger than a service account key file"),
  location: z
    .string()
    .min(1, "Enter the location")
    .regex(
      /^[a-z]+(-[a-z0-9]+)+$/,
      "Use a Google Cloud location, such as us-central1"
    ),
};

export const AiCredentialCreateBodySchema = z.discriminatedUnion(
  "provider",
  [
    z
      .object({ provider: z.literal("anthropic"), name, ...apiKeyFields })
      .strict(),
    z.object({ provider: z.literal("openai"), name, ...apiKeyFields }).strict(),
    z
      .object({
        provider: z.literal("openai-compatible"),
        name,
        ...apiKeyFields,
      })
      .strict(),
    z.object({ provider: z.literal("azure"), name, ...azureFields }).strict(),
    z
      .object({ provider: z.literal("bedrock"), name, ...bedrockFields })
      .strict(),
    z.object({ provider: z.literal("vertex"), name, ...vertexFields }).strict(),
  ],
  PROVIDER
);
export type AiCredentialCreateBody = z.infer<
  typeof AiCredentialCreateBodySchema
>;

/** Replace keeps the credential's provider and name: the same secret and
 *  setting fields as create, without `name`. `provider` must match the
 *  stored one (the route checks). */
export const AiCredentialReplaceBodySchema = z.discriminatedUnion(
  "provider",
  [
    z.object({ provider: z.literal("anthropic"), ...apiKeyFields }).strict(),
    z.object({ provider: z.literal("openai"), ...apiKeyFields }).strict(),
    z
      .object({ provider: z.literal("openai-compatible"), ...apiKeyFields })
      .strict(),
    z.object({ provider: z.literal("azure"), ...azureFields }).strict(),
    z.object({ provider: z.literal("bedrock"), ...bedrockFields }).strict(),
    z.object({ provider: z.literal("vertex"), ...vertexFields }).strict(),
  ],
  PROVIDER
);
export type AiCredentialReplaceBody = z.infer<
  typeof AiCredentialReplaceBodySchema
>;

export const AiCredentialStatusSchema = z.enum(["active", "rejected"]);
export type AiCredentialStatus = z.infer<typeof AiCredentialStatusSchema>;

/** Why a credential can't be used: a fixed cause, never the provider's
 *  text. The first six come from a test call or a live call; `undecryptable`
 *  means the stored secret can't be read under the install's keys. */
export const AiCredentialRejectionSchema = z.enum([
  "invalid_key",
  "no_model_access",
  "out_of_credit",
  "rate_limited",
  "unreachable",
  "below_capability_floor",
  "undecryptable",
]);
export type AiCredentialRejection = z.infer<typeof AiCredentialRejectionSchema>;

/** What each cause means, in the user's words. The API's test refusal and
 *  Settings' status line both read it; the provider's own text never
 *  surfaces. */
export const AI_CREDENTIAL_REJECTION_COPY: Record<
  AiCredentialRejection,
  string
> = {
  invalid_key:
    "The provider didn't accept this key. Check that it's correct and still active.",
  no_model_access:
    "This account can't use the models this installation offers for the provider.",
  out_of_credit: "The provider account is out of credit or over its quota.",
  rate_limited:
    "The provider is limiting requests from this account. Try again in a minute.",
  unreachable: "We couldn't reach the provider. Try again.",
  below_capability_floor: "This model can't do what the feature needs.",
  undecryptable: "The saved key can't be read. Replace it with a new key.",
};

/** How many provider accounts one organization can save. */
export const AI_CREDENTIAL_LIMIT = 20;

export const AiCredentialSchema = z.object({
  id: z.string(),
  name: z.string(),
  provider: AiConnectionTypeSchema,
  /** Non-secret settings, by provider. */
  region: z.string().nullable(),
  resourceName: z.string().nullable(),
  location: z.string().nullable(),
  project: z.string().nullable(),
  /** Masked: e.g. "…4f2a"; for Vertex, the service account's email. */
  keyHint: z.string(),
  status: AiCredentialStatusSchema,
  rejectedReason: AiCredentialRejectionSchema.nullable(),
  rejectedAt: z.number().nullable(),
  /** Roles whose selection names this credential. */
  usedBy: z.array(AiModelRoleSchema),
  created: z.number(),
  updated: z.number().nullable(),
});
export type AiCredential = z.infer<typeof AiCredentialSchema>;

export const AiCredentialsListResponsePayloadSchema = z.object({
  credentials: z.array(AiCredentialSchema),
  /** Providers this org may save credentials for: BYO policy ∩ tier
   *  entitlement. */
  providers: z.array(AiConnectionTypeSchema),
  entitled: z.boolean(),
});
export type AiCredentialsListResponsePayload = z.infer<
  typeof AiCredentialsListResponsePayloadSchema
>;

export const AiCredentialResponsePayloadSchema = z.object({
  credential: AiCredentialSchema,
});
export type AiCredentialResponsePayload = z.infer<
  typeof AiCredentialResponsePayloadSchema
>;
