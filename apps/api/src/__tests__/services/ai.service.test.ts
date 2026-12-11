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
  stepCountIs,
  tool,
} from "ai";
import { MockLanguageModelV3 } from "ai/test";
import { z } from "zod";

import {
  cacheMarks,
  cacheWriteMetadata,
  mockErrorModel,
  mockHangingModel,
  mockObjectModel,
  mockStreamModel,
  mockTextModel,
  textStep,
  toolCallStep,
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
}));

// #1181: a 401 on the org's account marks its credential rejected.
const mockMarkRejected = jest.fn();
// #1179: the wrappers load the org's saved choice; tests set what it returns.
const mockForCall = jest.fn<
  (
    organizationId: string | undefined,
    role: string
  ) => Promise<{ modelId: string; allowedModels: object } | undefined>
>(async () => undefined);
jest.unstable_mockModule(
  "../../services/ai-model-selection.service.js",
  () => ({
    AiModelSelectionService: {
      forCall: mockForCall,
      markCredentialRejected: mockMarkRejected,
      // The real rule: a caller's selection (null = the default) wins.
      orLoad: async (
        selection: unknown,
        organizationId: string | undefined,
        role: string
      ) =>
        selection !== undefined
          ? (selection ?? undefined)
          : mockForCall(organizationId, role as never),
    },
  })
);

const { AI_CALL_ERROR_MESSAGES, AiCallError, AiService, cacheMarkers } =
  await import("../../services/ai.service.js");
const { ProviderRegistry } =
  await import("../../services/ai-providers/provider-registry.js");
const { environment } = await import("../../environment.js");
const { resolveAiConfig, setAiConfigForTesting } =
  await import("../../config/ai-catalog.config.js");
const { OrgClientCache } =
  await import("../../services/ai-providers/org-client-cache.js");

/** The log payloads written under `event`. */
const logged = (fn: jest.Mock, event: string) =>
  fn.mock.calls
    .map((c) => c[0] as Record<string, unknown>)
    .filter((p) => p?.event === event);

const SECRET = "sk-ant-api03-SECRET";

