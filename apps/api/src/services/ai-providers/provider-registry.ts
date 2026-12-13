/**
 * One SDK provider per connection (#1176), built on first use and memoized,
 * so an install that never calls a model creates no vendor client (#579).
 * Operator endpoints are reached with the global fetch, never guardedFetch:
 * they are configured by the operator, and an in-cluster endpoint is the
 * point of a residency install.
 */
import type { LanguageModel } from "ai";

import type { AiConnectionType } from "@portalai/core/registries";

import {
  entryConnection,
  getAiConfig,
  type AiCatalogEntry,
  type AiConfig,
  type AiConnection,
} from "../../config/ai-catalog.config.js";
import { anthropicAdapter } from "./anthropic.provider.js";
import { azureAdapter } from "./azure.provider.js";
import { bedrockAdapter } from "./bedrock.provider.js";
import { openAiCompatibleAdapter } from "./openai-compatible.provider.js";
import { openAiAdapter } from "./openai.provider.js";
import { vertexAdapter } from "./vertex.provider.js";
import type {
  GoogleAuthClient,
  ModelFactory,
  ProviderAdapter,
  ProviderBuildOptions,
  ProviderOptionsMapper,
} from "./types.js";

const ADAPTERS: Partial<Record<AiConnectionType, ProviderAdapter>> = {
  anthropic: anthropicAdapter as ProviderAdapter,
  openai: openAiAdapter as ProviderAdapter,
  azure: azureAdapter as ProviderAdapter,
  "openai-compatible": openAiCompatibleAdapter as ProviderAdapter,
  bedrock: bedrockAdapter as ProviderAdapter,
  vertex: vertexAdapter as ProviderAdapter,
};

const factories = new Map<string, ModelFactory>();
let testFetch: typeof globalThis.fetch | undefined;
let testGoogleAuth: GoogleAuthClient | undefined;
const testMappers = new Map<AiConnectionType, ProviderOptionsMapper>();

function adapter(type: AiConnectionType): ProviderAdapter {
  const found = ADAPTERS[type];
  if (!found) {
    throw new Error(`No provider adapter for connection type "${type}".`);
  }
  return found;
}

/** The adapter for a connection type. #1181's `OrgClientCache` builds org
 *  clients with it, outside this registry's memo. */
export function providerAdapter(type: AiConnectionType): ProviderAdapter {
  return adapter(type);
}

/** The test-only build options in effect (a stub fetch, a Google auth
 *  client), so org clients reach the same stubs. Empty outside tests. */
export function testBuildOptions(): Pick<
  ProviderBuildOptions,
  "fetch" | "googleAuthClient"
> {
  return {
    ...(testFetch ? { fetch: testFetch } : {}),
    ...(testGoogleAuth ? { googleAuthClient: testGoogleAuth } : {}),
  };
}

export class ProviderRegistry {
  /** The language model serving `entry`, on its connection's provider. */
  static languageModel(
    entry: AiCatalogEntry,
    config: AiConfig = getAiConfig()
  ): LanguageModel {
    const connection: AiConnection = entryConnection(entry, config);
    const mode = entry.capabilities.structuredOutput;
    const key =
      connection.type === "openai-compatible"
        ? `${connection.id}\u0000${mode}`
        : connection.id;
    let factory = factories.get(key);
    if (!factory) {
      factory = adapter(connection.type).build(connection, {
        env: process.env,
        structuredOutput: mode,
        ...(testFetch ? { fetch: testFetch } : {}),
        ...(testGoogleAuth ? { googleAuthClient: testGoogleAuth } : {}),
      });
      factories.set(key, factory);
    }
    return factory(entry.model);
  }

  /** How `type` maps reasoning and cache markers. */
  static mapper(type: AiConnectionType): ProviderOptionsMapper {
    return testMappers.get(type) ?? adapter(type).mapper;
  }

  /** Boot warnings: each setting a connection type drops, per entry. */
  static dropWarnings(config: AiConfig): string[] {
    return config.catalog.flatMap((entry) => {
      const type = entryConnection(entry, config).type;
      return ADAPTERS[type] ? ProviderRegistry.mapper(type).drops(entry) : [];
    });
  }

  /** How many providers have been built (tests). */
  static builtCount(): number {
    return factories.size;
  }

  /** Tests: every provider built after this uses `fetch`; clears the memo. */
  static setFetchForTesting(fetch: typeof globalThis.fetch | undefined): void {
    testFetch = fetch;
    factories.clear();
  }

  /** Tests: Vertex providers built after this authenticate with `client`;
   *  clears the memo. */
  static setGoogleAuthForTesting(client: GoogleAuthClient | undefined): void {
    testGoogleAuth = client;
    factories.clear();
  }

  /** Tests: serve `type`'s options from `mapper` (undefined restores it). */
  static setMapperForTesting(
    type: AiConnectionType,
    mapper: ProviderOptionsMapper | undefined
  ): void {
    if (mapper) testMappers.set(type, mapper);
    else testMappers.delete(type);
  }
}
