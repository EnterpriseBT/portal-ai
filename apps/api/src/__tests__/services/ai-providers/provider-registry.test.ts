/**
 * The provider registry (#1176): one SDK provider per connection, built on
 * first use (#579) and memoized; each connection type's options mapper; and
 * the rule that operator endpoints never go through guardedFetch.
 * Spec cases 9–12, every connection type.
 */
import { describe, it, expect, afterEach } from "@jest/globals";
import { readdirSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

import { AI_CONNECTION_TYPES } from "@portalai/core/registries";

import {
  resolveAiConfig,
  setAiConfigForTesting,
  type AiCatalogEntry,
} from "../../../config/ai-catalog.config.js";
import { buildAnthropicSettings } from "../../../services/ai-providers/anthropic.provider.js";
import { buildBedrockSettings } from "../../../services/ai-providers/bedrock.provider.js";
import {
  GEMINI_THINKING_BUDGET,
  vertexAuthOptions,
} from "../../../services/ai-providers/vertex.provider.js";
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

  it("has an adapter for every connection type", () => {
    for (const type of AI_CONNECTION_TYPES) {
      expect(() => ProviderRegistry.mapper(type)).not.toThrow();
    }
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
    expect(settings.baseURL).toBe("https://api.anthropic.com/v1");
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
    expect(m.reasoning("high", reasons)).toEqual({
      anthropic: { thinking: { type: "adaptive" }, effort: "high" },
    });
    expect(m.cacheMarker("5m", base)).toEqual({
      anthropic: { cacheControl: { type: "ephemeral", ttl: "5m" } },
    });
    expect(m.cacheMarker("1h", base)).toEqual({
      anthropic: { cacheControl: { type: "ephemeral", ttl: "1h" } },
    });
    expect(m.drops(reasons)).toEqual([]);
  });

  it("anthropic: no thinking for an entry declared as not reasoning, named at boot", () => {
    const m = ProviderRegistry.mapper("anthropic");
    expect(m.reasoning("high", plain)).toBeNull();
    expect(m.drops(plain)).toEqual([
      `Model "claude-sonnet-4-6" (anthropic connection "anthropic") drops: chart_codegen reasoning (high).`,
    ]);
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

  const on = (model: string, reasoning: boolean) => ({
    ...base,
    model,
    capabilities: { ...base.capabilities, reasoning },
  });

  it("bedrock: Claude gets adaptive thinking with effort and a default cache point", () => {
    const m = ProviderRegistry.mapper("bedrock");
    const claude = on("us.anthropic.claude-sonnet-4-6", true);
    expect(m.reasoning("max", claude)).toEqual({
      bedrock: {
        reasoningConfig: { type: "adaptive", maxReasoningEffort: "max" },
      },
    });
    expect(
      m.reasoning("max", on("us.anthropic.claude-sonnet-4-6", false))
    ).toBeNull();
    expect(m.cacheMarker("1h", claude)).toEqual({
      bedrock: { cachePoint: { type: "default" } },
    });
    expect(m.drops(claude)).toEqual([
      `Model "claude-sonnet-4-6" (bedrock connection "anthropic") drops: agent 1h cache TTL (sent at Bedrock's default).`,
    ]);
  });

  it("bedrock: another model gets effort only when it reasons, and no cache point", () => {
    const m = ProviderRegistry.mapper("bedrock");
    expect(m.reasoning("low", on("amazon.nova-pro-v1:0", true))).toEqual({
      bedrock: { reasoningConfig: { maxReasoningEffort: "low" } },
    });
    expect(m.reasoning("low", on("amazon.nova-pro-v1:0", false))).toBeNull();
    expect(m.cacheMarker("5m", on("amazon.nova-pro-v1:0", true))).toBeNull();
  });

  it("vertex: Claude takes Anthropic's options; Gemini a thinking budget and no marker", () => {
    const m = ProviderRegistry.mapper("vertex");
    const claude = on("claude-sonnet-4-6", true);
    expect(m.reasoning("high", claude)).toEqual(
      ProviderRegistry.mapper("anthropic").reasoning("high", claude)
    );
    expect(m.reasoning("high", on("claude-sonnet-4-6", false))).toBeNull();
    expect(m.cacheMarker("1h", claude)).toEqual(
      ProviderRegistry.mapper("anthropic").cacheMarker("1h", claude)
    );
    expect(m.drops(claude)).toEqual([]);
    const gemini = on("gemini-2.5-pro", true);
    for (const level of ["low", "medium", "high", "max"] as const) {
      expect(m.reasoning(level, gemini)).toEqual({
        google: {
          thinkingConfig: { thinkingBudget: GEMINI_THINKING_BUDGET[level] },
        },
      });
    }
    expect(m.reasoning("high", on("gemini-2.5-pro", false))).toBeNull();
    expect(m.cacheMarker("5m", gemini)).toBeNull();
  });

  it("default catalog: only Haiku's chart_codegen reasoning is dropped", () => {
    expect(ProviderRegistry.dropWarnings(config)).toEqual([
      `Model "claude-haiku-4-5-20251001" (anthropic connection "anthropic") drops: chart_codegen reasoning (high).`,
    ]);
  });
});

describe("cloud credentials", () => {
  const bedrock = {
    id: "aws",
    type: "bedrock" as const,
    region: "eu-west-1",
  };

  it("bedrock: signs with the named keys when the connection names them", () => {
    const settings = buildBedrockSettings(
      {
        ...bedrock,
        accessKeyIdEnv: "ID",
        secretAccessKeyEnv: "SECRET",
        sessionTokenEnv: "TOKEN",
      },
      { env: { ID: "AKID", SECRET: "s", TOKEN: "t" } }
    );
    expect(settings).toEqual({
      region: "eu-west-1",
      accessKeyId: "AKID",
      secretAccessKey: "s",
      sessionToken: "t",
    });
  });

  it("bedrock: otherwise uses the default AWS chain, resolved per request (not at build)", () => {
    const settings = buildBedrockSettings(bedrock, { env: {} });
    expect(settings.region).toBe("eu-west-1");
    expect(settings.accessKeyId).toBeUndefined();
    expect(typeof settings.credentialProvider).toBe("function");
  });

  const vertex = {
    id: "gc",
    type: "vertex" as const,
    project: "p",
    location: "us-east5",
  };

  it("vertex: reads the key file from the variable the connection names", () => {
    const key = { type: "service_account", client_email: "a@b" };
    expect(
      vertexAuthOptions(
        { ...vertex, credentialsJsonEnv: "KEY" },
        { env: { KEY: JSON.stringify(key) } }
      )
    ).toEqual({ credentials: key });
  });

  it("vertex: otherwise uses Application Default Credentials", () => {
    expect(vertexAuthOptions(vertex, { env: {} })).toEqual({});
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