const apiError = (
  statusCode: number,
  message = "provider said no",
  responseBody?: string
) =>
  new APICallError({
    message,
    url: "https://api.anthropic.com/v1/messages",
    requestBodyValues: {},
    statusCode,
    responseBody,
    isRetryable: false,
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
        displayName: "Claude Sonnet 4.6",
        provider: "anthropic",
        account: "platform",
      });
      expect(
        AiService.resolveModel({ role: "chart_codegen" }).attribution.modelId
      ).toBe("claude-opus-4-8");
    });

    it("attributes the catalog id, display name and connection type (#1176)", () => {
      setAiConfigForTesting(
        resolveAiConfig({
          AI_CONNECTIONS: JSON.stringify([
            {
              id: "gw",
              type: "openai-compatible",
              baseURL: "http://gw.internal/v1",
            },
          ]),
          AI_MODEL_CATALOG: JSON.stringify([
            {
              id: "llama",
              connection: "gw",
              model: "meta-llama/Llama-3.3-70B-Instruct",
              displayName: "Llama 3.3 70B",
              roles: [
                "agent",
                "chart_codegen",
                "spreadsheet_interpret",
                "api_field_classifier",
                "api_transform_suggester",
                "view_filter_suggester",
              ],
              capabilities: {
                tools: true,
                streaming: true,
                structuredOutput: "json",
                contextTokens: 128000,
              },
            },
          ]),
          AI_MODEL_AGENT: "llama",
          AI_MODEL_CHART_CODEGEN: "llama",
          AI_MODEL_SPREADSHEET_INTERPRET: "llama",
          AI_MODEL_API_FIELD_CLASSIFIER: "llama",
          AI_MODEL_API_TRANSFORM_SUGGESTER: "llama",
          AI_MODEL_VIEW_FILTER_SUGGESTER: "llama",
        }).config
      );
      try {
        expect(AiService.resolveModel({ role: "agent" }).attribution).toEqual({
          role: "agent",
          modelId: "llama",
          displayName: "Llama 3.3 70B",
          provider: "openai-compatible",
          account: "platform",
        });
      } finally {
        setAiConfigForTesting(undefined);
      }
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
      const agent = AiService.resolveModel({ role: "agent" }).callSettings;
      expect(agent).toMatchObject({ maxRetries: 3 });
      // The SDK's step and chunk timers also run while a tool executes, so
      // they would end a turn mid-tool; the agent has no timeout (code
      // review, #1172).
      expect(agent).not.toHaveProperty("timeout");
      expect(
        AiService.resolveModel({ role: "view_filter_suggester" }).callSettings
      ).toMatchObject({ timeout: 30_000, maxRetries: 2 });
    });

    describe("a platform-account selection (#1177)", () => {
      const OPUS = "claude-opus-4-8";
      afterEach(() => setAiConfigForTesting(undefined));

      it("serves the role default when there is no selection", () => {
        expect(
          AiService.resolveModel({ role: "agent", organizationId: "org-1" })
            .attribution.modelId
        ).toBe("claude-sonnet-4-6");
      });

      it("serves a selection the tier allows, and attributes it", () => {
        const resolved = AiService.resolveModel({
          role: "agent",
          organizationId: "org-1",
          selection: { modelId: OPUS, allowedModels: { agent: [OPUS] } },
        });
        expect(resolved.attribution).toEqual({
          role: "agent",
          modelId: OPUS,
          displayName: "Claude Opus 4.8",
          provider: "anthropic",
          account: "platform",
        });
        expect(logWarn).not.toHaveBeenCalled();
      });

      it("serves the default when the tier doesn't allow the selection, whatever was sent", () => {
        const resolved = AiService.resolveModel({
          role: "agent",
          organizationId: "org-1",
          selection: { modelId: OPUS, allowedModels: {} },
        });
        expect(resolved.attribution.modelId).toBe("claude-sonnet-4-6");
        expect(logged(logWarn, "ai.selection_not_entitled")).toEqual([
          expect.objectContaining({
            role: "agent",
            organizationId: "org-1",
            modelId: OPUS,
          }),
        ]);
      });

      it("warns once per org, role and model, not on every call", () => {
        const ctx = {
          role: "agent" as const,
          organizationId: "org-repeat",
          selection: { modelId: OPUS, allowedModels: {} },
        };
        AiService.resolveModel(ctx);
        AiService.resolveModel(ctx);
        expect(logged(logWarn, "ai.selection_not_entitled")).toHaveLength(1);
      });

      it("serves the default for a selection whose model has retired", () => {
        setAiConfigForTesting(
          resolveAiConfig({
            AI_MODEL_CATALOG: JSON.stringify([
              {
                id: "claude-sonnet-4-6",
                connection: "anthropic",
                model: "claude-sonnet-4-6",
                displayName: "Claude Sonnet 4.6",
                roles: [
                  "agent",
                  "chart_codegen",
                  "spreadsheet_interpret",
                  "api_field_classifier",
                  "api_transform_suggester",
                  "view_filter_suggester",
                ],
                capabilities: {
                  tools: true,
                  streaming: true,
                  structuredOutput: "native",
                  contextTokens: 200000,
                  reasoning: true,
                },
                byoOnly: false,
              },
              {
                id: "old-model",
                connection: "anthropic",
                model: "claude-old",
                displayName: "Old",
                roles: ["agent"],
                capabilities: {
                  tools: true,
                  streaming: true,
                  structuredOutput: "native",
                  contextTokens: 200000,
                  reasoning: false,
                },
                byoOnly: false,
                deprecated: { retiresOn: "2026-01-01" },
              },
            ]),
            AI_MODEL_CHART_CODEGEN: "claude-sonnet-4-6",
            AI_MODEL_SPREADSHEET_INTERPRET: "claude-sonnet-4-6",
            AI_MODEL_API_FIELD_CLASSIFIER: "claude-sonnet-4-6",
            AI_MODEL_API_TRANSFORM_SUGGESTER: "claude-sonnet-4-6",
            AI_MODEL_VIEW_FILTER_SUGGESTER: "claude-sonnet-4-6",
          }).config
        );
        const resolved = AiService.resolveModel({
          role: "agent",
          selection: {
            modelId: "old-model",
            allowedModels: { agent: ["old-model"] },
          },
        });
        expect(resolved.attribution.modelId).toBe("claude-sonnet-4-6");
      });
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

    it("reports a caller's own abort as cancelled, not as a timeout", async () => {
      AiService.setModelForTesting("api_field_classifier", mockHangingModel());
      const caller = new AbortController();
      const call = AiService.generateObject({
        role: "api_field_classifier",
        schema,
        prompt: "p",
        abortSignal: caller.signal,
      });
      caller.abort();
      const err = await call.catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AiCallError);
      expect((err as InstanceType<typeof AiCallError>).kind).toBe("cancelled");
      expect((err as Error).message).toBe(AI_CALL_ERROR_MESSAGES.cancelled);
      expect(logged(logWarn, "ai.error")[0]).toMatchObject({
        kind: "cancelled",
        modelId: expect.any(String),
        provider: "anthropic",
      });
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
      // The raw error, so the logger's err serializer sanitizes it once
      // (sanitizing here too would leave only { type: "object" }).
      expect(errors[0].err).toBeInstanceOf(APICallError);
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

    it("reports a caller's own abort as cancelled", async () => {
      AiService.setModelForTesting("chart_codegen", mockHangingModel());
      const caller = new AbortController();
      const call = AiService.generateText({
        role: "chart_codegen",
        prompt: "p",
        abortSignal: caller.signal,
      });
      caller.abort();
      const err = await call.catch((e: unknown) => e);
      expect((err as InstanceType<typeof AiCallError>).kind).toBe("cancelled");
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
        displayName: "Claude Sonnet 4.6",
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

    it("logs the completed steps' usage when the stream is aborted mid-step (#1244)", async () => {
      const controller = new AbortController();
      const first = mockStreamModel([
        toolCallStep("lookup", {}, "call-lookup", { input: 7, output: 2 }),
      ]);
      const hanging = mockHangingModel();
      let call = 0;
      AiService.setModelForTesting(
        "agent",
        new MockLanguageModelV3({
          doStream: (options: never) =>
            call++ === 0 ? first.doStream(options) : hanging.doStream(options),
        } as never)
      );
      const { result } = AiService.stream({
        role: "agent",
        organizationId: "org-9",
        prompt: "hello",
        abortSignal: controller.signal,
        stopWhen: stepCountIs(3),
        tools: {
          lookup: tool({
            inputSchema: z.object({}),
            execute: async () => "ok",
          }),
        },
      });
      for await (const part of result.fullStream) {
        if (part.type === "finish-step") controller.abort();
      }
      const lines = logged(logInfo, "ai.usage");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        role: "agent",
        organizationId: "org-9",
        inputTokens: 7,
        outputTokens: 2,
        steps: 1,
        aborted: true,
      });
      expect(logged(logWarn, "ai.error")).toHaveLength(0);
    });

    it("logs the finished steps' usage when the abort reason is a plain string, as the portal's is (#1244)", async () => {
      const controller = new AbortController();
      const first = mockStreamModel([
        toolCallStep("lookup", {}, "call-lookup", { input: 7, output: 2 }),
      ]);
      // The second step streams some text, then its provider stream fails
      // with the abort's reason, as a real fetch does.
      const midStep = (options: { abortSignal?: AbortSignal }) => ({
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: "stream-start", warnings: [] });
            c.enqueue({ type: "text-start", id: "t" });
            c.enqueue({ type: "text-delta", id: "t", delta: "partial" });
            options.abortSignal?.addEventListener("abort", () =>
              c.error(options.abortSignal?.reason)
            );
          },
        }),
      });
      let call = 0;
      AiService.setModelForTesting(
        "agent",
        new MockLanguageModelV3({
          doStream: async (options: never) =>
            call++ === 0 ? first.doStream(options) : midStep(options),
        } as never)
      );
      const { result } = AiService.stream({
        role: "agent",
        organizationId: "org-9",
        prompt: "hello",
        abortSignal: controller.signal,
        stopWhen: stepCountIs(3),
        tools: {
          lookup: tool({
            inputSchema: z.object({}),
            execute: async () => "ok",
          }),
        },
      });
      // The portal aborts with a plain string reason, which the SDK doesn't
      // take for an abort: the stream throws, and neither onFinish nor
      // onAbort runs.
      await expect(
        (async () => {
          for await (const part of result.fullStream) {
            if (part.type === "text-delta") controller.abort("cancelled");
          }
        })()
      ).rejects.toBe("cancelled");
      const lines = logged(logInfo, "ai.usage");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        organizationId: "org-9",
        inputTokens: 7,
        outputTokens: 2,
        steps: 1,
        aborted: true,
      });
    });

    it("logs no aborted usage for a call that already failed when the abort lands (#1244)", async () => {
      const controller = new AbortController();
      AiService.setModelForTesting(
        "agent",
        new MockLanguageModelV3({
          doStream: async () => {
            throw new Error("provider exploded");
          },
        } as never)
      );
      const { result } = AiService.stream({
        role: "agent",
        organizationId: "org-9",
        prompt: "hello",
        abortSignal: controller.signal,
      });
      for await (const part of result.fullStream) void part;
      expect(logged(logWarn, "ai.error")).toHaveLength(1);

      // A cancel racing the failure reaches the signal afterwards.
      controller.abort("cancelled");

      expect(logged(logInfo, "ai.usage")).toHaveLength(0);
    });

    it("logs one ai.usage line with no counts when aborted before any step finished (#1244)", async () => {
      const controller = new AbortController();
      AiService.setModelForTesting("agent", mockHangingModel());
      const { result } = AiService.stream({
        role: "agent",
        prompt: "hello",
        abortSignal: controller.signal,
      });
      const drained = (async () => {
        for await (const part of result.fullStream) void part;
      })();
      controller.abort();
      await drained;
      const lines = logged(logInfo, "ai.usage");
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatchObject({
        steps: 0,
        inputTokens: null,
        outputTokens: null,
        aborted: true,
      });
    });

    it("lets a tool run longer than a minute without ending the turn", async () => {
      jest.useFakeTimers();
      AiService.setModelForTesting(
        "agent",
        mockStreamModel([toolCallStep("slow", {}), textStep("done")])
      );
      const { result } = AiService.stream({
        role: "agent",
        prompt: "hello",
        stopWhen: stepCountIs(3),
        tools: {
          slow: tool({
            inputSchema: z.object({}),
            execute: () =>
              new Promise<string>((resolve) =>
                setTimeout(() => resolve("ok"), 240_000)
              ),
          }),
        },
      });
      const parts: string[] = [];
      const drained = (async () => {
        for await (const part of result.fullStream) parts.push(part.type);
      })();
      await jest.advanceTimersByTimeAsync(241_000);
      await drained;
      expect(parts).not.toContain("error");
      expect(parts).not.toContain("abort");
      expect(parts).toContain("tool-result");
      expect(await result.text).toBe("done");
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

  describe("the org's saved choice (#1179)", () => {
    const OPUS = "claude-opus-4-8";
    const saved = { modelId: OPUS, allowedModels: { agent: [OPUS] } };

    beforeEach(() => {
      mockForCall.mockReset();
      mockForCall.mockResolvedValue(undefined);
    });

    it("generateObject serves the org's allowed choice and names it (case 30)", async () => {
      mockForCall.mockResolvedValue(saved);
      AiService.setModelForTesting("agent", mockObjectModel({ answer: "y" }));
      const { attribution } = await AiService.generateObject({
        role: "agent",
        organizationId: "org-1",
        schema: z.object({ answer: z.string() }),
        prompt: "p",
      });
      expect(mockForCall).toHaveBeenCalledWith("org-1", "agent");
      expect(attribution.modelId).toBe(OPUS);
      expect(attribution.displayName).toBe("Claude Opus 4.8");
    });

    it("generateText serves the org's allowed choice, and the SDK never sees selection (case 31)", async () => {
      mockForCall.mockResolvedValue(saved);
      const model = mockTextModel("ok");
      AiService.setModelForTesting("agent", model);
      const { attribution } = await AiService.generateText({
        role: "agent",
        organizationId: "org-1",
        prompt: "p",
      });
      expect(attribution.modelId).toBe(OPUS);

      // A caller's selection wins and isn't loaded again.
      mockForCall.mockClear();
      const passed = await AiService.generateText({
        role: "agent",
        organizationId: "org-1",
        selection: { modelId: "claude-sonnet-4-6", allowedModels: {} },
        prompt: "p",
      });
      expect(mockForCall).not.toHaveBeenCalled();
      expect(passed.attribution.modelId).toBe("claude-sonnet-4-6");
      expect(JSON.stringify(model.doGenerateCalls)).not.toContain(
        "allowedModels"
      );
    });

    it("stream serves the selection it is passed, and the SDK args never carry it (case 32)", async () => {
      const model = mockStreamModel([textStep("hi")]);
      AiService.setModelForTesting("agent", model);
      const { result, attribution } = AiService.stream({
        role: "agent",
        organizationId: "org-1",
        selection: saved,
        prompt: "hello",
      });
      for await (const part of result.fullStream) void part;
      expect(attribution.modelId).toBe(OPUS);
      // stream stays synchronous: it never loads a choice itself.
      expect(mockForCall).not.toHaveBeenCalled();
      expect(model.doStreamCalls).toHaveLength(1);
      expect(JSON.stringify(model.doStreamCalls[0])).not.toContain(
        "allowedModels"
      );
    });

    it("a failed load serves the default and the call succeeds (case 33)", async () => {
      // forCall fails open: it resolves undefined rather than throwing.
      mockForCall.mockResolvedValue(undefined);
      AiService.setModelForTesting("agent", mockTextModel("fine"));
      const { result, attribution } = await AiService.generateText({
        role: "agent",
        organizationId: "org-1",
        prompt: "p",
      });
      expect(result.text).toBe("fine");
      expect(attribution.modelId).toBe("claude-sonnet-4-6");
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
      [404, "auth"],
      [400, "provider_error"],
      [500, "provider_error"],
    ])("classifies HTTP %i as %s", (status, expected) => {
      expect(kind(apiError(status))).toBe(expected);
    });

    it("has fixed copy for every kind, cancelled included", () => {
      expect(AI_CALL_ERROR_MESSAGES.cancelled).toBe(
        "The request was cancelled."
      );
    });

    it("classifies a missing AWS identity (Bedrock's credential chain) as auth", () => {
      const err = Object.assign(new Error("Could not load credentials"), {
        name: "CredentialsProviderError",
      });
      expect(kind(err)).toBe("auth");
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

describe("Prompt caching (#1226)", () => {
  const savedSwitch = environment.AI_PROMPT_CACHING;
  beforeEach(() => {
    logInfo.mockReset();
    environment.AI_PROMPT_CACHING = undefined;
  });
  afterEach(() => {
    AiService.clearModelsForTesting();
    environment.AI_PROMPT_CACHING = savedSwitch;
  });

  describe("cacheMarkers", () => {
    const AGENT = { prefixTtl: "1h", conversationTtl: "5m" } as const;
    const base = {
      cache: AGENT,
      toolNames: ["first", "last"],
      hasSystem: true,
      messageCount: 5,
      settledMessages: 3,
    };

    it("plans nothing without a cache setting", () => {
      expect(cacheMarkers({ ...base, cache: undefined })).toEqual({
        tool: null,
        system: false,
        message: null,
        tail: false,
      });
    });

    it("marks the last tool, or none without tools", () => {
      expect(cacheMarkers(base).tool).toBe("last");
      expect(cacheMarkers({ ...base, toolNames: [] }).tool).toBeNull();
    });

    it("marks the system prompt only when there is one", () => {
      expect(cacheMarkers(base).system).toBe(true);
      expect(cacheMarkers({ ...base, hasSystem: false }).system).toBe(false);
    });

    it("marks the last settled message and each step's tail", () => {
      expect(cacheMarkers(base)).toMatchObject({ message: 2, tail: true });
    });

    it.each([0, undefined, 5, 6])(
      "marks no message for %p settled of 5, so the last message is never marked",
      (settledMessages) => {
        expect(cacheMarkers({ ...base, settledMessages }).message).toBeNull();
      }
    );

    it("marks no history and no tail without a conversation TTL", () => {
      expect(cacheMarkers({ ...base, cache: { prefixTtl: "5m" } })).toEqual({
        tool: "last",
        system: true,
        message: null,
        tail: false,
      });
    });

    it("never plans more than 4 markers, the settled one before the tail", () => {
      for (const cache of [undefined, AGENT, { prefixTtl: "5m" } as const]) {
        for (const toolNames of [[], ["a"], ["a", "b", "c"]]) {
          for (const hasSystem of [true, false]) {
            for (let messageCount = 0; messageCount < 4; messageCount++) {
              for (const settledMessages of [undefined, 0, 1, 2, 3, 4]) {
                const plan = cacheMarkers({
                  cache,
                  toolNames,
                  hasSystem,
                  messageCount,
                  settledMessages,
                });
                const explicit =
                  Number(plan.tool !== null) +
                  Number(plan.system) +
                  Number(plan.message !== null) +
                  Number(plan.tail);
                expect(explicit).toBeLessThanOrEqual(4);
                if (plan.message !== null) {
                  expect(plan.message).toBeLessThan(messageCount - 1);
                }
              }
            }
          }
        }
      }
    });
  });

  const tools = {
    first: tool({
      description: "first tool",
      inputSchema: z.object({}),
      execute: async () => "one",
    }),
    last: tool({
      description: "last tool",
      inputSchema: z.object({}),
      execute: async () => "two",
    }),
  };
  const history = [
    { role: "user" as const, content: "q1" },
    { role: "assistant" as const, content: "a1" },
    { role: "user" as const, content: "q2" },
    { role: "assistant" as const, content: "a2" },
    { role: "user" as const, content: "q3" },
  ];

  const drain = async (result: {
    fullStream: AsyncIterable<unknown>;
    text: PromiseLike<string>;
  }) => {
    for await (const part of result.fullStream) void part;
    await result.text;
  };

  describe("stream", () => {
    it("marks the agent's last tool, system prompt, last settled message and last message: exactly 4", async () => {
      const model = mockStreamModel([textStep("ok")]);
      AiService.setModelForTesting("agent", model);
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history,
        tools,
        settledMessages: 3,
      });
      await drain(result);
      expect(cacheMarks(model.doStreamCalls[0])).toEqual([
        { at: "tool:last", ttl: "1h" },
        { at: "system:0", ttl: "1h" },
        { at: "message:2", ttl: "5m" },
        { at: "message:4", ttl: "5m" },
      ]);
    });

    // #1232: the portal sends a stable and a variable system message; only
    // the stable one is shared, so only it is marked.
    it("marks only the first of a two-message system prompt", async () => {
      const model = mockStreamModel([textStep("ok")]);
      AiService.setModelForTesting("agent", model);
      const { result } = AiService.stream({
        role: "agent",
        system: [
          { role: "system", content: "stable part" },
          { role: "system", content: "variable part" },
        ],
        messages: history,
        tools,
        settledMessages: 3,
      });
      await drain(result);
      const call = model.doStreamCalls[0];
      expect(cacheMarks(call)).toEqual([
        { at: "tool:last", ttl: "1h" },
        { at: "system:0", ttl: "1h" },
        { at: "message:2", ttl: "5m" },
        { at: "message:4", ttl: "5m" },
      ]);
      const systems = call.prompt.filter((m) => m.role === "system");
      expect(systems.map((m) => m.content)).toEqual([
        "stable part",
        "variable part",
      ]);
    });

    it("marks only the base of a later step's split system prompt", async () => {
      const model = mockStreamModel([
        toolCallStep("first", {}),
        textStep("done"),
      ]);
      AiService.setModelForTesting("agent", model);
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history,
        tools,
        settledMessages: 3,
        stopWhen: stepCountIs(3),
        prepareStep: ({ stepNumber }) => ({
          system: [
            { role: "system" as const, content: "base prompt" },
            { role: "system" as const, content: `reminder ${stepNumber}` },
          ],
        }),
      });
      await drain(result);
      expect(model.doStreamCalls).toHaveLength(2);
      const step1 = model.doStreamCalls[1];
      expect(cacheMarks(step1)).toEqual([
        { at: "tool:last", ttl: "1h" },
        { at: "system:0", ttl: "1h" },
        { at: "message:2", ttl: "5m" },
        { at: "message:6", ttl: "5m" },
      ]);
      const systems = step1.prompt.filter((m) => m.role === "system");
      expect(systems.map((m) => m.content)).toEqual([
        "base prompt",
        "reminder 1",
      ]);
    });

    it("marks 3 when no history is settled yet", async () => {
      const model = mockStreamModel([textStep("ok")]);
      AiService.setModelForTesting("agent", model);
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history,
        tools,
        settledMessages: 0,
      });
      await drain(result);
      expect(cacheMarks(model.doStreamCalls[0]).map((m) => m.at)).toEqual([
        "tool:last",
        "system:0",
        "message:4",
      ]);
    });

    // Code review: a per-step reminder must come after every marker, or a
    // changed reminder breaks the history's cache. A message prepareStep
    // appends is never marked; the step's last real message is.
    it("marks the step's last input message, not a message prepareStep appends", async () => {
      const model = mockStreamModel([
        toolCallStep("first", {}),
        textStep("done"),
      ]);
      AiService.setModelForTesting("agent", model);
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history,
        tools,
        settledMessages: 3,
        stopWhen: stepCountIs(3),
        prepareStep: ({ messages, stepNumber }) => ({
          messages: [
            ...messages,
            { role: "user" as const, content: `reminder ${stepNumber}` },
          ],
        }),
      });
      await drain(result);
      expect(model.doStreamCalls).toHaveLength(2);
      expect(cacheMarks(model.doStreamCalls[0])).toEqual([
        { at: "tool:last", ttl: "1h" },
        { at: "system:0", ttl: "1h" },
        { at: "message:2", ttl: "5m" },
        { at: "message:4", ttl: "5m" },
      ]);
      // Step 1: 5 history + the tool call + its result, then the reminder.
      expect(cacheMarks(model.doStreamCalls[1])).toEqual([
        { at: "tool:last", ttl: "1h" },
        { at: "system:0", ttl: "1h" },
        { at: "message:2", ttl: "5m" },
        { at: "message:6", ttl: "5m" },
      ]);
      const last = model.doStreamCalls[1].prompt.at(-1) as {
        content: Array<{ text?: string }>;
      };
      expect(last.content[0].text).toBe("reminder 1");
    });

    it("places no tail marker when prepareStep replaces the step's messages", async () => {
      const model = mockStreamModel([textStep("ok")]);
      AiService.setModelForTesting("agent", model);
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history,
        tools,
        settledMessages: 3,
        prepareStep: () => ({
          messages: [{ role: "user" as const, content: "something else" }],
        }),
      });
      await drain(result);
      expect(cacheMarks(model.doStreamCalls[0]).map((m) => m.at)).toEqual([
        "tool:last",
        "system:0",
      ]);
    });

    it("marks nothing for a role without a cache setting", async () => {
      const model = mockStreamModel([textStep("ok")]);
      AiService.setModelForTesting("api_field_classifier", model);
      const { result } = AiService.stream({
        role: "api_field_classifier",
        system: "base prompt",
        messages: history,
        tools,
        settledMessages: 3,
      });
      await drain(result);
      expect(cacheMarks(model.doStreamCalls[0])).toEqual([]);
    });

    it("keeps a tool's and a message's own provider options", async () => {
      const model = mockStreamModel([textStep("ok")]);
      AiService.setModelForTesting("agent", model);
      const keep = { other: { keep: true } };
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history.map((m, i) =>
          i === 2 ? { ...m, providerOptions: keep } : m
        ),
        tools: { ...tools, last: { ...tools.last, providerOptions: keep } },
        settledMessages: 3,
      });
      await drain(result);
      const call = model.doStreamCalls[0] as unknown as {
        tools: Array<{ name: string; providerOptions?: unknown }>;
        prompt: Array<{ role: string; providerOptions?: unknown }>;
      };
      const marked = {
        other: { keep: true },
        anthropic: {
          cacheControl: { type: "ephemeral", ttl: expect.any(String) },
        },
      };
      expect(
        call.tools.find((t) => t.name === "last")?.providerOptions
      ).toEqual(marked);
      const messages = call.prompt.filter((m) => m.role !== "system");
      expect(messages[2].providerOptions).toEqual(marked);
    });

    it("marks nothing anywhere when AI_PROMPT_CACHING is off", async () => {
      environment.AI_PROMPT_CACHING = "off";
      const agent = mockStreamModel([textStep("ok")]);
      AiService.setModelForTesting("agent", agent);
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history,
        tools,
        settledMessages: 3,
      });
      await drain(result);
      expect(cacheMarks(agent.doStreamCalls[0])).toEqual([]);

      const codegen = mockTextModel("x");
      AiService.setModelForTesting("chart_codegen", codegen);
      await AiService.generateText({
        role: "chart_codegen",
        system: "sys",
        prompt: "p",
      });
      expect(cacheMarks(codegen.doGenerateCalls[0])).toEqual([]);
    });

    it("logs uncached tokens and cache writes by TTL, summed over steps", async () => {
      const first = toolCallStep("first", {}, "call-1", {
        input: 10,
        cacheRead: 4,
      });
      (first[first.length - 1] as Record<string, unknown>).providerMetadata =
        cacheWriteMetadata({ h1: 900, m5: 100 });
      const second = textStep("done", { input: 10, cacheRead: 4 });
      (second[second.length - 1] as Record<string, unknown>).providerMetadata =
        cacheWriteMetadata({ m5: 50 });
      AiService.setModelForTesting("agent", mockStreamModel([first, second]));
      const { result } = AiService.stream({
        role: "agent",
        system: "base prompt",
        messages: history,
        tools,
        stopWhen: stepCountIs(3),
      });
      await drain(result);
      expect(logged(logInfo, "ai.usage")[0]).toMatchObject({
        inputTokens: 20,
        uncachedInputTokens: 12,
        cacheReadTokens: 8,
        cacheWrite5mTokens: 150,
        cacheWrite1hTokens: 900,
      });
    });
  });

  describe("generateText and generateObject", () => {
    it("marks only chart_codegen's system prompt, for 5 minutes, and keeps its reasoning options", async () => {
      const model = mockTextModel("x");
      AiService.setModelForTesting("chart_codegen", model);
      await AiService.generateText({
        role: "chart_codegen",
        system: "sys",
        prompt: "p",
      });
      const call = model.doGenerateCalls[0];
      expect(cacheMarks(call)).toEqual([{ at: "system:0", ttl: "5m" }]);
      expect(call.providerOptions).toEqual({
        anthropic: { thinking: { type: "adaptive" }, effort: "high" },
      });
    });

    // #1176: the connection type's mapper decides both.
    it("sends no cache markers when the connection's marker is null", async () => {
      const anthropic = ProviderRegistry.mapper("anthropic");
      ProviderRegistry.setMapperForTesting("anthropic", {
        ...anthropic,
        cacheMarker: () => null,
      });
      try {
        const agent = mockStreamModel([textStep("ok")]);
        AiService.setModelForTesting("agent", agent);
        const { result } = AiService.stream({
          role: "agent",
          system: "base prompt",
          messages: history,
          tools,
          settledMessages: 3,
        });
        await drain(result);
        expect(cacheMarks(agent.doStreamCalls[0])).toEqual([]);
        const call = agent.doStreamCalls[0] as unknown as {
          tools: Array<{ providerOptions?: unknown }>;
          prompt: Array<{ providerOptions?: unknown }>;
        };
        for (const part of [...call.tools, ...call.prompt]) {
          expect(part.providerOptions).toBeUndefined();
        }
      } finally {
        ProviderRegistry.setMapperForTesting("anthropic", undefined);
      }
    });

    it("sends no providerOptions when the connection drops the role's reasoning", async () => {
      const anthropic = ProviderRegistry.mapper("anthropic");
      ProviderRegistry.setMapperForTesting("anthropic", {
        ...anthropic,
        reasoning: () => null,
      });
      try {
        expect(
          AiService.resolveModel({ role: "chart_codegen" }).callSettings
        ).not.toHaveProperty("providerOptions");
        const model = mockTextModel("x");
        AiService.setModelForTesting("chart_codegen", model);
        await AiService.generateText({
          role: "chart_codegen",
          system: "sys",
          prompt: "p",
        });
        expect(model.doGenerateCalls[0].providerOptions).toBeUndefined();
        // The cache marker still goes on: reasoning and caching are separate.
        expect(cacheMarks(model.doGenerateCalls[0])).toEqual([
          { at: "system:0", ttl: "5m" },
        ]);
      } finally {
        ProviderRegistry.setMapperForTesting("anthropic", undefined);
      }
    });

    it("logs null cache writes when the provider reports none", async () => {
      AiService.setModelForTesting(
        "api_transform_suggester",
        mockObjectModel({ answer: "a" }, { input: 12, output: 3 })
      );
      await AiService.generateObject({
        role: "api_transform_suggester",
        schema: z.object({ answer: z.string() }),
        prompt: "p",
      });
      expect(logged(logInfo, "ai.usage")[0]).toMatchObject({
        uncachedInputTokens: 12,
        cacheWrite5mTokens: null,
        cacheWrite1hTokens: null,
      });
    });
  });
});

