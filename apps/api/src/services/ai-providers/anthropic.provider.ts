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

/** The SDK settings for an Anthropic connection: its key from the variable
 *  it names, and its `baseURL` when set (else the SDK default). */
export function buildAnthropicSettings(
  connection: AnthropicConnection,
  options: Pick<ProviderBuildOptions, "env" | "fetch">
): AnthropicSettings {
  return {
    apiKey: options.env[connection.apiKeyEnv],
    ...(connection.baseURL ? { baseURL: connection.baseURL } : {}),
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
