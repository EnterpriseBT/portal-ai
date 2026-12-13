/**
 * Splits an AI credential request body (#1181) into what is stored encrypted
 * (`secrets`), the plain settings columns, and a masked hint for display.
 * Nothing secret reaches the hint or an error message.
 */

import type {
  AiCredentialCreateBody,
  AiCredentialReplaceBody,
} from "@portalai/core/contracts";

/** The encrypted part of a credential, by provider. */
export type AiCredentialSecrets =
  | { apiKey: string }
  | { accessKeyId: string; secretAccessKey: string }
  | { serviceAccountJson: string };

export interface AiCredentialSettings {
  region: string | null;
  resourceName: string | null;
  location: string | null;
  project: string | null;
}

export interface AiCredentialFields {
  secrets: AiCredentialSecrets;
  keyHint: string;
  settings: AiCredentialSettings;
}

/** A body that parsed but can't be used. The message is safe to return. */
export class AiCredentialFieldsError extends Error {
  override readonly name = "AiCredentialFieldsError" as const;
}

const NO_SETTINGS: AiCredentialSettings = {
  region: null,
  resourceName: null,
  location: null,
  project: null,
};

/** Keys shorter than this show no tail: four characters of a short key
 *  give away most or all of it. */
const MIN_KEY_LENGTH_FOR_HINT = 16;

const lastFour = (value: string): string =>
  value.length < MIN_KEY_LENGTH_FOR_HINT ? "…" : `…${value.slice(-4)}`;

const VERTEX_FILE_ERROR =
  "That file isn't a Google Cloud service account key. Download a JSON key for the service account and choose it again.";

function readServiceAccount(json: string): {
  project: string;
  clientEmail: string;
} {
  let parsed: unknown;
  try {
    parsed = JSON.parse(json);
  } catch {
    throw new AiCredentialFieldsError(VERTEX_FILE_ERROR);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    throw new AiCredentialFieldsError(VERTEX_FILE_ERROR);
  }
  const file = parsed as Record<string, unknown>;
  const text = (key: string) =>
    typeof file[key] === "string" && (file[key] as string).length > 0
      ? (file[key] as string)
      : null;
  const project = text("project_id");
  const clientEmail = text("client_email");
  if (
    file.type !== "service_account" ||
    !project ||
    !clientEmail ||
    !text("private_key")
  ) {
    throw new AiCredentialFieldsError(VERTEX_FILE_ERROR);
  }
  return { project, clientEmail };
}

export function credentialFieldsFromBody(
  body: AiCredentialCreateBody | AiCredentialReplaceBody
): AiCredentialFields {
  switch (body.provider) {
    case "anthropic":
    case "openai":
    case "openai-compatible":
      return {
        secrets: { apiKey: body.apiKey },
        keyHint: lastFour(body.apiKey),
        settings: NO_SETTINGS,
      };
    case "azure":
      return {
        secrets: { apiKey: body.apiKey },
        keyHint: lastFour(body.apiKey),
        settings: { ...NO_SETTINGS, resourceName: body.resourceName },
      };
    case "bedrock":
      return {
        secrets: {
          accessKeyId: body.accessKeyId,
          secretAccessKey: body.secretAccessKey,
        },
        keyHint: lastFour(body.accessKeyId),
        settings: { ...NO_SETTINGS, region: body.region },
      };
    case "vertex": {
      const { project, clientEmail } = readServiceAccount(
        body.serviceAccountJson
      );
      return {
        secrets: { serviceAccountJson: body.serviceAccountJson },
        keyHint: clientEmail,
        settings: { ...NO_SETTINGS, location: body.location, project },
      };
    }
  }
}