describe("the org's own account (#1181)", () => {
  const credential = {
    id: "cred-1",
    version: 3,
    name: "Acme prod",
    provider: "anthropic" as const,
    region: null,
    resourceName: null,
    location: null,
    project: null,
    secrets: { apiKey: "sk-ant-org-key-0123456789" },
  };
  const orgSelection = (over: object = {}) => ({
    modelId: "claude-opus-4-8",
    account: "org" as const,
    credential: { ...credential, status: "active" as const },
    byoEntitled: true,
    byoPolicy: { enabled: true, connectionTypes: ["anthropic" as const] },
    ...over,
  });
  let built: jest.SpiedFunction<typeof OrgClientCache.languageModel>;
  const serveOrgWith = (model: unknown) =>
    built.mockReturnValue(model as never);

  beforeEach(() => {
    logInfo.mockReset();
    logWarn.mockReset();
    mockMarkRejected.mockReset();
    built = jest.spyOn(OrgClientCache, "languageModel");
  });
  afterEach(() => built.mockRestore());

  it("runs on the org's client, attributed to the org's account", async () => {
    serveOrgWith(mockTextModel("hi"));
    const { attribution } = await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection(),
      prompt: "hello",
    });
    expect(built).toHaveBeenCalledWith(
      expect.objectContaining({ id: "claude-opus-4-8" }),
      credential
    );
    expect(attribution).toMatchObject({
      modelId: "claude-opus-4-8",
      account: "org",
      accountName: "Acme prod",
      credentialId: "cred-1",
    });
  });

  it("logs the credential id on ai.usage, and null on the platform's account", async () => {
    serveOrgWith(mockTextModel("hi"));
    await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection(),
      prompt: "hello",
    });
    AiService.setModelForTesting("agent", mockTextModel("hi"));
    try {
      await AiService.generateText({
        role: "agent",
        organizationId: "org-1",
        selection: null,
        prompt: "hello",
      });
    } finally {
      AiService.setModelForTesting("agent", null);
    }
    const usage = logged(logInfo, "ai.usage");
    expect(usage[0].credentialId).toBe("cred-1");
    expect(usage[1].credentialId).toBeNull();
    expect(JSON.stringify(usage)).not.toContain(credential.secrets.apiKey);
  });

  it("fails closed with org_credential_unavailable naming why, never serving the platform", async () => {
    const cases = [
      [orgSelection({ credential: null }), "no longer has"],
      [orgSelection({ byoEntitled: false }), "your plan no longer includes"],
      [
        orgSelection({
          byoPolicy: { enabled: true, connectionTypes: ["bedrock"] },
        }),
        "no longer allows that provider",
      ],
    ] as const;
    for (const [sel, says] of cases) {
      const err = await AiService.generateText({
        role: "agent",
        organizationId: "org-1",
        selection: sel,
        prompt: "hello",
      }).catch((e: unknown) => e);
      expect(err).toBeInstanceOf(AiCallError);
      const call = err as InstanceType<typeof AiCallError>;
      expect(call.kind).toBe("org_credential_unavailable");
      expect(call.message).toContain(says);
    }
    expect(built).not.toHaveBeenCalled();
  });

  it("a key this installation can't decrypt fails closed saying so, not as a removed account", async () => {
    const err = await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection({
        credential: null,
        unreadableCredential: { id: "cred-1", provider: "anthropic" as const },
      }),
      prompt: "hello",
    }).catch((e: unknown) => e);
    const call = err as InstanceType<typeof AiCallError>;
    expect(call.kind).toBe("org_credential_unavailable");
    expect(call.message).toBe(
      "This feature is set to your organization's own AI provider account, but its saved key can't be read. Someone who can manage AI provider accounts can replace the key in Settings → AI models."
    );
    expect(built).not.toHaveBeenCalled();
    expect(mockMarkRejected).not.toHaveBeenCalled();
  });

  it("a rejected key fails closed as the provider's refusal, naming it, without marking it again", async () => {
    const err = await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection({
        credential: {
          ...credential,
          status: "rejected" as const,
          rejectedReason: "invalid_key" as const,
        },
      }),
      prompt: "hello",
    }).catch((e: unknown) => e);
    const call = err as InstanceType<typeof AiCallError>;
    expect(call.kind).toBe("org_credential_rejected");
    expect(call.message).toBe(
      "Your organization's Anthropic account refused the request (the key wasn't accepted). Someone who can manage AI provider accounts can replace the key in Settings → AI models."
    );
    expect(built).not.toHaveBeenCalled();
    expect(mockMarkRejected).not.toHaveBeenCalled();
  });

  it("a 401 is org_credential_rejected, names the provider, and marks the credential", async () => {
    serveOrgWith(mockErrorModel(apiError(401, "bad key")));
    const err = (await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection(),
      prompt: "hello",
    }).catch((e: unknown) => e)) as InstanceType<typeof AiCallError>;
    expect(err.kind).toBe("org_credential_rejected");
    expect(err.message).toContain("Anthropic");
    expect(err.message).not.toContain("bad key");
    expect(mockMarkRejected).toHaveBeenCalledWith(
      "org-1",
      credential,
      "invalid_key"
    );
  });

  it("a 403 refusing one model is no_model_access and pauses nothing (code review #1)", async () => {
    serveOrgWith(
      mockErrorModel(
        apiError(
          403,
          "You don't have access to the model with the specified model ID.",
          JSON.stringify({
            message:
              "You don't have access to the model with the specified model ID.",
          })
        )
      )
    );
    const err = (await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection(),
      prompt: "hello",
    }).catch((e: unknown) => e)) as InstanceType<typeof AiCallError>;
    expect(err.kind).toBe("org_credential_rejected");
    expect(err.rejection?.reason).toBe("no_model_access");
    expect(mockMarkRejected).not.toHaveBeenCalled();
  });

  it("a 403 that isn't about a model still marks the key rejected", async () => {
    serveOrgWith(mockErrorModel(apiError(403, "Forbidden")));
    const err = (await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection(),
      prompt: "hello",
    }).catch((e: unknown) => e)) as InstanceType<typeof AiCallError>;
    expect(err.rejection?.reason).toBe("invalid_key");
    expect(mockMarkRejected).toHaveBeenCalledWith(
      "org-1",
      credential,
      "invalid_key"
    );
  });

  it("a 402 is org_credential_rejected without marking; a 429 stays unavailable", async () => {
    serveOrgWith(mockErrorModel(apiError(402, "payment required")));
    const credit = (await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection(),
      prompt: "hello",
    }).catch((e: unknown) => e)) as InstanceType<typeof AiCallError>;
    expect(credit.kind).toBe("org_credential_rejected");
    serveOrgWith(mockErrorModel(apiError(429, "slow down")));
    const limited = (await AiService.generateText({
      role: "agent",
      organizationId: "org-1",
      selection: orgSelection(),
      prompt: "hello",
    }).catch((e: unknown) => e)) as InstanceType<typeof AiCallError>;
    expect(limited.kind).toBe("unavailable");
    expect(mockMarkRejected).not.toHaveBeenCalled();
  });

  it("a failure never retries on the platform's account", async () => {
    const platform = mockTextModel("platform");
    AiService.setModelForTesting("agent", null);
    const registry = jest.spyOn(ProviderRegistry, "languageModel");
    registry.mockReturnValue(platform as never);
    serveOrgWith(mockErrorModel(apiError(401, "bad key")));
    try {
      await AiService.generateText({
        role: "agent",
        organizationId: "org-1",
        selection: orgSelection(),
        prompt: "hello",
      }).catch(() => undefined);
      expect(registry).not.toHaveBeenCalled();
      expect(platform.doGenerateCalls).toHaveLength(0);
    } finally {
      registry.mockRestore();
    }
  });

  it("toAiCallError with an org attribution reads a stream's 401 as rejected", () => {
    const err = AiService.toAiCallError("agent", apiError(401, "bad key"), {
      role: "agent",
      modelId: "claude-opus-4-8",
      displayName: "Claude Opus 4.8",
      provider: "anthropic",
      account: "org",
      accountName: "Acme prod",
      credentialId: "cred-1",
    });
    expect(err.kind).toBe("org_credential_rejected");
    expect(AiService.toAiCallError("agent", apiError(401, "x")).kind).toBe(
      "auth"
    );
  });
});
