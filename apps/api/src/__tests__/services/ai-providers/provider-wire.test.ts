/**
 * Provider wire tests (#1176): each connection type's requests, as sent, to
 * a stub at the connection's host. Calls go through AiService, so the role's
 * settings, cache plan and the registry are all on the path.
 * Spec cases 13, 14 and 16 (anthropic, openai, azure, openai-compatible).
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
  chatText,
  chatToolStream,
  responsesText,
  responsesToolStream,
  stubEndpoint,
  type RecordedRequest,
  type StubEndpoint,
} from "./stub-endpoint.js";

jest.unstable_mockModule("../../../utils/logger.util.js", () => ({
  createLogger: () => ({
    info: jest.fn(),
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
  capabilities: Record<string, unknown> = {}
) {
  const env: Record<string, string> = {
    [KEY_VAR]: "stub-key",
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
