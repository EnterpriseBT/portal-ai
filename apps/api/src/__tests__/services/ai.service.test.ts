import {
  afterEach,
  beforeEach,
  describe,
  it,
  expect,
  jest,
} from "@jest/globals";
import {
  APICallError,
  JSONParseError,
  NoObjectGeneratedError,
  RetryError,
} from "ai";
import { z } from "zod";

import {
  mockErrorModel,
  mockHangingModel,
  mockObjectModel,
  mockStreamModel,
  mockTextModel,
  textStep,
} from "../helpers/ai-mock-model.util.js";

const logInfo = jest.fn();
const logWarn = jest.fn();
jest.unstable_mockModule("../../utils/logger.util.js", () => ({
  createLogger: () => ({
    info: logInfo,
    warn: logWarn,
    error: jest.fn(),
    debug: jest.fn(),
  }),
  sanitizeError: (err: unknown) =>
    err instanceof Error
      ? { type: err.name, message: err.message }
      : { type: typeof err },
}));

const {
  AI_CALL_ERROR_MESSAGES,
  AiCallError,
  AiService,
  getAnthropic,
  buildAnthropicSettings,
} = await import("../../services/ai.service.js");

/** The log payloads written under `event`. */
const logged = (fn: jest.Mock, event: string) =>
  fn.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((p) => p?.event === event);

const SECRET = "sk-ant-api03-SECRET";

const apiError = (statusCode: number, message = "provider said no") =>
  new APICallError({
    message,
    url: "https://api.anthropic.com/v1/messages",
    requestBodyValues: {},
    statusCode,
    isRetryable: false,
  });

// The codegen seam (#269) is DI-testable: `generateCode` accepts an injected
// `generateText` fn (mirrors spreadsheet-parsing-llm.service's test seam), so
// no module mock is needed — we capture the call args and return a fake text.

type GenArgs = {
  model: unknown;
  system?: string;
  prompt?: string;
  providerOptions?: { anthropic?: { effort?: string } };
};

const fakeGen = (text: string) => {
  const calls: GenArgs[] = [];
  const fn = jest.fn(async (args: GenArgs) => {
    calls.push(args);
    return { text } as { text: string };
  });
  return { fn, calls };
};

describe("AiService.generateCode (#269 codegen seam)", () => {
  it("calls the generate fn with the default model + default effort 'high', returns the text", async () => {
    const { fn, calls } = fakeGen("api.d3.select(api.container);");

    const out = await AiService.generateCode({
      system: "sys",
      prompt: "make a bar chart",
      generateText: fn as never,
    });

    expect(out).toBe("api.d3.select(api.container);");
    expect(calls).toHaveLength(1);
    expect(calls[0].system).toBe("sys");
    expect(calls[0].prompt).toBe("make a bar chart");
    // Effort reaches the Anthropic provider options at the pinned-SDK ceiling.
    expect(calls[0].providerOptions?.anthropic?.effort).toBe("high");
    // Model is the codegen model, resolved through the anthropic provider.
    expect(calls[0].model).toBeDefined();
  });

  it("honors an explicit model + effort override", async () => {
    const { fn, calls } = fakeGen("prog");
    await AiService.generateCode({
      model: "claude-sonnet-5",
      effort: "medium",
      system: "s",
      prompt: "p",
      generateText: fn as never,
    });
    expect(calls[0].providerOptions?.anthropic?.effort).toBe("medium");
  });

  it("exposes CODEGEN_MODEL as the opus codegen tier", () => {
    expect(AiService.CODEGEN_MODEL).toBe("claude-opus-4-8");
  });
});

describe("getAnthropic (#579 lazy client)", () => {
  it("imports without throwing when ANTHROPIC_API_KEY is absent (lazy)", () => {
    // The module loaded at the top of this file without constructing a client;
    // getAnthropic constructs on demand and must not throw with no key.
    expect(() => getAnthropic()).not.toThrow();
  });

  it("memoizes the provider (same instance on repeated calls)", () => {
    expect(getAnthropic()).toBe(getAnthropic());
  });
});

