/**
 * The `bedrock` connection type (#1176): Amazon Bedrock's Converse API.
 * Credentials come from the key variables the connection names, else the
 * default AWS chain (an ECS task role, an EKS pod identity, a profile).
 *
 * Claude models (`…anthropic.…`, an inference-profile id) get adaptive
 * thinking with effort, which the SDK sends as Anthropic's request fields,
 * and a `cachePoint` after the system prompt. Bedrock caches tools ahead of
 * the system prompt, so that point covers the tool block too (the SDK writes
 * no point on a tool). Points go out at Bedrock's default TTL, so a role's
 * 1-hour TTL is reported as dropped.
 */
import { createAmazonBedrock } from "@ai-sdk/amazon-bedrock";
import { defaultProvider } from "@aws-sdk/credential-provider-node";

import type {
  AiCatalogEntry,
  AiConnection,
} from "../../config/ai-catalog.config.js";
import { AI_ROLE_SETTINGS } from "../../config/ai-models.config.js";
import { droppedSettings } from "./drops.js";
import type {
  ProviderAdapter,
  ProviderBuildOptions,
  ProviderOptionsMapper,
} from "./types.js";

type BedrockConnection = Extract<AiConnection, { type: "bedrock" }>;
type BedrockSettings = NonNullable<Parameters<typeof createAmazonBedrock>[0]>;

const isClaude = (entry: AiCatalogEntry) => entry.model.includes("anthropic.");

/** The SDK settings: named keys when the connection names them, else the
 *  default AWS credential chain, resolved per request. */
export function buildBedrockSettings(
  connection: BedrockConnection,
  options: Pick<ProviderBuildOptions, "env" | "fetch">
): BedrockSettings {
  const fetch = options.fetch ? { fetch: options.fetch } : {};
  if (connection.accessKeyIdEnv && connection.secretAccessKeyEnv) {
    const sessionToken = connection.sessionTokenEnv
      ? options.env[connection.sessionTokenEnv]
      : undefined;
    return {
      region: connection.region,
      accessKeyId: options.env[connection.accessKeyIdEnv],
      secretAccessKey: options.env[connection.secretAccessKeyEnv],
      ...(sessionToken ? { sessionToken } : {}),
      ...fetch,
    };
  }
  const chain = defaultProvider();
  return {
    region: connection.region,
    credentialProvider: async () => {
      const c = await chain();
      return {
        accessKeyId: c.accessKeyId,
        secretAccessKey: c.secretAccessKey,
        ...(c.sessionToken ? { sessionToken: c.sessionToken } : {}),
      };
    },
    ...fetch,
  };
}

const mapper: Pick<ProviderOptionsMapper, "reasoning" | "cacheMarker"> = {
  reasoning: (reasoning, entry) =>
    !entry.capabilities.reasoning
      ? null
      : isClaude(entry)
        ? {
            bedrock: {
              reasoningConfig: {
                type: "adaptive",
                maxReasoningEffort: reasoning,
              },
            },
          }
        : { bedrock: { reasoningConfig: { maxReasoningEffort: reasoning } } },
  cacheMarker: (_ttl, entry) =>
    isClaude(entry) ? { bedrock: { cachePoint: { type: "default" } } } : null,
};

/** Roles of `entry` whose cache asks for a 1-hour TTL. */
function oneHourRoles(entry: AiCatalogEntry): string[] {
  return entry.roles.filter(
    (role) => AI_ROLE_SETTINGS[role].cache?.prefixTtl === "1h"
  );
}

export const bedrockAdapter: ProviderAdapter<BedrockConnection> = {
  build(connection, options) {
    const provider = createAmazonBedrock(
      buildBedrockSettings(connection, options)
    );
    return (model) => provider(model);
  },
  mapper: {
    ...mapper,
    drops: (entry) =>
      droppedSettings(
        "bedrock",
        mapper,
        entry,
        isClaude(entry)
          ? oneHourRoles(entry).map(
              (role) => `${role} 1h cache TTL (sent at Bedrock's default)`
            )
          : []
      ),
  },
};
