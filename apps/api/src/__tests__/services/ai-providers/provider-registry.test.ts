/**
 * The provider registry (#1176): one SDK provider per connection, built on
 * first use (#579) and memoized; each connection type's options mapper; and
 * the rule that operator endpoints never go through guardedFetch.
 * Spec cases 9–12 (anthropic, openai, azure, openai-compatible).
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

describe("openai-compatible structured-output modes (case 10)", () => {
  const capabilities = (structuredOutput: string) => ({
    tools: true,
    streaming: true,
    structuredOutput,
    contextTokens: 128000,
  });
  const twoModes = resolveAiConfig({
    AI_CONNECTIONS: JSON.stringify([
      { id: "gw", type: "openai-compatible", baseURL: "http://gw.test/v1" },
    ]),
    AI_MODEL_CATALOG: JSON.stringify([
      ...config.catalog,
      {
        id: "native-a",
        connection: "gw",
        model: "a",
        displayName: "A",
        roles: ["view_filter_suggester"],
        capabilities: capabilities("native"),
      },
      {
        id: "native-b",
        connection: "gw",
        model: "b",
        displayName: "B",
        roles: ["view_filter_suggester"],
        capabilities: capabilities("native"),
      },
      {
        id: "json-c",
        connection: "gw",
        model: "c",
        displayName: "C",
        roles: ["view_filter_suggester"],
        capabilities: capabilities("json"),
      },
    ]),
  }).config;
  const of = (id: string) => twoModes.catalog.find((e) => e.id === id)!;

  it("builds one provider per mode on a connection", () => {
    ProviderRegistry.languageModel(of("native-a"), twoModes);
    ProviderRegistry.languageModel(of("native-b"), twoModes);
    expect(ProviderRegistry.builtCount()).toBe(1);
    ProviderRegistry.languageModel(of("json-c"), twoModes);
    expect(ProviderRegistry.builtCount()).toBe(2);
  });

  it("declares structured outputs only for the native mode", () => {
    const native = ProviderRegistry.languageModel(of("native-a"), twoModes) as {
      supportsStructuredOutputs?: boolean;
    };
    const json = ProviderRegistry.languageModel(of("json-c"), twoModes) as {
      supportsStructuredOutputs?: boolean;
    };
    expect(native.supportsStructuredOutputs).toBe(true);
    expect(json.supportsStructuredOutputs).toBe(false);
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
  const base = entry("claude-sonnet-4-6");
  const reasons = {
    ...base,
    capabilities: { ...base.capabilities, reasoning: true },
  };
  const plain = {
    ...base,
    capabilities: { ...base.capabilities, reasoning: false },
  };

  it("anthropic: thinking and effort, an ephemeral marker per TTL, no drops", () => {
    const m = ProviderRegistry.mapper("anthropic");
    expect(m.reasoning("high", base)).toEqual({
      anthropic: { thinking: { type: "adaptive" }, effort: "high" },
    });
    expect(m.cacheMarker("5m", base)).toEqual({
      anthropic: { cacheControl: { type: "ephemeral", ttl: "5m" } },
    });
    expect(m.cacheMarker("1h", base)).toEqual({
      anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } },
    });
    expect(m.drops(base)).toEqual([]);
  });

  it.each<["openai" | "azure", "openai" | "azure"]>([
    ["openai", "openai"],
    ["azure", "azure"],
  ])(
    "%s: reasoningEffort only when the entry reasons, max as high, no cache marker",
    (type, key) => {
      const m = ProviderRegistry.mapper(type);
      expect(m.reasoning("medium", reasons)).toEqual({
        [key]: { reasoningEffort: "medium", forceReasoning: true },
      });
      expect(m.reasoning("max", reasons)).toEqual({
        [key]: { reasoningEffort: "high", forceReasoning: true },
      });
      expect(m.reasoning("high", plain)).toBeNull();
      expect(m.cacheMarker("5m", reasons)).toBeNull();
      expect(m.cacheMarker("1h", reasons)).toBeNull();
    }
  );

  it("openai-compatible: no reasoning, no cache marker", () => {
    const m = ProviderRegistry.mapper("openai-compatible");
    expect(m.reasoning("high", reasons)).toBeNull();
    expect(m.cacheMarker("1h", reasons)).toBeNull();
  });

  it("drops: one line per entry naming each setting the type can't send", () => {
    expect(ProviderRegistry.mapper("openai").drops(plain)).toEqual([
      `Model "claude-sonnet-4-6" (openai connection "anthropic") drops: agent prompt-cache markers, chart_codegen reasoning (high), chart_codegen prompt-cache markers.`,
    ]);
    expect(ProviderRegistry.mapper("openai").drops(reasons)).toEqual([
      `Model "claude-sonnet-4-6" (openai connection "anthropic") drops: agent prompt-cache markers, chart_codegen prompt-cache markers.`,
    ]);
    const extractOnly = { ...plain, roles: ["view_filter_suggester" as const] };
    expect(
      ProviderRegistry.mapper("openai-compatible").drops(extractOnly)
    ).toEqual([]);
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
