/**
 * AI model roles: install config (#1172).
 *
 * Every model call names a role (`@portalai/core/registries` → AI_MODEL_ROLES).
 * This module holds what an install decides about each role: its default model
 * (a catalog id), its reasoning setting, its timeout and its retries. An
 * operator overrides a role's model with `AI_MODEL_<ROLE>`, naming a catalog
 * entry. The catalog itself, its connections and the boot check over all of
 * it live in `ai-catalog.config.ts` (#1176).
 *
 * A role's `cache` asks the provider to cache its stable prompt prefix
 * (#1226); `AI_PROMPT_CACHING=off` turns that off for the whole install.
 */

import type { AiModelRole } from "@portalai/core/registries";

import { environment } from "../environment.js";

/** Provider-neutral reasoning depth; the AI service maps it per provider. */
export type AiReasoning = "low" | "medium" | "high" | "max";

/** The AI SDK's timeout: total ms, or per-step / per-chunk limits. */
export type AiTimeout =
  | number
  | { totalMs?: number; stepMs?: number; chunkMs?: number };

/**
 * How long the provider keeps a cached prompt prefix. A longer TTL must come
 * first in the prompt, so the conversation's can't outlive the prefix's.
 */
export type AiCacheSettings =
  | { prefixTtl: "1h"; conversationTtl?: "5m" | "1h" }
  | { prefixTtl: "5m"; conversationTtl?: "5m" };

export interface AiRoleSettings {
  defaultModelId: string;
  reasoning?: AiReasoning;
  /** Absent: the call has no time limit of its own. */
  timeout?: AiTimeout;
  maxRetries: number;
  /**
   * Absent: nothing is cached. `prefixTtl` covers the tools and the first
   * system message. `conversationTtl` (absent: no history marker and no
   * automatic caching) covers the settled history and the growing tail.
   */
  cache?: AiCacheSettings;
}

const SETUP_TIMEOUT_MS = 30_000;

export const AI_ROLE_SETTINGS: Record<AiModelRole, AiRoleSettings> = {
  // The agent turn caps (#498) were sized from Sonnet 4.6's cost. Changing
  // this role's model in prod means re-running docs/TIER_PRICING_MODEL.md §7.
  // No timeout: the AI SDK's step and chunk timers keep running while the
  // step's tools execute, so they would end a turn in the middle of a slow
  // tool (visualize_d3, a webhook). Each tool bounds its own work instead.
  // Cache (#1226): turn gaps run from seconds to hours, so the stable tools +
  // system prefix keeps for an hour and the per-turn tail for 5 minutes.
  // Changing it also means re-running §7.
  agent: {
    defaultModelId: "claude-sonnet-4-6",
    maxRetries: 3,
    cache: { prefixTtl: "1h", conversationTtl: "5m" },
  },
  // VISUALIZE_D3_UNITS_PER_CALL (tools/visualize-d3.tool.ts) was sized from
  // Opus 4.8's cost (#499). Changing this role's model in prod means
  // re-running docs/TIER_PRICING_MODEL.md §7.
  chart_codegen: {
    defaultModelId: "claude-opus-4-8",
    reasoning: "high",
    timeout: 180_000,
    maxRetries: 2,
    // The system prompt is the same for every org, so chart requests from
    // any of them keep it warm.
    cache: { prefixTtl: "5m" },
  },
  spreadsheet_interpret: {
    defaultModelId: "claude-haiku-4-5-20251001",
    timeout: SETUP_TIMEOUT_MS,
    maxRetries: 2,
  },
  api_field_classifier: {
    defaultModelId: "claude-haiku-4-5-20251001",
    timeout: SETUP_TIMEOUT_MS,
    maxRetries: 2,
  },
  api_transform_suggester: {
    defaultModelId: "claude-haiku-4-5-20251001",
    timeout: SETUP_TIMEOUT_MS,
    maxRetries: 2,
  },
  view_filter_suggester: {
    defaultModelId: "claude-haiku-4-5-20251001",
    timeout: SETUP_TIMEOUT_MS,
    maxRetries: 2,
  },
};

export const AI_ROLE_ENV_VARS = {
  agent: "AI_MODEL_AGENT",
  chart_codegen: "AI_MODEL_CHART_CODEGEN",
  spreadsheet_interpret: "AI_MODEL_SPREADSHEET_INTERPRET",
  api_field_classifier: "AI_MODEL_API_FIELD_CLASSIFIER",
  api_transform_suggester: "AI_MODEL_API_TRANSFORM_SUGGESTER",
  view_filter_suggester: "AI_MODEL_VIEW_FILTER_SUGGESTER",
} as const satisfies Record<AiModelRole, string>;

export const AI_PROMPT_CACHING_ENV_VAR = "AI_PROMPT_CACHING";

export type AiModelEnv = Pick<
  typeof environment,
  (typeof AI_ROLE_ENV_VARS)[AiModelRole] | typeof AI_PROMPT_CACHING_ENV_VAR
>;

/** Thrown by the boot guard (`resolveAiConfig`) on an invalid AI config. */
export class AiModelConfigError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "AiModelConfigError";
  }
}

/**
 * A raw `AI_PROMPT_CACHING` value → whether roles may cache. Unset or "on" ⇒
 * true, "off" ⇒ false (trimmed, case-sensitive); anything else throws.
 */
export function parsePromptCaching(raw: string | undefined): boolean {
  if (raw === undefined) return true;
  const value = raw.trim();
  if (value === "on") return true;
  if (value === "off") return false;
  throw new AiModelConfigError(
    `${AI_PROMPT_CACHING_ENV_VAR} is "${raw}". Expected "on" or "off", or unset it to keep caching on.`
  );
}

/** The cache settings a role runs with: its own, or none when the install
 *  turned caching off. */
export function roleCache(
  role: AiModelRole,
  env: AiModelEnv = environment
): AiCacheSettings | undefined {
  return parsePromptCaching(env[AI_PROMPT_CACHING_ENV_VAR])
    ? AI_ROLE_SETTINGS[role].cache
    : undefined;
}
