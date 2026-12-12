/**
 * Language models on an org's own provider account (#1181).
 *
 * The platform's clients live in `ProviderRegistry`, one per connection and
 * built from the process env. An org's client is built from the org's
 * credential instead, by the same adapter, and kept here: keyed by the
 * credential's id and version, so a Replace misses the cache and a delete
 * evicts it. Nothing here writes the registry's memo, and nothing reads
 * `process.env`, so one org's key can't serve another org or the platform.
 *
 * The operator's connection still decides where the request goes: its base
 * URL stays (an org supplies keys and account settings, never a URL). The
 * org's settings replace the connection's account fields: Bedrock's region,
 * Azure's resource (clearing an operator base URL), Vertex's project and
 * location.
 */
import {
  wrapLanguageModel,
  type LanguageModel,
  type LanguageModelMiddleware,
} from "ai";

import type { AiConnectionType } from "@portalai/core/registries";

import {
  entryConnection,
  getAiConfig,
  type AiCatalogEntry,
  type AiConfig,
  type AiConnection,
} from "../../config/ai-catalog.config.js";
import type { AiCredentialSecrets } from "../../utils/ai-credential-fields.util.js";
import {
  redactSecrets,
  secretValues,
} from "../../utils/secret-redaction.util.js";
import { providerAdapter, testBuildOptions } from "./provider-registry.js";
import type { ModelFactory } from "./types.js";

/** A credential loaded for a call: its row's fields and decrypted secret. */
export interface LoadedCredential {
  id: string;
  version: number;
  name: string;
  provider: AiConnectionType;
  region: string | null;
  resourceName: string | null;
  location: string | null;
  project: string | null;
  secrets: AiCredentialSecrets;
}

/** The env names an org client reads its secrets from. Fixed, so a missing
 *  secret is a missing value, never a fallback to an ambient identity
 *  (the AWS chain, Google ADC). */
const ORG_ENV = {
  apiKey: "PORTALAI_ORG_API_KEY",
  accessKeyId: "PORTALAI_ORG_AWS_ACCESS_KEY_ID",
  secretAccessKey: "PORTALAI_ORG_AWS_SECRET_ACCESS_KEY",
  credentialsJson: "PORTALAI_ORG_GOOGLE_CREDENTIALS_JSON",
} as const;

function secret<K extends string>(
  secrets: AiCredentialSecrets,
  field: K
): string {
  const value = (secrets as Record<string, unknown>)[field];
  if (typeof value !== "string" || value.length === 0) {
    throw new Error(`The credential has no ${field}.`);
  }
  return value;
}

/** The connection and env an org client is built from: the operator's
 *  connection with the org's account settings, and only the org's secrets. */
export function orgBuildInputs(
  connection: AiConnection,
  credential: LoadedCredential
): { connection: AiConnection; env: Record<string, string> } {
  if (connection.type !== credential.provider) {
    throw new Error(
      `A ${credential.provider} credential can't serve a ${connection.type} connection.`
    );
  }
  const s = credential.secrets;
  switch (connection.type) {
    case "anthropic":
    case "openai":
    case "openai-compatible": {
      const next = { ...connection, apiKeyEnv: ORG_ENV.apiKey };
      // The operator's OpenAI organization belongs to the operator's account.
      if (next.type === "openai") delete next.organization;
      return {
        connection: next,
        env: { [ORG_ENV.apiKey]: secret(s, "apiKey") },
      };
    }
    case "azure": {
      if (!credential.resourceName) {
        throw new Error("The credential has no Azure resource name.");
      }
      const { baseURL: _baseURL, ...rest } = connection;
      return {
        connection: {
          ...rest,
          resourceName: credential.resourceName,
          apiKeyEnv: ORG_ENV.apiKey,
        },
        env: { [ORG_ENV.apiKey]: secret(s, "apiKey") },
      };
    }
    case "bedrock": {
      if (!credential.region) {
        throw new Error("The credential has no AWS region.");
      }
      const { sessionTokenEnv: _sessionTokenEnv, ...rest } = connection;
      return {
        connection: {
          ...rest,
          region: credential.region,
          accessKeyIdEnv: ORG_ENV.accessKeyId,
          secretAccessKeyEnv: ORG_ENV.secretAccessKey,
        },
        env: {
          [ORG_ENV.accessKeyId]: secret(s, "accessKeyId"),
          [ORG_ENV.secretAccessKey]: secret(s, "secretAccessKey"),
        },
      };
    }
    case "vertex": {
      if (!credential.project || !credential.location) {
        throw new Error(
          "The credential has no Google Cloud project or location."
        );
      }
      return {
        connection: {
          ...connection,
          project: credential.project,
          location: credential.location,
          credentialsJsonEnv: ORG_ENV.credentialsJson,
        },
        env: { [ORG_ENV.credentialsJson]: secret(s, "serviceAccountJson") },
      };
    }
  }
}

