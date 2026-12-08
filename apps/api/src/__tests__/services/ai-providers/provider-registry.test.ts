/**
 * The provider registry (#1176): one SDK provider per connection, built on
 * first use (#579) and memoized; each connection type's options mapper; and
 * the rule that operator endpoints never go through guardedFetch.
 * Spec cases 9, 11 and 12 (this slice: anthropic).
 */
import { describe, it, expect, afterEach } from "@jest/globals";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { AI_MODEL_ROLES } from "@portalai/core/registries";

import {
  resolveAiConfig,
  setAiConfigForTesting,
  type AiCatalogEntry,
} from "../../../config/ai-catalog.config.js";
import { buildAnthropicSettings } from "../../../services/ai-providers/anthropic.provider.js";
import { ProviderRegistry } from "../../../services/ai-providers/provider-registry.js";
import { anthropicText, stubEndpoint } from "./stub-endpoint.js";

const providersDir = join(
  dirname(fileURLToPath(import.meta.url)),
  "../../../services/ai-providers"
);

const config = resolveAiConfig({}).config;
const entry = (id: string): AiCatalogEntry =>
  config.catalog.find((e) => e.id === id)!;

afterEach(() => {
  ProviderRegistry.setFetchForTesting(undefined);
  setAiConfigForTesting(undefined);
});

describe("ProviderRegistry (case 9)", () => {
  it("builds nothing until a model is asked for", () => {
    ProviderRegistry.setFetchForTesting(undefined);
    expect(ProviderRegistry.builtCount()).toBe(0);
  });

  it("builds one provider per connection, whatever the model", () => {
    ProviderRegistry.languageModel(entry("claude-sonnet-4-6"), config);
    ProviderRegistry.languageModel(entry("claude-haiku-4-5-20251001"), config);
    ProviderRegistry.languageModel(entry("claude-opus-4-8"), config);
    expect(ProviderRegistry.builtCount()).toBe(1);
  });

  it("serves each entry's model string", () => {
    const model = ProviderRegistry.languageModel(
      entry("claude-haiku-4-5-20251001"),
      config
    ) as { modelId: string };
    expect(model.modelId).toBe("claude-haiku-4-5-20251001");
  });

  it("builds without an API key (the key is only needed to call)", () => {
    expect(() =>
      ProviderRegistry.languageModel(entry("claude-sonnet-4-6"), config)
    ).not.toThrow();
  });

  it("rebuilds after setFetchForTesting, and the new provider uses that fetch", async () => {
    ProviderRegistry.languageModel(entry("claude-sonnet-4-6"), config);
    const saved = process.env.ANTHROPIC_API_KEY;
    process.env.ANTHROPIC_API_KEY = "sk-stub";
    const stub = stubEndpoint(() => anthropicText("hi"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    expect(ProviderRegistry.builtCount()).toBe(0);
    const model = ProviderRegistry.languageModel(
      entry("claude-sonnet-4-6"),
      config
    ) as unknown as { doGenerate: (o: unknown) => Promise<unknown> };
    await model.doGenerate({
      prompt: [{ role: "user", content: [{ type: "text", text: "p" }] }],
    });
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0].host).toBe("api.anthropic.com");
    expect(stub.requests[0].headers["x-api-key"]).toBe("sk-stub");
    if (saved === undefined) delete process.env.ANTHROPIC_API_KEY;
    else process.env.ANTHROPIC_API_KEY = saved;
  });

  it("refuses a connection type with no adapter yet, by name", () => {
    const bedrock = resolveAiConfig({
      AI_CONNECTIONS: JSON.stringify([
        { id: "aws", type: "bedrock", region: "us-east-1" },
      ]),
      AI_MODEL_CATALOG: JSON.stringify([
        ...config.catalog,
        {
          id: "b",
          connection: "aws",
          model: "us.anthropic.claude-sonnet-4-6",
          displayName: "B",
          roles: [...AI_MODEL_ROLES],
          capabilities: {
            tools: true,
            streaming: true,
            structuredOutput: "native",
            contextTokens: 200000,
          },
        },
      ]),
    }).config;
    const b = bedrock.catalog.find((e) => e.id === "b")!;
    expect(() => ProviderRegistry.languageModel(b, bedrock)).toThrow(
      'No provider adapter for connection type "bedrock".'
    );
  });
});

describe("buildAnthropicSettings (#567 gateway seam)", () => {
  const env = { KEY: "sk-test" };

  it("reads the key from the variable the connection names", () => {
    const settings = buildAnthropicSettings(
      { id: "a", type: "anthropic", apiKeyEnv: "KEY" },
      { env }
    );
    expect(settings.apiKey).toBe("sk-test");
    expect("baseURL" in settings).toBe(false);
    expect("fetch" in settings).toBe(false);
  });

  it("passes baseURL through when set", () => {
    expect(
      buildAnthropicSettings(
        {
          id: "a",
          type: "anthropic",
          apiKeyEnv: "KEY",
          baseURL: "https://gateway.example.internal/v1",
        },
        { env }
      ).baseURL
    ).toBe("https://gateway.example.internal/v1");
  });

  it("carries ANTHROPIC_BASE_URL onto the implicit connection", () => {
    const implicit = resolveAiConfig({
      ANTHROPIC_BASE_URL: "https://gateway.example.internal/v1",
    }).config.connections.get("anthropic")!;
    expect(
      buildAnthropicSettings(implicit as never, {
        env: { ANTHROPIC_API_KEY: "k" },
      })
    ).toEqual({
      apiKey: "k",
      baseURL: "https://gateway.example.internal/v1",
    });
  });
});

describe("options mappers (case 11)", () => {
  const sonnet = entry("claude-sonnet-4-6");

  it.each([
    [
      "anthropic",
      {
        reasoning: {
          anthropic: { thinking: { type: "adaptive" }, effort: "high" },
        },
        cache5m: {
          anthropic: { cacheControl: { type: "ephemeral", ttl: "5m" } },
        },
        cache1h: {
          anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } },
        },
        drops: [],
      },
    ],
  ] as const)("%s", (type, expected) => {
    const mapper = ProviderRegistry.mapper(type);
    expect(mapper.reasoning("high", sonnet)).toEqual(expected.reasoning);
    expect(mapper.cacheMarker("5m", sonnet)).toEqual(expected.cache5m);
    expect(mapper.cacheMarker("1h", sonnet)).toEqual(expected.cache1h);
    expect(mapper.drops(sonnet)).toEqual(expected.drops);
  });

  it("reports no drop warnings for the default catalog", () => {
    expect(ProviderRegistry.dropWarnings(config)).toEqual([]);
  });
});

describe("operator endpoints (case 12)", () => {
  it("no ai-providers file imports guarded-fetch", () => {
    const files = readdirSync(providersDir).filter((f) => f.endsWith(".ts"));
    expect(files.length).toBeGreaterThan(0);
    for (const file of files) {
      expect(readFileSync(join(providersDir, file), "utf8")).not.toMatch(
        /guarded-fetch/
      );
    }
  });
});
