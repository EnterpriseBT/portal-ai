/**
 * Provider wire tests (#1176): each connection type's requests, as sent, to
 * a stub at the connection's host. Calls go through AiService, so the role's
 * settings, cache plan and the registry are all on the path.
 * Spec cases 13–16, every connection type.
 */
import {
  describe,
  it,
  expect,
  beforeEach,
  afterEach,
  jest,
} from "@jest/globals";
import { tool } from "ai";
import { z } from "zod";

import { AI_MODEL_ROLES } from "@portalai/core/registries";

import {
  anthropicText,
  anthropicToolStream,
  bedrockReply,
  bedrockToolStream,
  geminiText,
  geminiToolStream,
  chatText,
  chatToolStream,
  responsesText,
  responsesToolStream,
  json,
  stubEndpoint,
  type RecordedRequest,
  type StubEndpoint,
} from "./stub-endpoint.js";

const logInfo = jest.fn();
jest.unstable_mockModule("../../../utils/logger.util.js", () => ({
  createLogger: () => ({
    info: logInfo,
    warn: jest.fn(),
    error: jest.fn(),
    debug: jest.fn(),
  }),
}));

const { AiService } = await import("../../../services/ai.service.js");
const { ProviderRegistry } =
  await import("../../../services/ai-providers/provider-registry.js");
const { resolveAiConfig, setAiConfigForTesting } =
  await import("../../../config/ai-catalog.config.js");

const KEY_VAR = "STUB_PROVIDER_KEY";

/** Every role on one connection, served by `model`. */
function useConnection(
  connection: Record<string, unknown>,
  model: string,
  capabilities: Record<string, unknown> = {},
  secrets: Record<string, string> = {}
) {
  const env: Record<string, string> = {
    [KEY_VAR]: "stub-key",
    ...secrets,
    AI_CONNECTIONS: JSON.stringify([connection]),
    AI_MODEL_CATALOG: JSON.stringify([
      {
        id: "m",
        connection: connection.id,
        model,
        displayName: "Stub model",
        roles: [...AI_MODEL_ROLES],
        capabilities: {
          tools: true,
          streaming: true,
          structuredOutput: "native",
          contextTokens: 200000,
          reasoning: true,
          ...capabilities,
        },
      },
    ]),
  };
  for (const role of AI_MODEL_ROLES) {
    env[`AI_MODEL_${role.toUpperCase()}`] = "m";
  }
  setAiConfigForTesting(resolveAiConfig(env).config);
}

const lookup = {
  lookup: tool({
    description: "Look something up",
    inputSchema: z.object({ q: z.string() }),
  }),
};

let stub: StubEndpoint;

beforeEach(() => {
  process.env[KEY_VAR] = "stub-key";
});

afterEach(() => {
  ProviderRegistry.setFetchForTesting(undefined);
  setAiConfigForTesting(undefined);
  delete process.env[KEY_VAR];
});

