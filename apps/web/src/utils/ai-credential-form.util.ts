import {
  AiCredentialCreateBodySchema,
  AiCredentialReplaceBodySchema,
  type AiCredentialCreateBody,
  type AiCredentialReplaceBody,
} from "@portalai/core/contracts";
import type { AiConnectionType } from "@portalai/core/registries";

import { validateWithSchema, type FormErrors } from "./form-validation.util";

/** A provider account's secret or setting field, as the key dialog asks for
 *  it (#1181). */
export type AiCredentialFieldKey =
  | "apiKey"
  | "resourceName"
  | "accessKeyId"
  | "secretAccessKey"
  | "region"
  | "serviceAccountJson"
  | "location";

export interface AiCredentialFieldDef {
  key: AiCredentialFieldKey;
  label: string;
  /** Typed into a password field, never shown back. */
  secret?: boolean;
  /** Read from a file the user picks (Vertex's key file). */
  file?: boolean;
  helperText?: string;
}

const API_KEY: AiCredentialFieldDef = {
  key: "apiKey",
  label: "API key",
  secret: true,
};

/**
 * What each provider needs (`AiCredentialCreateBodySchema`'s variants): the
 * dialog shows these fields, in this order, for the chosen provider.
 */
export const AI_CREDENTIAL_FIELDS: Record<
  AiConnectionType,
  AiCredentialFieldDef[]
> = {
  anthropic: [API_KEY],
  openai: [API_KEY],
  "openai-compatible": [API_KEY],
  azure: [
    {
      key: "resourceName",
      label: "Resource name",
      helperText: "The name in https://<name>.openai.azure.com",
    },
    API_KEY,
  ],
  bedrock: [
    { key: "accessKeyId", label: "Access key ID" },
    { key: "secretAccessKey", label: "Secret access key", secret: true },
    { key: "region", label: "Region", helperText: "Such as us-east-1" },
  ],
  vertex: [
    {
      key: "serviceAccountJson",
      label: "Service account key file",
      file: true,
      helperText: "The JSON key file you downloaded from Google Cloud",
    },
    { key: "location", label: "Location", helperText: "Such as us-central1" },
  ],
};

/** The fields shown before a provider is chosen. */
export const DEFAULT_CREDENTIAL_FIELDS = [API_KEY];

export const credentialFieldsFor = (provider: string) =>
  AI_CREDENTIAL_FIELDS[provider as AiConnectionType] ??
  DEFAULT_CREDENTIAL_FIELDS;

export type AiCredentialFormValues = {
  provider: string;
  name: string;
} & Record<AiCredentialFieldKey, string>;

export const EMPTY_CREDENTIAL_FORM: AiCredentialFormValues = {
  provider: "",
  name: "",
  apiKey: "",
  resourceName: "",
  accessKeyId: "",
  secretAccessKey: "",
  region: "",
  serviceAccountJson: "",
  location: "",
};

/** The request body for the form: the chosen provider's fields only, and
 *  `name` only when adding. */
const toBody = (form: AiCredentialFormValues, replacing: boolean) => {
  const fields = credentialFieldsFor(form.provider);
  const body: Record<string, string> = { provider: form.provider };
  if (!replacing) body.name = form.name;
  for (const f of fields) body[f.key] = form[f.key];
  return body;
};

/**
 * Validates the form against the core request contract, so the inline
 * errors read as the API's 400 would. Before a provider is chosen, the name
 * and key still validate as an API-key provider's, so an empty submit marks
 * every field it shows.
 */
export function validateCredentialForm(
  form: AiCredentialFormValues,
  replacing: boolean
):
  | {
      success: true;
      data: AiCredentialCreateBody | AiCredentialReplaceBody;
    }
  | { success: false; errors: FormErrors } {
  const schema = replacing
    ? AiCredentialReplaceBodySchema
    : AiCredentialCreateBodySchema;
  const result = validateWithSchema<
    AiCredentialCreateBody | AiCredentialReplaceBody
  >(schema, toBody(form, replacing));
  if (result.success || form.provider) return result;
  const rest = validateWithSchema(
    schema,
    toBody({ ...form, provider: "anthropic" }, replacing)
  );
  return {
    success: false,
    errors: { ...(rest.success ? {} : rest.errors), ...result.errors },
  };
}
