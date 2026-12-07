import { createAnthropic } from "@ai-sdk/anthropic";
import {
  APICallError,
  generateObject as sdkGenerateObject,
  generateText as sdkGenerateText,
  JSONParseError,
  NoObjectGeneratedError,
  RetryError,
  streamText as sdkStreamText,
  TypeValidationError,
  type LanguageModel,
  type LanguageModelUsage,
} from "ai";
import type { z } from "zod";

import type { AiAttribution, AiModelRole } from "@portalai/core/registries";

import {
  AI_ROLE_SETTINGS,
  roleModel,
  type AiReasoning,
  type AiTimeout,
} from "../config/ai-models.config.js";
import { environment } from "../environment.js";
import { createLogger } from "../utils/logger.util.js";

const aiLogger = createLogger({ module: "ai" });

type AnthropicProvider = ReturnType<typeof createAnthropic>;
type AnthropicSettings = NonNullable<Parameters<typeof createAnthropic>[0]>;

/**
 * Build the Anthropic provider settings from environment (#567). When
 * `ANTHROPIC_BASE_URL` is set, the client routes through that prefix (a proxy
 * / self-hosted gateway seam for off-AWS / residency installs); unset leaves
 * the SDK default (https://api.anthropic.com/v1) untouched.
 */
export function buildAnthropicSettings(
  env: Pick<typeof environment, "ANTHROPIC_API_KEY" | "ANTHROPIC_BASE_URL">
): AnthropicSettings {
  return {
    apiKey: env.ANTHROPIC_API_KEY,
    ...(env.ANTHROPIC_BASE_URL ? { baseURL: env.ANTHROPIC_BASE_URL } : {}),
  };
}

/**
 * The Anthropic provider, constructed lazily and memoized (#579). Building it
 * at module load would instantiate a vendor client on every boot — including
 * an agent-less `residency` install that never calls the model. Deferring
 * construction to first use means a residency deployment that doesn't use the
 * agent creates no outbound vendor client at boot. Behavior when the agent IS
 * used is identical.
 */
let anthropicProvider: AnthropicProvider | undefined;
export function getAnthropic(): AnthropicProvider {
  return (anthropicProvider ??= createAnthropic(
    buildAnthropicSettings(environment)
  ));
}

// ─── Model roles (#1172) ────────────────────────────────────────────────────
//
// Every model call goes through `resolveModel` and one of the three wrappers
// below. Call sites name a role; the role's model, reasoning, timeout and
// retries come from config/ai-models.config.ts. The wrappers log usage
// (`ai.usage`) and errors (`ai.error`), and turn any provider failure into an
// `AiCallError` whose message is fixed copy, so a provider's text never
// reaches a user, the agent or an HTTP body.

export type AiCallErrorKind =
  | "timeout"
  | "unavailable"
  | "auth"
  | "invalid_output"
  | "provider_error"
  | "cancelled";

export const AI_CALL_ERROR_MESSAGES: Record<AiCallErrorKind, string> = {
  timeout: "The AI model took too long to respond. Try again.",
  unavailable: "The AI service is busy right now. Try again in a moment.",
  auth: "The AI service isn't set up correctly. Contact your administrator.",
  invalid_output:
    "The AI model returned a response that couldn't be used. Try again.",
  provider_error: "The AI service returned an error. Try again.",
  cancelled: "The request was cancelled.",
};

/** A failed model call. `message` is always fixed copy; the provider's error
 *  is the `cause`, for logs only. */
export class AiCallError extends Error {
  override readonly name = "AiCallError" as const;
  constructor(
    readonly role: AiModelRole,
    readonly kind: AiCallErrorKind,
    options?: ErrorOptions
  ) {
    super(AI_CALL_ERROR_MESSAGES[kind], options);
  }

  /** Serializes without the cause, so a stray JSON.stringify can't leak it. */
  toJSON(): {
    name: string;
    role: AiModelRole;
    kind: AiCallErrorKind;
    message: string;
  } {
    return {
      name: this.name,
      role: this.role,
      kind: this.kind,
      message: this.message,
    };
  }
}

function classify(err: unknown): AiCallErrorKind {
  const inner = RetryError.isInstance(err) ? err.lastError : err;
  const name = (inner as { name?: unknown } | null)?.name;
  if (name === "TimeoutError" || name === "AbortError") return "timeout";
  if (APICallError.isInstance(inner)) {
    const status = inner.statusCode;
    if (status === 429 || status === 503 || status === 529)
      return "unavailable";
    if (status === 401 || status === 403) return "auth";
    return "provider_error";
  }
  if (
    NoObjectGeneratedError.isInstance(inner) ||
    JSONParseError.isInstance(inner) ||
    TypeValidationError.isInstance(inner)
  ) {
    return "invalid_output";
  }
  return "provider_error";
}

