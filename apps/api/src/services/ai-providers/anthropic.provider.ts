/**
 * The `anthropic` connection type (#1176): Anthropic's API, or a gateway
 * that speaks it (`baseURL`, #567). Carries today's reasoning and cache
 * markers unchanged.
 */
import { createAnthropic } from "@ai-sdk/anthropic";

import type { AiConnection } from "../../config/ai-catalog.config.js";
import { droppedSettings } from "./drops.js";
import type {
  ProviderAdapter,
  ProviderBuildOptions,
  ProviderOptionsMapper,
} from "./types.js";

type AnthropicConnection = Extract<AiConnection, { type: "anthropic" }>;
type AnthropicSettings = NonNullable<Parameters<typeof createAnthropic>[0]>;

/** Anthropic's API, sent explicitly: left unset, the SDK would read
 *  `ANTHROPIC_BASE_URL` from the process and send the key there (#1176). */
export const ANTHROPIC_API_BASE_URL = "https://api.anthropic.com/v1";

/** The SDK settings for an Anthropic connection: its key from the variable
 *  it names, and its `baseURL`, else Anthropic's API. The implicit connection
 *  already carries `ANTHROPIC_BASE_URL` as its `baseURL`. */
export function buildAnthropicSettings(
  connection: AnthropicConnection,
  options: Pick<ProviderBuildOptions, "env" | "fetch">
): AnthropicSettings {
  return {
    apiKey: options.env[connection.apiKeyEnv],
    baseURL: connection.baseURL ?? ANTHROPIC_API_BASE_URL,
    ...(options.fetch ? { fetch: options.fetch } : {}),
  };
}

/** Anthropic's options; Vertex's Claude models take them as-is. Thinking
 *  and effort only for an entry the operator declares as reasoning: a Claude
 *  model without adaptive thinking refuses them, so a role's reasoning on it
 *  is dropped (and named at boot) rather than failing every call. */
export const anthropicMapper: Pick<
  ProviderOptionsMapper,
  "reasoning" | "cacheMarker"
> = {
  reasoning: (reasoning, entry) =>
    entry.capabilities.reasoning
      ? { anthropic: { thinking: { type: "adaptive" }, effort: reasoning } }
      : null,
  cacheMarker: (ttl) => ({
    anthropic: { cacheControl: { type: "ephemeral", ttl } },
  }),
};

export const anthropicAdapter: ProviderAdapter<AnthropicConnection> = {
  build(connection, options) {
    const provider = createAnthropic(
      buildAnthropicSettings(connection, options)
    );
    return (model) => provider(model);
  },
  mapper: {
    ...anthropicMapper,
    drops: (entry) => droppedSettings("anthropic", anthropicMapper, entry),
  },
};
