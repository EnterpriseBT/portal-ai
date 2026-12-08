/**
 * The provider seam (#1176): each connection type is one adapter that builds
 * its AI SDK provider from a connection and maps the role settings that are
 * provider-specific (reasoning, prompt-cache markers) into its options.
 * Only files in this folder import a provider package.
 */
import type { generateText, LanguageModel } from "ai";

import type {
  AiCatalogEntry,
  AiConnection,
} from "../../config/ai-catalog.config.js";
import type { AiReasoning } from "../../config/ai-models.config.js";

/** The AI SDK's per-call / per-message provider options. */
export type ProviderOptions = NonNullable<
  Parameters<typeof generateText>[0]["providerOptions"]
>;

export type CacheTtl = "5m" | "1h";

/** The part of a google-auth-library client Vertex uses. */
export interface GoogleAuthClient {
  getAccessToken(): Promise<{ token?: string | null }>;
}

export interface ProviderOptionsMapper {
  /** Provider options for a role's reasoning on `entry`, or null when the
   *  type drops it. */
  reasoning(
    reasoning: AiReasoning,
    entry: AiCatalogEntry
  ): ProviderOptions | null;
  /** The per-message cache marker for `ttl`, or null when the provider caches
   *  automatically or not at all (then no markers are written). */
  cacheMarker(ttl: CacheTtl, entry: AiCatalogEntry): ProviderOptions | null;
  /** Boot warnings for settings this type drops for `entry` under its roles. */
  drops(entry: AiCatalogEntry): string[];
}

export interface ProviderBuildOptions {
  /** The process env, where the connection's named secrets live. */
  env: Readonly<Record<string, string | undefined>>;
  /** Set only under test; operator endpoints use the global fetch. */
  fetch?: typeof globalThis.fetch;
  /** Set only under test: a Google auth client standing in for the key file
   *  or ADC, so no token request leaves the process. */
  googleAuthClient?: GoogleAuthClient;
  /** The entry's structured-output mode (openai-compatible builds one
   *  provider per mode). */
  structuredOutput: AiCatalogEntry["capabilities"]["structuredOutput"];
}

/** A connection's SDK provider: a model string → a language model. */
export type ModelFactory = (model: string) => LanguageModel;

export interface ProviderAdapter<C extends AiConnection = AiConnection> {
  build(connection: C, options: ProviderBuildOptions): ModelFactory;
  mapper: ProviderOptionsMapper;
}