type ProviderOptions = NonNullable<
  Parameters<typeof sdkGenerateText>[0]["providerOptions"]
>;

export interface ResolvedModel {
  model: LanguageModel;
  callSettings: {
    timeout?: AiTimeout;
    maxRetries: number;
    providerOptions?: ProviderOptions;
  };
  attribution: AiAttribution;
}

export interface AiCallContext {
  role: AiModelRole;
  /** The org the call serves. Unused for resolution until #1179/#1181;
   *  logged with usage now. */
  organizationId?: string;
}

/** Settings the AI service owns; a call site can't pass them. */
type Managed = "model" | "maxRetries" | "timeout" | "providerOptions";

function reasoningOptions(reasoning: AiReasoning): ProviderOptions {
  return {
    anthropic: { thinking: { type: "adaptive" }, effort: reasoning },
  };
}

/** Absent counts log as null, never 0. */
const count = (n: number | undefined): number | null => n ?? null;

function usageFields(usage: LanguageModelUsage | undefined) {
  return {
    inputTokens: count(usage?.inputTokens),
    outputTokens: count(usage?.outputTokens),
    reasoningTokens: count(usage?.outputTokenDetails?.reasoningTokens),
    cacheReadTokens: count(usage?.inputTokenDetails?.cacheReadTokens),
    cacheWriteTokens: count(usage?.inputTokenDetails?.cacheWriteTokens),
  };
}

function logUsage(
  attribution: AiAttribution,
  organizationId: string | undefined,
  usage: LanguageModelUsage | undefined,
  started: number,
  steps?: number
): void {
  aiLogger.info(
    {
      event: "ai.usage",
      ...attribution,
      organizationId: organizationId ?? null,
      ...usageFields(usage),
      durationMs: Date.now() - started,
      ...(steps !== undefined ? { steps } : {}),
    },
    "AI model call completed"
  );
}

function logError(
  attribution: AiAttribution,
  organizationId: string | undefined,
  kind: AiCallErrorKind,
  err: unknown,
  started: number
): void {
  aiLogger.warn(
    {
      event: "ai.error",
      role: attribution.role,
      modelId: attribution.modelId,
      organizationId: organizationId ?? null,
      kind,
      durationMs: Date.now() - started,
      // The logger's `err` serializer sanitizes it (#540, #948).
      err,
    },
    "AI model call failed"
  );
}

/**
 * The total-time limit for a single-shot call. Enforced here rather than by
 * the SDK: `generateObject` ignores `timeout`, and one timer for both
 * single-shot wrappers keeps the behaviour identical.
 */
function totalTimeoutMs(timeout: AiTimeout | undefined): number | undefined {
  return typeof timeout === "number" ? timeout : timeout?.totalMs;
}

function withTimeout(
  timeoutMs: number | undefined,
  callerSignal: AbortSignal | undefined
): { signal: AbortSignal | undefined; clear: () => void } {
  if (timeoutMs === undefined) return { signal: callerSignal, clear: () => {} };
  const controller = new AbortController();
  const timer = setTimeout(
    () =>
      controller.abort(
        new DOMException(
          `AI call timeout of ${timeoutMs}ms exceeded`,
          "TimeoutError"
        )
      ),
    timeoutMs
  );
  const signal = callerSignal
    ? AbortSignal.any([callerSignal, controller.signal])
    : controller.signal;
  return { signal, clear: () => clearTimeout(timer) };
}

const testModels = new Map<AiModelRole, LanguageModel>();

export class AiService {
  /** The model and call settings serving a role. Reads install config only. */
  static resolveModel(ctx: AiCallContext): ResolvedModel {
    const settings = AI_ROLE_SETTINGS[ctx.role];
    const entry = roleModel(ctx.role);
    const model = testModels.get(ctx.role) ?? getAnthropic()(entry.model);
    return {
      model,
      callSettings: {
        ...(settings.timeout !== undefined
          ? { timeout: settings.timeout }
          : {}),
        maxRetries: settings.maxRetries,
        ...(settings.reasoning
          ? { providerOptions: reasoningOptions(settings.reasoning) }
          : {}),
      },
      attribution: {
        role: ctx.role,
        modelId: entry.id,
        provider: entry.provider,
        account: "platform",
      },
    };
  }

  /** Classify any caught model error. Idempotent on an AiCallError. */
  static toAiCallError(role: AiModelRole, err: unknown): AiCallError {
    if (err instanceof AiCallError) return err;
    return new AiCallError(role, classify(err), { cause: err });
  }

