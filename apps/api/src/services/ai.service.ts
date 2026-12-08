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
  type ModelMessage,
  type ProviderMetadata,
  type SystemModelMessage,
  type ToolSet,
} from "ai";
import type { z } from "zod";

import type { AiAttribution, AiModelRole } from "@portalai/core/registries";

import {
  AI_ROLE_SETTINGS,
  roleCache,
  type AiCacheSettings,
  type AiReasoning,
  type AiTimeout,
} from "../config/ai-models.config.js";
import { entryConnection, roleEntry } from "../config/ai-catalog.config.js";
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

/** What each step reports beyond the SDK's usage totals. */
type StepMetadata = { providerMetadata?: ProviderMetadata };

type AnthropicCacheCreation = {
  ephemeral_5m_input_tokens?: number;
  ephemeral_1h_input_tokens?: number;
};

/** Cache writes by TTL, summed over steps (#1226). Anthropic reports them in
 *  the raw usage its provider passes through; null when no step does. */
function cacheWritesByTtl(steps: ReadonlyArray<StepMetadata>) {
  let m5: number | null = null;
  let h1: number | null = null;
  for (const step of steps) {
    const usage = step.providerMetadata?.anthropic?.usage as
      | { cache_creation?: AnthropicCacheCreation }
      | undefined;
    const created = usage?.cache_creation;
    if (typeof created?.ephemeral_5m_input_tokens === "number") {
      m5 = (m5 ?? 0) + created.ephemeral_5m_input_tokens;
    }
    if (typeof created?.ephemeral_1h_input_tokens === "number") {
      h1 = (h1 ?? 0) + created.ephemeral_1h_input_tokens;
    }
  }
  return { cacheWrite5mTokens: m5, cacheWrite1hTokens: h1 };
}

/**
 * `inputTokens` is the total the model read: uncached + cache read + cache
 * write. `uncachedInputTokens` is the part billed at the full input rate.
 */
function usageFields(
  usage: LanguageModelUsage | undefined,
  steps: ReadonlyArray<StepMetadata>
) {
  return {
    inputTokens: count(usage?.inputTokens),
    uncachedInputTokens: count(usage?.inputTokenDetails?.noCacheTokens),
    outputTokens: count(usage?.outputTokens),
    reasoningTokens: count(usage?.outputTokenDetails?.reasoningTokens),
    cacheReadTokens: count(usage?.inputTokenDetails?.cacheReadTokens),
    cacheWriteTokens: count(usage?.inputTokenDetails?.cacheWriteTokens),
    ...cacheWritesByTtl(steps),
  };
}

function logUsage(
  attribution: AiAttribution,
  organizationId: string | undefined,
  usage: LanguageModelUsage | undefined,
  started: number,
  stepResults: ReadonlyArray<StepMetadata>,
  steps?: number
): void {
  aiLogger.info(
    {
      event: "ai.usage",
      ...attribution,
      organizationId: organizationId ?? null,
      ...usageFields(usage, stepResults),
      durationMs: Date.now() - started,
      ...(steps !== undefined ? { steps } : {}),
    },
    "AI model call completed"
  );
}

/** Where a call's cache markers go (#1226). Provider-neutral: `applyCachePlan`
 *  turns it into provider options. */
export interface CachePlan {
  /** The tool to mark (the last of `tools`), or null. */
  tool: string | null;
  /** Mark the first system message. */
  system: boolean;
  /** The index into `messages` to mark, or null. */
  message: number | null;
  /** Mark each step's last input message: the growing tail. */
  tail: boolean;
}

/**
 * The cache markers for one call: at most 4, Anthropic's limit (a request
 * over it is refused). The settled-history marker always comes before the
 * last message, which the tail marker takes.
 *
 * The tail is an explicit marker on the step's last input message rather
 * than the provider's automatic caching, which marks the last block sent: a
 * per-step message that `prepareStep` appends (the portal's reminders) would
 * take that marker and change every step, so nothing written there would be
 * read again.
 */
export function cacheMarkers(args: {
  cache: AiCacheSettings | undefined;
  toolNames: string[];
  hasSystem: boolean;
  messageCount: number;
  /** How many leading messages the next call will resend unchanged. */
  settledMessages: number | undefined;
}): CachePlan {
  const { cache, toolNames, hasSystem, messageCount, settledMessages } = args;
  if (!cache) {
    return { tool: null, system: false, message: null, tail: false };
  }
  const conversation = cache.conversationTtl !== undefined;
  const settled = settledMessages ?? 0;
  return {
    tool: toolNames.length > 0 ? toolNames[toolNames.length - 1] : null,
    system: hasSystem,
    message:
      conversation && settled > 0 && settled < messageCount
        ? settled - 1
        : null,
    tail: conversation,
  };
}

type CacheTtl = "5m" | "1h";

/** `providerOptions` with Anthropic's cache marker added, everything else
 *  kept. */
function withCacheControl(
  options: ProviderOptions | undefined,
  ttl: CacheTtl
): ProviderOptions {
  return {
    ...options,
    anthropic: {
      ...options?.anthropic,
      cacheControl: { type: "ephemeral", ttl },
    },
  };
}

type SystemPrompt = string | SystemModelMessage | SystemModelMessage[];

/** The system prompt as messages, the first marked. */
function markSystem(system: SystemPrompt, ttl: CacheTtl): SystemModelMessage[] {
  const messages: SystemModelMessage[] =
    typeof system === "string"
      ? [{ role: "system", content: system }]
      : Array.isArray(system)
        ? system
        : [system];
  return messages.map((m, i) =>
    i === 0
      ? { ...m, providerOptions: withCacheControl(m.providerOptions, ttl) }
      : m
  );
}

