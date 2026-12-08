/**
 * Provider wire tests (#1176): each connection type's requests, as sent, to
 * a stub at the connection's host. Calls go through AiService, so the role's
 * settings, cache plan and the registry are all on the path.
 * Spec cases 13–16 (this slice: anthropic).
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
  stubEndpoint,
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