const factories = new Map<string, ModelFactory>();

/**
 * The model with every error it throws or streams scrubbed of the
 * credential's secrets, in place, before the SDK, a log line, a caller or
 * a tool result sees it (#1181): a provider may echo the key it refused.
 */
export function scrubbing(
  model: LanguageModel,
  secrets: AiCredentialSecrets
): LanguageModel {
  if (typeof model === "string") return model;
  const values = secretValues(secrets);
  const scrub = (err: unknown) => redactSecrets(err, values);
  const middleware: LanguageModelMiddleware = {
    specificationVersion: "v3",
    wrapGenerate: async ({ doGenerate }) => {
      try {
        return await doGenerate();
      } catch (err) {
        throw scrub(err);
      }
    },
    wrapStream: async ({ doStream }) => {
      let result;
      try {
        result = await doStream();
      } catch (err) {
        throw scrub(err);
      }
      return {
        ...result,
        stream: result.stream.pipeThrough(
          new TransformStream({
            transform(part, controller) {
              // redactSecrets scrubs an object in place but returns a new
              // string, so keep what it returns.
              controller.enqueue(
                part.type === "error"
                  ? { ...part, error: scrub(part.error) }
                  : part
              );
            },
          })
        ),
      };
    },
  };
  return wrapLanguageModel({
    model: model as Parameters<typeof wrapLanguageModel>[0]["model"],
    middleware,
  });
}

export class OrgClientCache {
  static readonly MAX = 500;

  /** The language model serving `entry` on the org's own account. */
  static languageModel(
    entry: AiCatalogEntry,
    credential: LoadedCredential,
    config: AiConfig = getAiConfig()
  ): LanguageModel {
    const operatorConnection = entryConnection(entry, config);
    const mode = entry.capabilities.structuredOutput;
    const key = `${credential.id}\u0000${credential.version}\u0000${operatorConnection.id}\u0000${mode}`;
    let factory = factories.get(key);
    if (factory) {
      // Most recently used goes last.
      factories.delete(key);
      factories.set(key, factory);
    } else {
      const { connection, env } = orgBuildInputs(
        operatorConnection,
        credential
      );
      factory = providerAdapter(connection.type).build(connection, {
        env,
        structuredOutput: mode,
        ...testBuildOptions(),
      });
      factories.set(key, factory);
      while (factories.size > OrgClientCache.MAX) {
        factories.delete(factories.keys().next().value!);
      }
    }
    return scrubbing(factory(entry.model), credential.secrets);
  }

  /** A one-off model for a credential that isn't saved yet (the save-time
   *  test): built the same way, never cached. */
  static uncachedLanguageModel(
    entry: AiCatalogEntry,
    credential: LoadedCredential,
    config: AiConfig = getAiConfig()
  ): LanguageModel {
    const { connection, env } = orgBuildInputs(
      entryConnection(entry, config),
      credential
    );
    return scrubbing(
      providerAdapter(connection.type).build(connection, {
        env,
        structuredOutput: entry.capabilities.structuredOutput,
        ...testBuildOptions(),
      })(entry.model),
      credential.secrets
    );
  }

  /** Drops every client built for the credential (Replace, delete). */
  static evict(credentialId: string): void {
    const prefix = `${credentialId}\u0000`;
    for (const key of [...factories.keys()]) {
      if (key.startsWith(prefix)) factories.delete(key);
    }
  }

  /** How many org clients are held (tests). */
  static size(): number {
    return factories.size;
  }

  /** Tests: forget every org client. */
  static clearForTesting(): void {
    factories.clear();
  }
}
