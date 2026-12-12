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

import type {
  AiCredentialRejection,
  AiOrgAccountProblem,
} from "@portalai/core/contracts";
import type { AllowedModels } from "@portalai/core/models";
import {
  AI_PROVIDER_NAMES,
  type AiAttribution,
  type AiConnectionType,
  type AiModelRole,
} from "@portalai/core/registries";

import {
  AI_ROLE_SETTINGS,
  roleCache,
  type AiCacheSettings,
  type AiTimeout,
} from "../config/ai-models.config.js";
import {
  entryConnection,
  getAiConfig,
  servingForSelection,
  type AiByoPolicy,
  type AiCatalogEntry,
} from "../config/ai-catalog.config.js";
import { credentialCause } from "../utils/ai-credential-cause.util.js";
import { createLogger } from "../utils/logger.util.js";
import {
  OrgClientCache,
  type LoadedCredential,
} from "./ai-providers/org-client-cache.js";
import { ProviderRegistry } from "./ai-providers/provider-registry.js";
import { AiModelSelectionService } from "./ai-model-selection.service.js";
import type { CacheTtl, ProviderOptions } from "./ai-providers/types.js";

const aiLogger = createLogger({ module: "ai" });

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
  | "cancelled"
  // #1181: the org's own provider account refused the call, or can't be
  // used at all. Neither ever runs on the platform's account instead.
  | "org_credential_rejected"
  | "org_credential_unavailable";

export const AI_CALL_ERROR_MESSAGES: Record<AiCallErrorKind, string> = {
  timeout: "The AI model took too long to respond. Try again.",
  unavailable: "The AI service is busy right now. Try again in a moment.",
  auth: "The AI service isn't set up correctly. Contact your administrator.",
  invalid_output:
    "The AI model returned a response that couldn't be used. Try again.",
  provider_error: "The AI service returned an error. Try again.",
  cancelled: "The request was cancelled.",
  org_credential_rejected:
    "Your organization's AI provider account refused the request. Someone who can manage AI provider accounts can replace the key in Settings → AI models.",
  org_credential_unavailable:
    "This feature is set to your organization's own AI provider account, which can't be used right now. Someone who can manage AI provider accounts can check it in Settings → AI models.",
};

/** Why the org's account refused, as the rejected message says it. Fixed
 *  copy: the provider's own text never reaches it. */
const REJECTION_PHRASE: Partial<Record<AiCredentialRejection, string>> = {
  invalid_key: "the key wasn't accepted",
  no_model_access: "the account can't use this model",
  out_of_credit: "the account is out of credit or over its quota",
};

/** The provider and cause of an `org_credential_rejected` failure. */
export interface AiOrgRejection {
  provider: AiConnectionType;
  reason: AiCredentialRejection;
}

/** Why the org's account can't serve a role, as `org_credential_unavailable`
 *  says it (#1181). Fixed copy, matching the settings row's. A rejected key
 *  is `org_credential_rejected` instead, which names the provider. */
const UNAVAILABLE_MESSAGES: Record<
  Exclude<AiOrgAccountProblem, "rejected">,
  string
> = {
  not_allowed:
    "This feature is set to your organization's own AI provider account, but this installation no longer allows that provider. Someone who can manage AI provider accounts can move it to another account in Settings → AI models.",
  not_entitled:
    "This feature is set to your organization's own AI provider account, but your plan no longer includes your own provider accounts. Someone who can manage AI provider accounts can move it back to Portals AI's account in Settings → AI models.",
  missing:
    "This feature is set to an AI provider account your organization no longer has. Someone who can manage AI provider accounts can move it to another account in Settings → AI models.",
  model_unavailable:
    "Your organization's AI provider account can't run this feature's model. Someone who can manage AI provider accounts can choose another model or account in Settings → AI models.",
  unreadable:
    "This feature is set to your organization's own AI provider account, but its saved key can't be read. Someone who can manage AI provider accounts can replace the key in Settings → AI models.",
};

function messageFor(
  kind: AiCallErrorKind,
  rejection: AiOrgRejection | undefined,
  accountProblem: AiOrgAccountProblem | undefined
): string {
  if (
    kind === "org_credential_unavailable" &&
    accountProblem &&
    accountProblem !== "rejected"
  ) {
    return UNAVAILABLE_MESSAGES[accountProblem];
  }
  const phrase = rejection && REJECTION_PHRASE[rejection.reason];
  if (kind !== "org_credential_rejected" || !rejection || !phrase) {
    return AI_CALL_ERROR_MESSAGES[kind];
  }
  return `Your organization's ${AI_PROVIDER_NAMES[rejection.provider]} account refused the request (${phrase}). Someone who can manage AI provider accounts can replace the key in Settings → AI models.`;
}

