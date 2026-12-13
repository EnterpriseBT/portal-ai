/**
 * The `vertex` connection type (#1176): Google Vertex AI. A model whose id
 * starts `claude-` goes to Vertex's Anthropic endpoint, with Anthropic's
 * thinking, effort and cache markers (all sent as-is); any other goes to
 * Gemini, which caches prefixes implicitly and takes a thinking budget.
 * Credentials: the JSON service-account key in `credentialsJsonEnv`, else
 * Application Default Credentials (a workload identity, a metadata server).
 */
import { createVertex } from "@ai-sdk/google-vertex";
import { createVertexAnthropic } from "@ai-sdk/google-vertex/anthropic";

import type {
  AiCatalogEntry,
  AiConnection,
} from "../../config/ai-catalog.config.js";
import type { AiReasoning } from "../../config/ai-models.config.js";
import { anthropicMapper } from "./anthropic.provider.js";
import { droppedSettings } from "./drops.js";
import type {
  ModelFactory,
  ProviderAdapter,
  ProviderBuildOptions,
  ProviderOptionsMapper,
} from "./types.js";

type VertexConnection = Extract<AiConnection, { type: "vertex" }>;
type GoogleAuthOptions = NonNullable<
  NonNullable<Parameters<typeof createVertex>[0]>["googleAuthOptions"]
>;

const isClaude = (model: string) => model.startsWith("claude-");

/** Gemini thinking budgets (tokens) per reasoning level; every 2.5+ model
 *  takes up to 24,576. */
export const GEMINI_THINKING_BUDGET: Record<AiReasoning, number> = {
  low: 1_024,
  medium: 8_192,
  high: 16_384,
  max: 24_576,
};

/** Google auth for the connection: its key file, else ADC; a test client
 *  when one is injected. */
export function vertexAuthOptions(
  connection: VertexConnection,
  options: Pick<ProviderBuildOptions, "env" | "googleAuthClient">
): GoogleAuthOptions {
  if (options.googleAuthClient) {
    return { authClient: options.googleAuthClient as never };
  }
  const json = connection.credentialsJsonEnv
    ? options.env[connection.credentialsJsonEnv]
    : undefined;
  return json ? { credentials: JSON.parse(json) } : {};
}

const mapper: Pick<ProviderOptionsMapper, "reasoning" | "cacheMarker"> = {
  reasoning: (reasoning, entry: AiCatalogEntry) =>
    isClaude(entry.model)
      ? anthropicMapper.reasoning(reasoning, entry)
      : entry.capabilities.reasoning
        ? {
            google: {
              thinkingConfig: {
                thinkingBudget: GEMINI_THINKING_BUDGET[reasoning],
              },
            },
          }
        : null,
  cacheMarker: (ttl, entry) =>
    isClaude(entry.model) ? anthropicMapper.cacheMarker(ttl, entry) : null,
};

export const vertexAdapter: ProviderAdapter<VertexConnection> = {
  build(connection, options) {
    const settings = {
      project: connection.project,
      location: connection.location,
      googleAuthOptions: vertexAuthOptions(connection, options),
      ...(options.fetch ? { fetch: options.fetch } : {}),
    };
    let gemini: ReturnType<typeof createVertex> | undefined;
    let claude: ReturnType<typeof createVertexAnthropic> | undefined;
    const factory: ModelFactory = (model) =>
      isClaude(model)
        ? (claude ??= createVertexAnthropic(settings))(model)
        : (gemini ??= createVertex(settings))(model);
    return factory;
  },
  mapper: {
    ...mapper,
    drops: (entry) => droppedSettings("vertex", mapper, entry),
  },
};
