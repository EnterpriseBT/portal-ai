/**
 * The `openai-compatible` connection type (#1176): any server speaking the
 * OpenAI chat-completions API, typically in the cluster (vLLM, TGI, Ollama, a
 * gateway). An entry's `structuredOutput` picks the mode: `native` sends a
 * JSON schema, `json` asks for a JSON object and the AI SDK validates it.
 * Reasoning has no common wire form, and the server caches prefixes itself,
 * so both are dropped. A stream asks for usage (`stream_options.include_usage`):
 * without it the server sends none, and `ai.usage` logs no token counts.
 */
import { createOpenAICompatible } from "@ai-sdk/openai-compatible";

import type { AiConnection } from "../../config/ai-catalog.config.js";
import { droppedSettings } from "./drops.js";
import type { ProviderAdapter, ProviderOptionsMapper } from "./types.js";

type CompatibleConnection = Extract<
  AiConnection,
  { type: "openai-compatible" }
>;

const mapper: Pick<ProviderOptionsMapper, "reasoning" | "cacheMarker"> = {
  reasoning: () => null,
  cacheMarker: () => null,
};

export const openAiCompatibleAdapter: ProviderAdapter<CompatibleConnection> = {
  build(connection, options) {
    const apiKey = connection.apiKeyEnv
      ? options.env[connection.apiKeyEnv]
      : undefined;
    const provider = createOpenAICompatible({
      name: connection.id,
      baseURL: connection.baseURL,
      ...(apiKey ? { apiKey } : {}),
      supportsStructuredOutputs: options.structuredOutput === "native",
      includeUsage: true,
      ...(options.fetch ? { fetch: options.fetch } : {}),
    });
    return (model) => provider(model);
  },
  mapper: {
    ...mapper,
    drops: (entry) => droppedSettings("openai-compatible", mapper, entry),
  },
};