/** A failed model call. `message` is always fixed copy; the provider's error
 *  is the `cause`, for logs only. */
export class AiCallError extends Error {
  override readonly name = "AiCallError" as const;
  constructor(
    readonly role: AiModelRole,
    readonly kind: AiCallErrorKind,
    options?: ErrorOptions,
    readonly rejection?: AiOrgRejection,
    /** With `org_credential_unavailable`: why the account can't serve. */
    readonly accountProblem?: AiOrgAccountProblem
  ) {
    super(messageFor(kind, rejection, accountProblem), options);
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
  // Bedrock's default AWS chain found no usable identity (#1176).
  if (name === "CredentialsProviderError") return "auth";
  if (APICallError.isInstance(inner)) {
    const status = inner.statusCode;
    if (status === 429 || status === 503 || status === 529)
      return "unavailable";
    if (status === 401 || status === 403) return "auth";
    // The model or endpoint isn't there for this connection: a wrong model
    // id or base URL, or a model the account can't use (Bedrock's
    // ResourceNotFoundException). Retrying can't fix it; config can (#1176).
    if (status === 404) return "auth";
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

/** The org account's fault in a failure (#1181), or null when it isn't the
 *  account's: a rate limit, a timeout, a bad output. */
function orgRejection(err: unknown): AiCredentialRejection | null {
  const name = (
    (RetryError.isInstance(err) ? err.lastError : err) as {
      name?: unknown;
    } | null
  )?.name;
  if (name === "TimeoutError" || name === "AbortError") return null;
  const cause = credentialCause(err);
  return cause === "invalid_key" ||
    cause === "no_model_access" ||
    cause === "out_of_credit"
    ? cause
    : null;
}

export interface ResolvedModel {
  model: LanguageModel;
  callSettings: {
    timeout?: AiTimeout;
    maxRetries: number;
    providerOptions?: ProviderOptions;
  };
  attribution: AiAttribution;
  /** The serving connection's cache marker for a TTL; null when it writes
   *  none (#1176), and then the call gets no cache plan. */
  cacheMarker: (ttl: CacheTtl) => ProviderOptions | null;
  /** Set when the call runs on the org's own account (#1181). */
  org?: OrgCallContext;
}

/** The org account a call runs on, for marking a refused key. */
interface OrgCallContext {
  organizationId: string | undefined;
  credential: LoadedCredential;
}

/** A model chosen for a role on the platform's account, with the tier list
 *  that must admit it (#1177). #1179 loads both and passes them in, so
 *  resolution stays synchronous. */
export interface AiPlatformSelection {
  account?: "platform";
  modelId: string;
  allowedModels: AllowedModels;
}

/** A model chosen for a role on the org's own provider account (#1181),
 *  with what it is checked against. `credential` is null when the saved
 *  credential is gone or can't be decrypted: the role then fails closed. */
export interface AiOrgSelection {
  account: "org";
  modelId: string;
  credential:
    | (LoadedCredential & {
        status: "active" | "rejected";
        rejectedReason?: AiCredentialRejection | null;
      })
    | null;
  /** Set when the credential exists but its saved key can't be decrypted
   *  here; `credential` is then null. */
  unreadableCredential?: { id: string; provider: AiConnectionType };
  byoEntitled: boolean;
  byoPolicy: AiByoPolicy;
}

export type AiSelection = AiPlatformSelection | AiOrgSelection;

const isOrgSelection = (s: AiSelection): s is AiOrgSelection =>
  s.account === "org";

export interface AiCallContext {
  role: AiModelRole;
  /** The org the call serves; logged with usage. */
  organizationId?: string;
  /** #1177: served only when the tier admits it (`tierEntriesForRole`);
   *  otherwise the role's default serves. #1179: when absent,
   *  `generateText`/`generateObject` load the org's saved choice; `stream`
   *  stays synchronous, so its caller loads and passes it. A caller making
   *  several calls for one run loads it once and passes it to each, `null`
   *  meaning "follows the default", so the run reads the database once and
   *  serves one model throughout. Never reaches the model SDK. */
  selection?: AiSelection | null;
}

/** Settings the AI service owns; a call site can't pass them. */
type Managed = "model" | "maxRetries" | "timeout" | "providerOptions";

/** Absent counts log as null, never 0. */
const count = (n: number | undefined): number | null => n ?? null;

/** What each step reports beyond the SDK's usage totals. */
type StepMetadata = { providerMetadata?: ProviderMetadata };

type AnthropicCacheCreation = {
  ephemeral_5m_input_tokens?: number;
  ephemeral_1h_input_tokens?: number;
};

/** Cache writes by TTL, summed over steps (#1226). Anthropic (direct or on
 *  Vertex) reports them in the raw usage its provider passes through, and
 *  Bedrock as `cacheDetails` (#1176); null when no step does. */
function cacheWritesByTtl(steps: ReadonlyArray<StepMetadata>) {
  let m5: number | null = null;
  let h1: number | null = null;
  const add = (ttl: string | undefined, tokens: unknown) => {
    if (typeof tokens !== "number") return;
    if (ttl === "5m") m5 = (m5 ?? 0) + tokens;
    if (ttl === "1h") h1 = (h1 ?? 0) + tokens;
  };
  for (const step of steps) {
    const usage = step.providerMetadata?.anthropic?.usage as
      | { cache_creation?: AnthropicCacheCreation }
      | undefined;
    const created = usage?.cache_creation;
    add("5m", created?.ephemeral_5m_input_tokens);
    add("1h", created?.ephemeral_1h_input_tokens);
    const bedrock = step.providerMetadata?.bedrock?.usage as
      | { cacheDetails?: Array<{ inputTokens?: number; ttl?: string }> }
      | undefined;
    for (const detail of bedrock?.cacheDetails ?? []) {
      add(detail.ttl, detail.inputTokens);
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

/** Adds two counts, keeping "not reported" when neither side reported one. */
const plus = (a: number | undefined, b: number | undefined) =>
  a === undefined && b === undefined ? undefined : (a ?? 0) + (b ?? 0);

/**
 * The usage of the steps that finished, summed. A stream that ends without its
 * closing `finish` part (an abort: a cancelled turn, #1244, or a timeout)
 * reports a null `totalUsage`, though each finished step was billed; the step
 * in flight when it stopped reported nothing and can't be counted.
 */
export function sumStepUsage(
  steps: ReadonlyArray<{ usage?: LanguageModelUsage }>
): LanguageModelUsage {
  let total: Record<string, unknown> = {};
  for (const { usage } of steps) {
    if (!usage) continue;
    const t = total as Partial<LanguageModelUsage>;
    total = {
      inputTokens: plus(t.inputTokens, usage.inputTokens),
      outputTokens: plus(t.outputTokens, usage.outputTokens),
      totalTokens: plus(t.totalTokens, usage.totalTokens),
      inputTokenDetails: {
        noCacheTokens: plus(
          t.inputTokenDetails?.noCacheTokens,
          usage.inputTokenDetails?.noCacheTokens
        ),
        cacheReadTokens: plus(
          t.inputTokenDetails?.cacheReadTokens,
          usage.inputTokenDetails?.cacheReadTokens
        ),
        cacheWriteTokens: plus(
          t.inputTokenDetails?.cacheWriteTokens,
          usage.inputTokenDetails?.cacheWriteTokens
        ),
      },
      outputTokenDetails: {
        textTokens: plus(
          t.outputTokenDetails?.textTokens,
          usage.outputTokenDetails?.textTokens
        ),
        reasoningTokens: plus(
          t.outputTokenDetails?.reasoningTokens,
          usage.outputTokenDetails?.reasoningTokens
        ),
      },
    };
  }
  return total as unknown as LanguageModelUsage;
}

function logUsage(
  attribution: AiAttribution,
  organizationId: string | undefined,
  usage: LanguageModelUsage | undefined,
  started: number,
  stepResults: ReadonlyArray<StepMetadata>,
  steps?: number,
  aborted = false
): void {
  aiLogger.info(
    {
      event: "ai.usage",
      ...attribution,
      // #1181: which org credential paid; null on the platform's account.
      credentialId: attribution.credentialId ?? null,
      organizationId: organizationId ?? null,
      ...usageFields(usage, stepResults),
      durationMs: Date.now() - started,
      ...(steps !== undefined ? { steps } : {}),
      aborted,
    },
    aborted ? "AI model call aborted" : "AI model call completed"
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

/** A connection's cache marker for a TTL (non-null: a null marker means
 *  the call has no cache plan at all). */
type Marker = (ttl: CacheTtl) => ProviderOptions;

/** `providerOptions` with the marker merged in per provider key, everything
 *  else kept. */
function withCacheControl(
  options: ProviderOptions | undefined,
  marker: Marker,
  ttl: CacheTtl
): ProviderOptions {
  const merged: ProviderOptions = { ...options };
  for (const [provider, value] of Object.entries(marker(ttl))) {
    merged[provider] = { ...options?.[provider], ...value };
  }
  return merged;
}

type SystemPrompt = string | SystemModelMessage | SystemModelMessage[];

/** The system prompt as messages, the first marked. */
function markSystem(
  system: SystemPrompt,
  marker: Marker,
  ttl: CacheTtl
): SystemModelMessage[] {
  const messages: SystemModelMessage[] =
    typeof system === "string"
      ? [{ role: "system", content: system }]
      : Array.isArray(system)
        ? system
        : [system];
  return messages.map((m, i) =>
    i === 0
      ? {
          ...m,
          providerOptions: withCacheControl(m.providerOptions, marker, ttl),
        }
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
  settledMessages: number | undefined,
  cacheMarker: (ttl: CacheTtl) => ProviderOptions | null
): { call: T; providerOptions: ProviderOptions | undefined } {
  const cache = roleCache(role);
  if (!cache || cacheMarker(cache.prefixTtl) === null) {
    return { call, providerOptions };
  }
  const marker: Marker = (ttl) => cacheMarker(ttl) ?? {};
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
    marked.system = markSystem(call.system, marker, cache.prefixTtl);
  }
  if (plan.tool !== null && call.tools) {
    const tool = call.tools[plan.tool];
    marked.tools = {
      ...call.tools,
      [plan.tool]: {
        ...tool,
        providerOptions: withCacheControl(
          tool.providerOptions,
          marker,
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
              marker,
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
      marker,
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
  marker: Marker,
  prefixTtl: CacheTtl,
  conversationTtl: CacheTtl
): PrepareStep {
  return async (options) => {
    const result = (await prepare?.(options)) ?? undefined;
    let step: PrepareStepResult = { ...result };
    if (plan.system && result?.system !== undefined) {
      step = {
        ...step,
        system: markSystem(result.system, marker, prefixTtl),
      };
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
                    marker,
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
      // The connection type, like ai.usage (#1176).
      provider: attribution.provider,
      account: attribution.account,
      credentialId: attribution.credentialId ?? null,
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
/** Selections already warned as not entitled (#1177), bounded. */
const WARNED_SELECTIONS_MAX = 1_000;
const warnedSelections = new Set<string>();

export class AiService {
  /** The model and call settings serving a role: the selection when the
   *  tier admits it, else the role's default (#1177). Never refuses: a
   *  selection the tier doesn't allow falls back, whatever the caller sent. */
  static resolveModel(ctx: AiCallContext): ResolvedModel {
    if (ctx.selection && isOrgSelection(ctx.selection)) {
      return AiService.resolveOrgModel(ctx, ctx.selection);
    }
    const settings = AI_ROLE_SETTINGS[ctx.role];
    const entry = AiService.servingEntry(ctx);
    const connection = entryConnection(entry);
    const mapper = ProviderRegistry.mapper(connection.type);
    const model =
      testModels.get(ctx.role) ?? ProviderRegistry.languageModel(entry);
    const reasoning = settings.reasoning
      ? mapper.reasoning(settings.reasoning, entry)
      : null;
    return {
      model,
      callSettings: {
        ...(settings.timeout !== undefined
          ? { timeout: settings.timeout }
          : {}),
        maxRetries: settings.maxRetries,
        ...(reasoning ? { providerOptions: reasoning } : {}),
      },
      attribution: {
        role: ctx.role,
        modelId: entry.id,
        displayName: entry.displayName,
        provider: connection.type,
        account: "platform",
      },
      cacheMarker: (ttl) => mapper.cacheMarker(ttl, entry),
    };
  }

  /** A role on the org's own account (#1181): served by the org's client,
   *  or refused with `org_credential_unavailable`. Never the platform's. */
  private static resolveOrgModel(
    ctx: AiCallContext,
    selection: AiOrgSelection
  ): ResolvedModel {
    const settings = AI_ROLE_SETTINGS[ctx.role];
    const credential = selection.credential;
    const { entry, fallback, failClosed, accountProblem } = servingForSelection(
      ctx.role,
      { modelId: selection.modelId, account: "org" },
      {},
      Date.now(),
      getAiConfig(),
      {
        byoPolicy: selection.byoPolicy,
        byoEntitled: selection.byoEntitled,
        credential: credential
          ? {
              id: credential.id,
              provider: credential.provider,
              status: credential.status,
            }
          : selection.unreadableCredential
            ? {
                ...selection.unreadableCredential,
                status: "rejected",
                rejectedReason: "undecryptable",
              }
            : null,
      }
    );
    if (failClosed || !credential) {
      aiLogger.warn(
        {
          event: "ai.org_credential_unavailable",
          role: ctx.role,
          organizationId: ctx.organizationId ?? null,
          modelId: selection.modelId,
          credentialId:
            credential?.id ?? selection.unreadableCredential?.id ?? null,
          accountProblem: accountProblem ?? "missing",
        },
        "The org's own AI provider account can't serve this role"
      );
      // A key the provider already rejected reads as that refusal, naming
      // the provider and why; it is never marked again from here.
      if (accountProblem === "rejected" && credential) {
        throw new AiCallError(ctx.role, "org_credential_rejected", undefined, {
          provider: credential.provider,
          reason: credential.rejectedReason ?? "invalid_key",
        });
      }
      throw new AiCallError(
        ctx.role,
        "org_credential_unavailable",
        undefined,
        undefined,
        accountProblem ?? "missing"
      );
    }
    if (fallback) {
      aiLogger.warn(
        {
          event: "ai.selection_not_entitled",
          role: ctx.role,
          organizationId: ctx.organizationId ?? null,
          modelId: selection.modelId,
          reason: fallback,
        },
        "The org's chosen model is retired; serving the default on its account"
      );
    }
    const connection = entryConnection(entry);
    const mapper = ProviderRegistry.mapper(connection.type);
    const { status: _status, ...loaded } = credential;
    const model =
      testModels.get(ctx.role) ?? OrgClientCache.languageModel(entry, loaded);
    const reasoning = settings.reasoning
      ? mapper.reasoning(settings.reasoning, entry)
      : null;
    return {
      model,
      callSettings: {
        ...(settings.timeout !== undefined
          ? { timeout: settings.timeout }
          : {}),
        maxRetries: settings.maxRetries,
        ...(reasoning ? { providerOptions: reasoning } : {}),
      },
      attribution: {
        role: ctx.role,
        modelId: entry.id,
        displayName: entry.displayName,
        provider: connection.type,
        account: "org",
        accountName: credential.name,
        credentialId: credential.id,
      },
      cacheMarker: (ttl) => mapper.cacheMarker(ttl, entry),
      org: { organizationId: ctx.organizationId, credential: loaded },
    };
  }

  /** The catalog entry serving `ctx`: `servingForSelection` decides
   *  (#1179); this adds the warning when a saved choice falls back. */
  private static servingEntry(ctx: AiCallContext): AiCatalogEntry {
    // `null` (a run that follows the default) serves like no selection.
    // Only a platform selection reaches here.
    const selection = (ctx.selection ?? undefined) as
      | AiPlatformSelection
      | undefined;
    const { entry, fallback } = servingForSelection(
      ctx.role,
      selection,
      selection?.allowedModels ?? {}
    );
    if (!selection || !fallback) return entry;
    // An org keeps its saved choice after a downgrade, so this repeats on
    // every call until it changes the choice: warn once per org, role and
    // model per process (bounded), debug after that.
    const key = `${ctx.organizationId ?? ""}:${ctx.role}:${selection.modelId}`;
    const level = warnedSelections.has(key) ? "debug" : "warn";
    if (level === "warn") {
      if (warnedSelections.size >= WARNED_SELECTIONS_MAX)
        warnedSelections.clear();
      warnedSelections.add(key);
    }
    aiLogger[level](
      {
        event: "ai.selection_not_entitled",
        role: ctx.role,
        organizationId: ctx.organizationId ?? null,
        modelId: selection.modelId,
        reason: fallback,
      },
      "Selected model isn't available to the org; serving the default"
    );
    return entry;
  }

  /** Classify any caught model error. Idempotent on an AiCallError. Pass
   *  the call's attribution so a failure on the org's own account (#1181)
   *  reads as that account's, e.g. a stream's error. */
  static toAiCallError(
    role: AiModelRole,
    err: unknown,
    attribution?: AiAttribution
  ): AiCallError {
    if (err instanceof AiCallError) return err;
    if (attribution?.account === "org") {
      const reason = orgRejection(err);
      if (reason) {
        return new AiCallError(
          role,
          "org_credential_rejected",
          { cause: err },
          { provider: attribution.provider, reason }
        );
      }
    }
    return new AiCallError(role, classify(err), { cause: err });
  }

  /** As toAiCallError, but a failure after the caller aborted its own signal
   *  is `cancelled`, not a timeout. On the org's account, a refused key
   *  marks the credential rejected (best-effort, #1181). */
  private static failure(
    role: AiModelRole,
    err: unknown,
    callerSignal: AbortSignal | undefined,
    resolved?: Pick<ResolvedModel, "attribution" | "org">
  ): AiCallError {
    if (callerSignal?.aborted && !(err instanceof AiCallError)) {
      return new AiCallError(role, "cancelled", { cause: err });
    }
    const error = AiService.toAiCallError(role, err, resolved?.attribution);
    const org = resolved?.org;
    if (
      org?.organizationId &&
      error.kind === "org_credential_rejected" &&
      error.rejection?.reason === "invalid_key"
    ) {
      AiModelSelectionService.markCredentialRejected(
        org.organizationId,
        org.credential,
        "invalid_key"
      );
    }
    return error;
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
      onAbort,
      onStepFinish,
      settledMessages,
      selection,
      ...callArgs
    } = args;
    const resolved = AiService.resolveModel({
      role,
      organizationId,
      selection,
    });
    const { model, callSettings, attribution, cacheMarker } = resolved;
    const cached = applyCachePlan(
      role,
      callArgs,
      callSettings.providerOptions,
      settledMessages,
      cacheMarker
    );
    const rest = cached.call;
    const started = Date.now();
    // One ai.usage line per call. A call that ends normally logs from
    // onFinish. An aborted one (a cancelled turn, #1244) logs the steps that
    // had finished, from the abort itself: the portal aborts with a plain
    // string reason, which the SDK doesn't recognise as an abort, so the
    // stream just throws and neither onFinish nor onAbort runs. The step in
    // flight reported no usage and can't be counted.
    let usageLogged = false;
    const finished: Array<{ usage?: LanguageModelUsage } & StepMetadata> = [];
    const logOnce = (
      usage: LanguageModelUsage,
      steps: ReadonlyArray<StepMetadata>,
      aborted: boolean
    ) => {
      if (usageLogged) return;
      usageLogged = true;
      rest.abortSignal?.removeEventListener("abort", logAborted);
      logUsage(
        attribution,
        organizationId,
        usage,
        started,
        steps,
        steps.length,
        aborted
      );
    };
    const logAborted = () => logOnce(sumStepUsage(finished), finished, true);
    if (rest.abortSignal?.aborted) logAborted();
    else
      rest.abortSignal?.addEventListener("abort", logAborted, { once: true });
    const result = sdkStreamText({
      ...rest,
      model,
      ...callSettings,
      ...(cached.providerOptions
        ? { providerOptions: cached.providerOptions }
        : {}),
      onStepFinish: async (step) => {
        finished.push(step);
        await onStepFinish?.(step);
      },
      onFinish: async (event) => {
        // An abort after a finished step can still reach here, with a null
        // totalUsage; the abort listener has logged it by then.
        logOnce(event.totalUsage, event.steps, false);
        await onFinish?.(event);
      },
      onAbort: async (event) => {
        logOnce(sumStepUsage(event.steps), event.steps, true);
        await onAbort?.(event);
      },
      onError: async (event) => {
        // A failed call logs its error, not usage: an abort that lands
        // after it (a cancel racing the failure) mustn't log it as aborted.
        rest.abortSignal?.removeEventListener("abort", logAborted);
        logError(
          attribution,
          organizationId,
          AiService.failure(role, event.error, rest.abortSignal, resolved).kind,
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
    const { role, organizationId, abortSignal, selection, ...callArgs } = args;
    const resolved = AiService.resolveModel({
      role,
      organizationId,
      selection: await AiModelSelectionService.orLoad(
        selection,
        organizationId,
        role
      ),
    });
    const { model, callSettings, attribution, cacheMarker } = resolved;
    const { timeout, providerOptions, ...settings } = callSettings;
    const cached = applyCachePlan(
      role,
      callArgs,
      providerOptions,
      undefined,
      cacheMarker
    );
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
      const error = AiService.failure(role, err, abortSignal, resolved);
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
    const resolved = AiService.resolveModel({
      role,
      organizationId,
      selection: await AiModelSelectionService.orLoad(
        args.selection,
        organizationId,
        role
      ),
    });
    const { model, callSettings, attribution } = resolved;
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
      const error = AiService.failure(role, err, abortSignal, resolved);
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
