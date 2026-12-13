/**
 * The `openai` connection type (#1176): OpenAI's API (the Responses API,
 * the SDK's default). OpenAI caches prompt prefixes automatically, so no
 * cache marker is written.
 */
import { createOpenAI } from "@ai-sdk/openai";

import type {
  AiCatalogEntry,
  AiConnection,
} from "../../config/ai-catalog.config.js";
import type { AiReasoning } from "../../config/ai-models.config.js";
import { droppedSettings } from "./drops.js";
import type {
  ProviderAdapter,
  ProviderOptions,
  ProviderOptionsMapper,
} from "./types.js";

type OpenAiConnection = Extract<AiConnection, { type: "openai" }>;

/** OpenAI's effort levels stop at high. */
export const openAiEffort = (reasoning: AiReasoning) =>
  reasoning === "max" ? "high" : reasoning;

/**
 * The OpenAI-family mapper, under `key`. Reasoning goes out only when the
 * entry declares it, with `forceReasoning` so the catalog decides rather than
 * the SDK's list of model names (an Azure deployment can be called anything).
 */
export function openAiFamilyMapper(
  type: string,
  key: "openai" | "azure"
): ProviderOptionsMapper {
  const mapper: Pick<ProviderOptionsMapper, "reasoning" | "cacheMarker"> = {
    reasoning: (reasoning, entry: AiCatalogEntry): ProviderOptions | null =>
      entry.capabilities.reasoning
        ? {
            [key]: {
              reasoningEffort: openAiEffort(reasoning),
              forceReasoning: true,
            },
          }
        : null,
    cacheMarker: () => null,
  };
  return { ...mapper, drops: (entry) => droppedSettings(type, mapper, entry) };
}

/** OpenAI's API, sent explicitly: left unset, the SDK would read
 *  `OPENAI_BASE_URL` from the process and send the key there (#1176). */
export const OPENAI_API_BASE_URL = "https://api.openai.com/v1";

export const openAiAdapter: ProviderAdapter<OpenAiConnection> = {
  build(connection, options) {
    const provider = createOpenAI({
      apiKey: options.env[connection.apiKeyEnv],
      baseURL: connection.baseURL ?? OPENAI_API_BASE_URL,
      ...(connection.organization
        ? { organization: connection.organization }
        : {}),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    return (model) => provider(model);
  },
  mapper: openAiFamilyMapper("openai", "openai"),
};