describe("buildAnthropicSettings (#567 portability seam)", () => {
  it("omits baseURL when unset (SDK default unchanged)", () => {
    const settings = buildAnthropicSettings({
      ANTHROPIC_API_KEY: "sk-test",
      ANTHROPIC_BASE_URL: "",
    });

    expect(settings.apiKey).toBe("sk-test");
    expect("baseURL" in settings).toBe(false);
  });

  it("passes baseURL through when set (proxy / gateway seam)", () => {
    const settings = buildAnthropicSettings({
      ANTHROPIC_API_KEY: "sk-test",
      ANTHROPIC_BASE_URL: "https://gateway.example.internal/v1",
    });

    expect(settings.apiKey).toBe("sk-test");
    expect(settings.baseURL).toBe("https://gateway.example.internal/v1");
  });
});

describe("AiService model roles (#1172)", () => {
  beforeEach(() => {
    logInfo.mockReset();
    logWarn.mockReset();
  });
  afterEach(() => {
    AiService.clearModelsForTesting();
    jest.useRealTimers();
  });

  describe("resolveModel", () => {
    it("attributes the call to the role, its model and the platform account", () => {
      expect(AiService.resolveModel({ role: "agent" }).attribution).toEqual({
        role: "agent",
        modelId: "claude-sonnet-4-6",
        provider: "anthropic",
        account: "platform",
      });
      expect(
        AiService.resolveModel({ role: "chart_codegen" }).attribution.modelId
      ).toBe("claude-opus-4-8");
    });

    it("maps chart_codegen's reasoning to Anthropic thinking and effort, and no other role's", () => {
      expect(
        AiService.resolveModel({ role: "chart_codegen" }).callSettings
          .providerOptions
      ).toEqual({
        anthropic: { thinking: { type: "adaptive" }, effort: "high" },
      });
      for (const role of [
        "agent",
        "spreadsheet_interpret",
        "api_field_classifier",
        "api_transform_suggester",
        "view_filter_suggester",
      ] as const) {
        expect(
          AiService.resolveModel({ role }).callSettings.providerOptions
        ).toBeUndefined();
      }
    });

    it("takes timeouts and retries from the role table", () => {
      expect(
        AiService.resolveModel({ role: "agent" }).callSettings
      ).toMatchObject({
        timeout: { stepMs: 180_000, chunkMs: 60_000 },
        maxRetries: 3,
      });
      expect(
        AiService.resolveModel({ role: "view_filter_suggester" }).callSettings
      ).toMatchObject({ timeout: 30_000, maxRetries: 2 });
    });

    it("serves a test model with the role's real settings and attribution", () => {
      const model = mockTextModel("x");
      AiService.setModelForTesting("api_field_classifier", model);
      const resolved = AiService.resolveModel({ role: "api_field_classifier" });
      expect(resolved.model).toBe(model);
      expect(resolved.attribution.modelId).toBe("claude-haiku-4-5-20251001");
    });
  });

  describe("generateObject", () => {
    const schema = z.object({ answer: z.string() });

    it("returns the object and the attribution", async () => {
      AiService.setModelForTesting(
        "view_filter_suggester",
        mockObjectModel({ answer: "yes" })
      );
      const { result, attribution } = await AiService.generateObject({
        role: "view_filter_suggester",
        schema,
        prompt: "p",
      });
      expect(result.object).toEqual({ answer: "yes" });
      expect(attribution.role).toBe("view_filter_suggester");
    });

    it("logs one ai.usage line with every field, null for absent counts", async () => {
      AiService.setModelForTesting(
        "api_transform_suggester",
        mockObjectModel({ answer: "a" }, { input: 12, output: 3 })
      );
      await AiService.generateObject({
        role: "api_transform_suggester",
        organizationId: "org-1",
        schema,
        prompt: "p",
      });
      const lines = logged(logInfo, "ai.usage");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        role: "api_transform_suggester",
        modelId: "claude-haiku-4-5-20251001",
        provider: "anthropic",
        account: "platform",
        organizationId: "org-1",
        inputTokens: 12,
        outputTokens: 3,
        reasoningTokens: null,
        cacheReadTokens: null,
        cacheWriteTokens: null,
      });
      expect(typeof lines[0].durationMs).toBe("number");
    });

    it("gives the model an abort signal for the role's timeout", async () => {
      const model = mockObjectModel({ answer: "a" });
      AiService.setModelForTesting("spreadsheet_interpret", model);
      await AiService.generateObject({
        role: "spreadsheet_interpret",
        schema,
        prompt: "p",
      });
      expect(model.doGenerateCalls[0].abortSignal).toBeInstanceOf(AbortSignal);
    });

    it("fails a hung call with the timeout message after the role's timeout", async () => {
      jest.useFakeTimers();
      AiService.setModelForTesting("api_field_classifier", mockHangingModel());
      const call = AiService.generateObject({
        role: "api_field_classifier",
        schema,
        prompt: "p",
      });
      const settled = call.catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(30_000);
      const err = await settled;
      expect(err).toBeInstanceOf(AiCallError);
      expect((err as InstanceType<typeof AiCallError>).kind).toBe("timeout");
      expect((err as Error).message).toBe(AI_CALL_ERROR_MESSAGES.timeout);
    });

    it("never lets the provider's text out, and logs the sanitized error once", async () => {
      AiService.setModelForTesting(
        "api_transform_suggester",
        mockErrorModel(apiError(401, `invalid x-api-key ${SECRET}`))
      );
      const err = await AiService.generateObject({
        role: "api_transform_suggester",
        schema,
        prompt: "p",
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AiCallError);
      expect((err as Error).message).toBe(AI_CALL_ERROR_MESSAGES.auth);
      expect((err as Error).message).not.toContain(SECRET);
      expect(JSON.stringify(err)).not.toContain(SECRET);
      const errors = logged(logWarn, "ai.error");
      expect(errors).toHaveLength(1);
      expect(errors[0]).toMatchObject({
        role: "api_transform_suggester",
        kind: "auth",
      });
      expect(logged(logInfo, "ai.usage")).toHaveLength(0);
    });
  });

  describe("generateText", () => {
    it("returns the text and passes chart_codegen's provider options to the model", async () => {
      const model = mockTextModel("api.d3.select(api.container);");
      AiService.setModelForTesting("chart_codegen", model);
      const { result, attribution } = await AiService.generateText({
        role: "chart_codegen",
        system: "sys",
        prompt: "make a chart",
      });
      expect(result.text).toBe("api.d3.select(api.container);");
      expect(attribution.modelId).toBe("claude-opus-4-8");
      expect(model.doGenerateCalls[0].providerOptions).toEqual({
        anthropic: { thinking: { type: "adaptive" }, effort: "high" },
      });
    });

    it("logs usage with reasoning and cache counts when the provider reports them", async () => {
      AiService.setModelForTesting(
        "chart_codegen",
        mockTextModel("p", {
          input: 100,
          output: 40,
          reasoning: 30,
          cacheRead: 60,
          cacheWrite: 5,
        })
      );
      await AiService.generateText({ role: "chart_codegen", prompt: "p" });
      expect(logged(logInfo, "ai.usage")[0]).toMatchObject({
        inputTokens: 100,
        outputTokens: 40,
        reasoningTokens: 30,
        cacheReadTokens: 60,
        cacheWriteTokens: 5,
      });
    });

    it("fails a hung call with the timeout message", async () => {
      jest.useFakeTimers();
      AiService.setModelForTesting("chart_codegen", mockHangingModel());
      const settled = AiService.generateText({
        role: "chart_codegen",
        prompt: "p",
      }).catch((e: unknown) => e);
      await jest.advanceTimersByTimeAsync(180_000);
      expect(((await settled) as InstanceType<typeof AiCallError>).kind).toBe(
        "timeout"
      );
    });
  });

  describe("stream", () => {
    it("returns attribution before the stream is read", () => {
      AiService.setModelForTesting("agent", mockStreamModel([textStep("hi")]));
      const { attribution } = AiService.stream({
        role: "agent",
        prompt: "hello",
      });
      expect(attribution).toEqual({
        role: "agent",
        modelId: "claude-sonnet-4-6",
        provider: "anthropic",
        account: "platform",
      });
    });

    it("logs ai.usage at finish with the step count and summed usage", async () => {
      AiService.setModelForTesting(
        "agent",
        mockStreamModel([textStep("hi", { input: 7, output: 2 })])
      );
      const { result } = AiService.stream({
        role: "agent",
        organizationId: "org-9",
        prompt: "hello",
      });
      for await (const part of result.fullStream) void part;
      await result.text;
      const lines = logged(logInfo, "ai.usage");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        role: "agent",
        organizationId: "org-9",
        inputTokens: 7,
        outputTokens: 2,
        steps: 1,
      });
    });

    it("logs ai.error when the stream fails", async () => {
      AiService.setModelForTesting("agent", mockErrorModel(apiError(529)));
      const { result } = AiService.stream({ role: "agent", prompt: "hello" });
      const errors: unknown[] = [];
      for await (const part of result.fullStream) {
        if (part.type === "error") errors.push(part.error);
      }
      expect(errors).toHaveLength(1);
      expect(AiService.toAiCallError("agent", errors[0]).kind).toBe(
        "unavailable"
      );
      expect(logged(logWarn, "ai.error")[0]).toMatchObject({
        role: "agent",
        kind: "unavailable",
      });
    });
  });

  describe("toAiCallError", () => {
    const kind = (err: unknown) => AiService.toAiCallError("agent", err).kind;

    it.each([
      [429, "unavailable"],
      [503, "unavailable"],
      [529, "unavailable"],
      [401, "auth"],
      [403, "auth"],
      [400, "provider_error"],
      [500, "provider_error"],
    ])("classifies HTTP %i as %s", (status, expected) => {
      expect(kind(apiError(status))).toBe(expected);
    });

    it("classifies timeouts and aborts", () => {
      expect(kind(new DOMException("t", "TimeoutError"))).toBe("timeout");
      expect(kind(new DOMException("a", "AbortError"))).toBe("timeout");
    });

    it("classifies an unusable response as invalid_output", () => {
      expect(
        kind(
          new NoObjectGeneratedError({
            message: "no object",
            text: "{",
            response: {
              id: "r",
              timestamp: new Date(),
              modelId: "m",
            },
            usage: {} as never,
            finishReason: "stop",
          })
        )
      ).toBe("invalid_output");
      expect(
        kind(new JSONParseError({ text: "{", cause: new Error("x") }))
      ).toBe("invalid_output");
    });

    it("unwraps a RetryError to its last error", () => {
      const retry = new RetryError({
        message: "retries exhausted",
        reason: "maxRetriesExceeded",
        errors: [apiError(529), apiError(529)],
      });
      expect(kind(retry)).toBe("unavailable");
    });

    it("treats anything else as provider_error and is idempotent", () => {
      const first = AiService.toAiCallError("agent", new Error(SECRET));
      expect(first.kind).toBe("provider_error");
      expect(first.message).not.toContain(SECRET);
      expect(AiService.toAiCallError("chart_codegen", first)).toBe(first);
    });
  });

  describe("setModelForTesting", () => {
    it("refuses outside the test environment", () => {
      const saved = process.env.NODE_ENV;
      process.env.NODE_ENV = "production";
      try {
        expect(() =>
          AiService.setModelForTesting("agent", mockTextModel("x"))
        ).toThrow(/test-only/);
      } finally {
        process.env.NODE_ENV = saved;
      }
    });

    it("clearModelsForTesting restores real resolution", () => {
      const model = mockTextModel("x");
      AiService.setModelForTesting("agent", model);
      AiService.clearModelsForTesting();
      expect(AiService.resolveModel({ role: "agent" }).model).not.toBe(model);
    });
  });
});