describe("anthropic", () => {
  const ANTHROPIC = {
    id: "gw",
    type: "anthropic",
    apiKeyEnv: KEY_VAR,
    baseURL: "https://anthropic-stub.test/v1",
  };

  beforeEach(() => {
    useConnection(ANTHROPIC, "claude-sonnet-4-6");
  });

  it("sends generateText to the connection's host with its key, and parses the reply", async () => {
    stub = stubEndpoint(() => anthropicText("hello"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = await AiService.generateText({
      role: "chart_codegen",
      system: "sys",
      prompt: "p",
    });
    expect(result.text).toBe("hello");
    expect(stub.requests).toHaveLength(1);
    expect(stub.requests[0].url).toBe(
      "https://anthropic-stub.test/v1/messages"
    );
    expect(stub.requests[0].headers["x-api-key"]).toBe("stub-key");
    expect(stub.requests[0].body.model).toBe("claude-sonnet-4-6");
  });

  it("streams a tool call", async () => {
    stub = stubEndpoint(() => anthropicToolStream("lookup", { q: "x" }));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = AiService.stream({
      role: "agent",
      system: "sys",
      messages: [{ role: "user", content: "find x" }],
      tools: lookup,
    });
    const calls = await result.toolCalls;
    expect(calls.map((c) => [c.toolName, c.input])).toEqual([
      ["lookup", { q: "x" }],
    ]);
    expect(stub.requests[0].body.stream).toBe(true);
  });

  it("sends generateObject with the schema natively and parses the object", async () => {
    stub = stubEndpoint(() => anthropicText('{"answer":"a"}'));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = await AiService.generateObject({
      role: "view_filter_suggester",
      schema: z.object({ answer: z.string() }),
      prompt: "p",
    });
    expect(result.object).toEqual({ answer: "a" });
    expect(stub.requests[0].body.output_config).toMatchObject({
      format: { type: "json_schema" },
    });
  });

  it("puts the cache markers and the reasoning on the wire", async () => {
    stub = stubEndpoint(() => anthropicToolStream("lookup", { q: "x" }));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = AiService.stream({
      role: "agent",
      system: "sys",
      messages: [
        { role: "user", content: "q1" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "q2" },
      ],
      tools: lookup,
      settledMessages: 2,
    });
    await result.toolCalls;
    const body = stub.requests[0].body as {
      system: Array<{ cache_control?: unknown }>;
      tools: Array<{ cache_control?: unknown }>;
      messages: Array<{ content: Array<{ cache_control?: unknown }> }>;
    };
    expect(body.system[0].cache_control).toEqual({
      type: "ephemeral",
      ttl: "1h",
    });
    expect(body.tools.at(-1)?.cache_control).toEqual({
      type: "ephemeral",
      ttl: "1h",
    });
    expect(body.messages.at(-1)?.content.at(-1)?.cache_control).toEqual({
      type: "ephemeral",
      ttl: "5m",
    });

    stub = stubEndpoint(() => anthropicText("x"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await AiService.generateText({
      role: "chart_codegen",
      system: "sys",
      prompt: "p",
    });
    expect(stub.requests[0].body.thinking).toEqual({ type: "adaptive" });
  });
});

/** No provider-specific cache field anywhere in a request body. */
const CACHE_FIELDS = /cache_control|cacheControl|cachePoint|prompt_cache/;

interface WireCase {
  type: string;
  connection: Record<string, unknown>;
  model: string;
  capabilities?: Record<string, unknown>;
  host: string;
  path: string;
  keyHeader: [string, string] | null;
  text: (text: string) => Response;
  toolStream: (name: string, input: Record<string, unknown>) => Response;
  /** Where the request asks for structured output. */
  structured: (body: Record<string, unknown>) => unknown;
  structuredExpected: unknown;
  /** The chart_codegen request's reasoning, as sent. */
  reasoning: (body: Record<string, unknown>) => unknown;
  reasoningExpected: unknown;
  /** Chat-completions streams carry usage only when asked to. */
  streamOptions?: unknown;
}

const OPENAI_FAMILY = {
  text: responsesText,
  toolStream: responsesToolStream,
  structured: (b: Record<string, unknown>) =>
    (b.text as { format?: { type?: string } } | undefined)?.format?.type,
  structuredExpected: "json_schema",
  reasoning: (b: Record<string, unknown>) => b.reasoning,
  reasoningExpected: { effort: "high" },
};

const CASES: WireCase[] = [
  {
    type: "openai",
    connection: {
      id: "oa",
      type: "openai",
      apiKeyEnv: KEY_VAR,
      baseURL: "https://openai-stub.test/v1",
    },
    model: "gpt-5-2025-08-07",
    host: "openai-stub.test",
    path: "/v1/responses",
    keyHeader: ["authorization", "Bearer stub-key"],
    ...OPENAI_FAMILY,
  },
  {
    type: "azure",
    connection: {
      id: "az",
      type: "azure",
      apiKeyEnv: KEY_VAR,
      resourceName: "stubres",
    },
    // A deployment name the SDK doesn't recognise as a reasoning model: the
    // catalog's `reasoning: true` still sends the effort.
    model: "portal-deployment",
    host: "stubres.openai.azure.com",
    path: "/openai/v1/responses",
    keyHeader: ["api-key", "stub-key"],
    ...OPENAI_FAMILY,
  },
  {
    type: "openai-compatible (native)",
    connection: {
      id: "gw",
      type: "openai-compatible",
      baseURL: "http://llm.cluster.local:8000/v1",
      apiKeyEnv: KEY_VAR,
    },
    model: "meta-llama/Llama-3.3-70B-Instruct",
    host: "llm.cluster.local:8000",
    path: "/v1/chat/completions",
    keyHeader: ["authorization", "Bearer stub-key"],
    text: chatText,
    toolStream: chatToolStream,
    structured: (b) => (b.response_format as { type?: string }).type,
    structuredExpected: "json_schema",
    reasoning: (b) => b.reasoning_effort ?? b.reasoning ?? null,
    reasoningExpected: null,
    streamOptions: { include_usage: true },
  },
  {
    type: "openai-compatible (json, no key)",
    connection: {
      id: "gw",
      type: "openai-compatible",
      baseURL: "http://llm.cluster.local:8000/v1",
    },
    model: "Qwen/Qwen2.5-72B-Instruct",
    capabilities: { structuredOutput: "json" },
    host: "llm.cluster.local:8000",
    path: "/v1/chat/completions",
    keyHeader: null,
    text: chatText,
    toolStream: chatToolStream,
    structured: (b) => (b.response_format as { type?: string }).type,
    structuredExpected: "json_object",
    reasoning: (b) => b.reasoning_effort ?? b.reasoning ?? null,
    reasoningExpected: null,
    streamOptions: { include_usage: true },
  },
];

describe.each(CASES)("$type", (c) => {
  beforeEach(() => {
    useConnection(c.connection, c.model, c.capabilities);
  });

  const expectAt = (request: RecordedRequest) => {
    expect(request.host).toBe(c.host);
    expect(new URL(request.url).pathname).toBe(c.path);
    expect(request.body.model).toBe(c.model);
    expect(JSON.stringify(request.body)).not.toMatch(CACHE_FIELDS);
  };

  it("sends generateText with its key, and the role's reasoning as the type maps it", async () => {
    stub = stubEndpoint(() => c.text("hello"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = await AiService.generateText({
      role: "chart_codegen",
      system: "sys",
      prompt: "p",
    });
    expect(result.text).toBe("hello");
    expect(stub.requests).toHaveLength(1);
    expectAt(stub.requests[0]);
    if (c.keyHeader) {
      expect(stub.requests[0].headers[c.keyHeader[0]]).toBe(c.keyHeader[1]);
    } else {
      expect(stub.requests[0].headers.authorization).toBeUndefined();
    }
    expect(c.reasoning(stub.requests[0].body) ?? null).toEqual(
      c.reasoningExpected
    );
  });

  it("streams a tool call, with no cache markers on the wire", async () => {
    stub = stubEndpoint(() => c.toolStream("lookup", { q: "x" }));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = AiService.stream({
      role: "agent",
      system: "sys",
      messages: [
        { role: "user", content: "q1" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "q2" },
      ],
      tools: lookup,
      settledMessages: 2,
    });
    const calls = await result.toolCalls;
    expect(calls.map((t) => [t.toolName, t.input])).toEqual([
      ["lookup", { q: "x" }],
    ]);
    expectAt(stub.requests[0]);
    expect(stub.requests[0].body.stream).toBe(true);
    if (c.streamOptions) {
      expect(stub.requests[0].body.stream_options).toEqual(c.streamOptions);
    }
  });

  it("sends generateObject in the entry's structured-output mode and parses the object", async () => {
    stub = stubEndpoint(() => c.text('{"answer":"a"}'));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = await AiService.generateObject({
      role: "view_filter_suggester",
      schema: z.object({ answer: z.string() }),
      prompt: "p",
    });
    expect(result.object).toEqual({ answer: "a" });
    expectAt(stub.requests[0]);
    expect(c.structured(stub.requests[0].body)).toBe(c.structuredExpected);
  });
});

describe("a stray SDK base-URL variable (adversarial F3)", () => {
  // The SDKs read these when no baseURL is passed; a connection that sets
  // none must still go to its vendor, and its key with it.
  beforeEach(() => {
    process.env.ANTHROPIC_BASE_URL = "https://stray.test/v1";
    process.env.OPENAI_BASE_URL = "https://stray.test/v1";
  });
  afterEach(() => {
    delete process.env.ANTHROPIC_BASE_URL;
    delete process.env.OPENAI_BASE_URL;
  });

  it("sends an explicit anthropic connection to Anthropic's API", async () => {
    useConnection(
      { id: "anthropic", type: "anthropic", apiKeyEnv: KEY_VAR },
      "claude-sonnet-4-6"
    );
    stub = stubEndpoint(() => anthropicText("hello"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await AiService.generateText({ role: "chart_codegen", prompt: "p" });
    expect(stub.requests[0].url).toBe("https://api.anthropic.com/v1/messages");
  });

  it("sends an openai connection to OpenAI's API", async () => {
    useConnection(
      { id: "oa", type: "openai", apiKeyEnv: KEY_VAR },
      "gpt-5-2025-08-07"
    );
    stub = stubEndpoint(() => responsesText("hello"));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await AiService.generateText({ role: "chart_codegen", prompt: "p" });
    expect(stub.requests[0].url).toBe("https://api.openai.com/v1/responses");
  });
});

describe("every role on one in-cluster endpoint (case 16)", () => {
  const realFetch = globalThis.fetch;

  beforeEach(() => {
    useConnection(
      {
        id: "gw",
        type: "openai-compatible",
        baseURL: "http://llm.cluster.local:8000/v1",
      },
      "meta-llama/Llama-3.3-70B-Instruct"
    );
    // Anything that bypasses the connection's fetch fails the test.
    globalThis.fetch = (async (input: unknown) => {
      throw new Error(`unexpected request to ${String(input)}`);
    }) as typeof globalThis.fetch;
  });

  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  it("sends every role's request to that host and nowhere else", async () => {
    stub = stubEndpoint((request) =>
      request.body.stream
        ? chatToolStream("lookup", { q: "x" })
        : chatText(request.body.response_format ? '{"answer":"a"}' : "ok")
    );
    ProviderRegistry.setFetchForTesting(stub.fetch);

    const { result } = AiService.stream({
      role: "agent",
      messages: [{ role: "user", content: "q" }],
      tools: lookup,
    });
    await result.toolCalls;
    await AiService.generateText({ role: "chart_codegen", prompt: "p" });
    for (const role of [
      "spreadsheet_interpret",
      "api_field_classifier",
      "api_transform_suggester",
      "view_filter_suggester",
    ] as const) {
      await AiService.generateObject({
        role,
        schema: z.object({ answer: z.string() }),
        prompt: "p",
      });
    }

    expect(stub.requests).toHaveLength(AI_MODEL_ROLES.length);
    expect(new Set(stub.requests.map((r) => r.host))).toEqual(
      new Set(["llm.cluster.local:8000"])
    );
  });
});

// ─── Bedrock ────────────────────────────────────────────────────────────────

describe("bedrock", () => {
  // Named static keys: the default AWS credential chain never runs here.
  const BEDROCK = {
    id: "aws",
    type: "bedrock",
    region: "us-east-1",
    accessKeyIdEnv: "STUB_AWS_ID",
    secretAccessKeyEnv: "STUB_AWS_SECRET",
  };
  const CLAUDE = "us.anthropic.claude-sonnet-4-6";
  const HOST = "bedrock-runtime.us-east-1.amazonaws.com";

  beforeEach(() => {
    process.env.STUB_AWS_ID = "AKIDSTUBEXAMPLE";
    process.env.STUB_AWS_SECRET = "stub-secret";
    useConnection(
      BEDROCK,
      CLAUDE,
      {},
      { STUB_AWS_ID: "AKIDSTUBEXAMPLE", STUB_AWS_SECRET: "stub-secret" }
    );
  });

  afterEach(() => {
    delete process.env.STUB_AWS_ID;
    delete process.env.STUB_AWS_SECRET;
  });

  type ConverseBody = {
    system: Array<Record<string, unknown>>;
    messages: Array<{ content: Array<Record<string, unknown>> }>;
    toolConfig?: { tools: Array<Record<string, unknown>> };
    additionalModelRequestFields?: Record<string, unknown>;
  };

  it("signs generateText with the named keys, and sends Claude's thinking, effort and cache point (case 15)", async () => {
    stub = stubEndpoint(() => bedrockReply({ text: "hello" }));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = await AiService.generateText({
      role: "chart_codegen",
      system: "sys",
      prompt: "p",
    });
    expect(result.text).toBe("hello");
    const request = stub.requests[0];
    expect(request.host).toBe(HOST);
    expect(new URL(request.url).pathname).toBe(`/model/${CLAUDE}/converse`);
    expect(request.headers.authorization).toMatch(
      /^AWS4-HMAC-SHA256 Credential=AKIDSTUBEXAMPLE\//
    );
    const body = request.body as ConverseBody;
    expect(body.additionalModelRequestFields).toEqual({
      thinking: { type: "adaptive" },
      output_config: { effort: "high" },
    });
    expect(body.system).toEqual([
      { text: "sys" },
      { cachePoint: { type: "default" } },
    ]);
  });

  it("streams a tool call, with cache points after the system prompt and on the tail, none on a tool", async () => {
    stub = stubEndpoint(() => bedrockToolStream("lookup", { q: "x" }));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = AiService.stream({
      role: "agent",
      system: "sys",
      messages: [
        { role: "user", content: "q1" },
        { role: "assistant", content: "a1" },
        { role: "user", content: "q2" },
      ],
      tools: lookup,
      settledMessages: 2,
    });
    const calls = await result.toolCalls;
    expect(calls.map((t) => [t.toolName, t.input])).toEqual([
      ["lookup", { q: "x" }],
    ]);
    const request = stub.requests[0];
    expect(new URL(request.url).pathname).toBe(
      `/model/${CLAUDE}/converse-stream`
    );
    const body = request.body as ConverseBody;
    expect(body.system.at(-1)).toEqual({ cachePoint: { type: "default" } });
    expect(body.messages.at(-1)?.content.at(-1)).toEqual({
      cachePoint: { type: "default" },
    });
    expect(JSON.stringify(body.toolConfig)).not.toMatch(/cachePoint/);
  });

  it("answers generateObject on Claude 4.6 through the SDK's forced json tool (Key decision 6)", async () => {
    stub = stubEndpoint(() =>
      bedrockReply({ tool: "json", input: { answer: "a" } })
    );
    ProviderRegistry.setFetchForTesting(stub.fetch);
    const { result } = await AiService.generateObject({
      role: "view_filter_suggester",
      schema: z.object({ answer: z.string() }),
      prompt: "p",
    });
    expect(result.object).toEqual({ answer: "a" });
    const body = stub.requests[0].body as ConverseBody & {
      toolConfig: { toolChoice: unknown };
    };
    expect(
      body.toolConfig.tools.map((t) => (t.toolSpec as { name: string }).name)
    ).toEqual(["json"]);
    expect(body.toolConfig.toolChoice).toEqual({ any: {} });
    expect(body.additionalModelRequestFields?.output_config).toBeUndefined();
  });

  it("logs Bedrock's cache writes by TTL", async () => {
    logInfo.mockClear();
    stub = stubEndpoint(() =>
      json({
        output: { message: { role: "assistant", content: [{ text: "x" }] } },
        stopReason: "end_turn",
        usage: {
          inputTokens: 1000,
          outputTokens: 2,
          totalTokens: 1002,
          cacheWriteInputTokens: 900,
          cacheDetails: [{ inputTokens: 900, ttl: "5m" }],
        },
        metrics: { latencyMs: 1 },
      })
    );
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await AiService.generateText({
      role: "chart_codegen",
      system: "sys",
      prompt: "p",
    });
    const usage = logInfo.mock.calls
      .map((c) => c[0] as Record<string, unknown>)
      .find((p) => p?.event === "ai.usage");
    expect(usage).toMatchObject({
      provider: "bedrock",
      cacheWriteTokens: 900,
      cacheWrite5mTokens: 900,
      cacheWrite1hTokens: null,
    });
  });

  it("sends a non-Claude model neither thinking nor cache points", async () => {
    useConnection(
      BEDROCK,
      "amazon.nova-pro-v1:0",
      { reasoning: false },
      { STUB_AWS_ID: "AKIDSTUBEXAMPLE", STUB_AWS_SECRET: "stub-secret" }
    );
    stub = stubEndpoint(() => bedrockReply({ text: "hello" }));
    ProviderRegistry.setFetchForTesting(stub.fetch);
    await AiService.generateText({
      role: "chart_codegen",
      system: "sys",
      prompt: "p",
    });
    const body = stub.requests[0].body as ConverseBody;
    expect(JSON.stringify(body)).not.toMatch(/cachePoint|thinking|effort/);
  });
});

// ─── Vertex ─────────────────────────────────────────────────────────────────

describe("vertex", () => {
  const VERTEX = {
    id: "gc",
    type: "vertex",
    project: "stub-project",
    location: "us-east5",
  };
  const HOST = "us-east5-aiplatform.googleapis.com";

  beforeEach(() => {
    ProviderRegistry.setGoogleAuthForTesting({
      getAccessToken: async () => ({ token: "stub-token" }),
    });
  });

  afterEach(() => {
    ProviderRegistry.setGoogleAuthForTesting(undefined);
  });

  describe("Claude", () => {
    const PATH =
      "/v1/projects/stub-project/locations/us-east5/publishers/anthropic/models/claude-sonnet-4-6";

    beforeEach(() => useConnection(VERTEX, "claude-sonnet-4-6"));

    it("sends generateText with Anthropic's thinking, effort and cache marker (case 15)", async () => {
      stub = stubEndpoint(() => anthropicText("hello"));
      ProviderRegistry.setFetchForTesting(stub.fetch);
      const { result } = await AiService.generateText({
        role: "chart_codegen",
        system: "sys",
        prompt: "p",
      });
      expect(result.text).toBe("hello");
      const request = stub.requests[0];
      expect(request.host).toBe(HOST);
      expect(new URL(request.url).pathname).toBe(`${PATH}:rawPredict`);
      expect(request.headers.authorization).toBe("Bearer stub-token");
      expect(request.body.thinking).toEqual({ type: "adaptive" });
      expect(request.body.output_config).toEqual({ effort: "high" });
      expect(
        (request.body.system as Array<{ cache_control?: unknown }>)[0]
          .cache_control
      ).toEqual({ type: "ephemeral", ttl: "5m" });
    });

    it("streams a tool call with the tool marked for an hour", async () => {
      stub = stubEndpoint(() => anthropicToolStream("lookup", { q: "x" }));
      ProviderRegistry.setFetchForTesting(stub.fetch);
      const { result } = AiService.stream({
        role: "agent",
        system: "sys",
        messages: [{ role: "user", content: "q" }],
        tools: lookup,
      });
      const calls = await result.toolCalls;
      expect(calls.map((t) => t.toolName)).toEqual(["lookup"]);
      expect(new URL(stub.requests[0].url).pathname).toBe(
        `${PATH}:streamRawPredict`
      );
      expect(
        (stub.requests[0].body.tools as Array<{ cache_control?: unknown }>).at(
          -1
        )?.cache_control
      ).toEqual({ type: "ephemeral", ttl: "1h" });
    });

    it("parses generateObject", async () => {
      stub = stubEndpoint(() => anthropicText('{"answer":"a"}'));
      ProviderRegistry.setFetchForTesting(stub.fetch);
      const { result } = await AiService.generateObject({
        role: "view_filter_suggester",
        schema: z.object({ answer: z.string() }),
        prompt: "p",
      });
      expect(result.object).toEqual({ answer: "a" });
    });
  });

  describe("Gemini", () => {
    const PATH =
      "/v1beta1/projects/stub-project/locations/us-east5/publishers/google/models/gemini-2.5-pro";

    beforeEach(() => useConnection(VERTEX, "gemini-2.5-pro"));

    it("sends generateText with a thinking budget and no cache marker", async () => {
      stub = stubEndpoint(() => geminiText("hello"));
      ProviderRegistry.setFetchForTesting(stub.fetch);
      const { result } = await AiService.generateText({
        role: "chart_codegen",
        system: "sys",
        prompt: "p",
      });
      expect(result.text).toBe("hello");
      const request = stub.requests[0];
      expect(request.host).toBe(HOST);
      expect(new URL(request.url).pathname).toBe(`${PATH}:generateContent`);
      expect(request.headers.authorization).toBe("Bearer stub-token");
      expect(request.body.generationConfig).toMatchObject({
        thinkingConfig: { thinkingBudget: 16_384 },
      });
      expect(JSON.stringify(request.body)).not.toMatch(CACHE_FIELDS);
    });

    it("streams a tool call", async () => {
      stub = stubEndpoint(() => geminiToolStream("lookup", { q: "x" }));
      ProviderRegistry.setFetchForTesting(stub.fetch);
      const { result } = AiService.stream({
        role: "agent",
        system: "sys",
        messages: [{ role: "user", content: "q" }],
        tools: lookup,
      });
      const calls = await result.toolCalls;
      expect(calls.map((t) => [t.toolName, t.input])).toEqual([
        ["lookup", { q: "x" }],
      ]);
      expect(new URL(stub.requests[0].url).pathname).toBe(
        `${PATH}:streamGenerateContent`
      );
      expect(JSON.stringify(stub.requests[0].body)).not.toMatch(CACHE_FIELDS);
    });

    it("sends generateObject as a JSON response schema and parses it", async () => {
      stub = stubEndpoint(() => geminiText('{"answer":"a"}'));
      ProviderRegistry.setFetchForTesting(stub.fetch);
      const { result } = await AiService.generateObject({
        role: "view_filter_suggester",
        schema: z.object({ answer: z.string() }),
        prompt: "p",
      });
      expect(result.object).toEqual({ answer: "a" });
      expect(stub.requests[0].body.generationConfig).toMatchObject({
        responseMimeType: "application/json",
      });
    });
  });
});