  /** As toAiCallError, but a failure after the caller aborted its own signal
   *  is `cancelled`, not a timeout. */
  private static failure(
    role: AiModelRole,
    err: unknown,
    callerSignal: AbortSignal | undefined
  ): AiCallError {
    if (callerSignal?.aborted && !(err instanceof AiCallError)) {
      return new AiCallError(role, "cancelled", { cause: err });
    }
    return AiService.toAiCallError(role, err);
  }

  /** Streams a multi-step call (the agent loop). Returns synchronously, so
   *  attribution is known before the first chunk. */
  static stream(
    args: AiCallContext & Omit<Parameters<typeof sdkStreamText>[0], Managed>
  ): { result: ReturnType<typeof sdkStreamText>; attribution: AiAttribution } {
    const { role, organizationId, onFinish, onError, ...rest } = args;
    const { model, callSettings, attribution } = AiService.resolveModel({
      role,
      organizationId,
    });
    const started = Date.now();
    const result = sdkStreamText({
      ...rest,
      model,
      ...callSettings,
      onFinish: async (event) => {
        logUsage(
          attribution,
          organizationId,
          event.totalUsage,
          started,
          event.steps.length
        );
        await onFinish?.(event);
      },
      onError: async (event) => {
        logError(
          attribution,
          organizationId,
          AiService.failure(role, event.error, rest.abortSignal).kind,
          event.error,
          started
        );
        await onError?.(event);
      },
    } as Parameters<typeof sdkStreamText>[0]);
    return { result, attribution };
  }

  /** A single-shot text call. */
  static async generateText(
    args: AiCallContext & Omit<Parameters<typeof sdkGenerateText>[0], Managed>
  ): Promise<{
    result: Awaited<ReturnType<typeof sdkGenerateText>>;
    attribution: AiAttribution;
  }> {
    const { role, organizationId, abortSignal, ...rest } = args;
    const { model, callSettings, attribution } = AiService.resolveModel({
      role,
      organizationId,
    });
    const { timeout, ...settings } = callSettings;
    const limit = withTimeout(totalTimeoutMs(timeout), abortSignal);
    const started = Date.now();
    try {
      const result = await sdkGenerateText({
        ...rest,
        model,
        ...settings,
        abortSignal: limit.signal,
      } as Parameters<typeof sdkGenerateText>[0]);
      logUsage(attribution, organizationId, result.totalUsage, started);
      return { result, attribution };
    } catch (err) {
      const error = AiService.failure(role, err, abortSignal);
      logError(attribution, organizationId, error.kind, err, started);
      throw error;
    } finally {
      limit.clear();
    }
  }

  /** A single-shot structured call: the result's `object` matches `schema`.
   *  The SDK's `generateObject` stays underneath until #1176 decides the
   *  structured-output mode. */
  static async generateObject<S extends z.ZodType>(
    args: AiCallContext & {
      schema: S;
      prompt: string;
      system?: string;
      abortSignal?: AbortSignal;
    }
  ): Promise<{
    result: { object: z.infer<S>; usage: LanguageModelUsage };
    attribution: AiAttribution;
  }> {
    const { role, organizationId, abortSignal, schema, prompt, system } = args;
    const { model, callSettings, attribution } = AiService.resolveModel({
      role,
      organizationId,
    });
    const { timeout, ...settings } = callSettings;
    const limit = withTimeout(totalTimeoutMs(timeout), abortSignal);
    const started = Date.now();
    try {
      const result = await sdkGenerateObject({
        model,
        schema,
        prompt,
        ...(system !== undefined ? { system } : {}),
        ...settings,
        abortSignal: limit.signal,
      });
      logUsage(attribution, organizationId, result.usage, started);
      return {
        result: { object: result.object as z.infer<S>, usage: result.usage },
        attribution,
      };
    } catch (err) {
      const error = AiService.failure(role, err, abortSignal);
      logError(attribution, organizationId, error.kind, err, started);
      throw error;
    } finally {
      limit.clear();
    }
  }

  /** Test only: serve a role from `model` (e.g. a MockLanguageModelV3). The
   *  role's real call settings and attribution still apply. `null` clears. */
  static setModelForTesting(
    role: AiModelRole,
    model: LanguageModel | null
  ): void {
    if (process.env.NODE_ENV !== "test") {
      throw new Error("AiService.setModelForTesting is test-only");
    }
    if (model === null) testModels.delete(role);
    else testModels.set(role, model);
  }

  /** Test only: clear every role's test model. */
  static clearModelsForTesting(): void {
    testModels.clear();
  }
}