/** The parts of a call the cache markers touch. */
interface CacheableCall {
  system?: SystemPrompt;
  messages?: ModelMessage[];
  tools?: ToolSet;
  prepareStep?: unknown;
}

/**
 * Marks a call's tools, system prompt and settled message per the role's
 * cache settings, and wraps `prepareStep` so each step's system prompt and
 * last input message carry their markers. The call-level provider options
 * pass through unchanged: no automatic caching (see {@link cacheMarkers}).
 */
function applyCachePlan<T extends CacheableCall>(
  role: AiModelRole,
  call: T,
  providerOptions: ProviderOptions | undefined,
  settledMessages: number | undefined
): { call: T; providerOptions: ProviderOptions | undefined } {
  const cache = roleCache(role);
  if (!cache) return { call, providerOptions };
  const plan = cacheMarkers({
    cache,
    toolNames: Object.keys(call.tools ?? {}),
    hasSystem: call.system !== undefined,
    messageCount: call.messages?.length ?? 0,
    settledMessages,
  });
  const conversationTtl = cache.conversationTtl ?? cache.prefixTtl;
  const marked: T = { ...call };
  if (plan.system && call.system !== undefined) {
    marked.system = markSystem(call.system, cache.prefixTtl);
  }
  if (plan.tool !== null && call.tools) {
    const tool = call.tools[plan.tool];
    marked.tools = {
      ...call.tools,
      [plan.tool]: {
        ...tool,
        providerOptions: withCacheControl(
          tool.providerOptions,
          cache.prefixTtl
        ),
      },
    };
  }
  if (plan.message !== null && call.messages) {
    marked.messages = call.messages.map((m, i) =>
      i === plan.message
        ? {
            ...m,
            providerOptions: withCacheControl(
              m.providerOptions,
              conversationTtl
            ),
          }
        : m
    );
  }
  if (plan.tail || (plan.system && typeof call.prepareStep === "function")) {
    marked.prepareStep = markStep(
      call.prepareStep as PrepareStep | undefined,
      plan,
      cache.prefixTtl,
      conversationTtl
    );
  }
  return { call: marked, providerOptions };
}

type PrepareStepResult = { system?: SystemPrompt; messages?: ModelMessage[] };
type PrepareStep = (
  options: { messages: ModelMessage[] } & Record<string, unknown>
) => PrepareStepResult | undefined | Promise<PrepareStepResult | undefined>;

/**
 * Wraps a call's `prepareStep` (or stands in for a missing one) so each step
 * keeps its markers: a system prompt the caller returns gets the prefix
 * marker, and the step's last input message gets the tail marker.
 *
 * A caller that returns `messages` must keep the step's input messages as a
 * prefix and only append after them. Anything else gets no tail marker (it
 * fails open: the step just isn't cached past the prefix).
 */
function markStep(
  prepare: PrepareStep | undefined,
  plan: CachePlan,
  prefixTtl: CacheTtl,
  conversationTtl: CacheTtl
): PrepareStep {
  return async (options) => {
    const result = (await prepare?.(options)) ?? undefined;
    let step: PrepareStepResult = { ...result };
    if (plan.system && result?.system !== undefined) {
      step = { ...step, system: markSystem(result.system, prefixTtl) };
    }
    if (plan.tail) {
      const input = options.messages;
      const messages = result?.messages ?? input;
      const at = input.length - 1;
      if (at >= 0 && messages[at] === input[at]) {
        step = {
          ...step,
          messages: messages.map((m, i) =>
            i === at
              ? {
                  ...m,
                  providerOptions: withCacheControl(
                    m.providerOptions,
                    conversationTtl
                  ),
                }
              : m
          ),
        };
      }
    }
    return step;
  };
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
    const entry = roleEntry(ctx.role);
    const connection = entryConnection(entry);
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
        displayName: entry.displayName,
        provider: connection.type,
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
    args: AiCallContext &
      Omit<Parameters<typeof sdkStreamText>[0], Managed> & {
        /** How many leading `messages` the next turn resends unchanged: the
         *  history that may carry a cache marker (#1226). */
        settledMessages?: number;
      }
  ): { result: ReturnType<typeof sdkStreamText>; attribution: AiAttribution } {
    const {
      role,
      organizationId,
      onFinish,
      onError,
      settledMessages,
      ...callArgs
    } = args;
    const { model, callSettings, attribution } = AiService.resolveModel({
      role,
      organizationId,
    });
    const cached = applyCachePlan(
      role,
      callArgs,
      callSettings.providerOptions,
      settledMessages
    );
    const rest = cached.call;
    const started = Date.now();
    const result = sdkStreamText({
      ...rest,
      model,
      ...callSettings,
      ...(cached.providerOptions
        ? { providerOptions: cached.providerOptions }
        : {}),
      onFinish: async (event) => {
        logUsage(
          attribution,
          organizationId,
          event.totalUsage,
          started,
          event.steps,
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
    const { role, organizationId, abortSignal, ...callArgs } = args;
    const { model, callSettings, attribution } = AiService.resolveModel({
      role,
      organizationId,
    });
    const { timeout, providerOptions, ...settings } = callSettings;
    const cached = applyCachePlan(role, callArgs, providerOptions, undefined);
    const limit = withTimeout(totalTimeoutMs(timeout), abortSignal);
    const started = Date.now();
    try {
      const result = await sdkGenerateText({
        ...cached.call,
        model,
        ...settings,
        ...(cached.providerOptions
          ? { providerOptions: cached.providerOptions }
          : {}),
        abortSignal: limit.signal,
      } as Parameters<typeof sdkGenerateText>[0]);
      logUsage(
        attribution,
        organizationId,
        result.totalUsage,
        started,
        result.steps
      );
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
      logUsage(attribution, organizationId, result.usage, started, [result]);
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
