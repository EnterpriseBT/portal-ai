import { z } from "zod";

/**
 * AI model roles (#1172): one per AI feature, so each feature's model can be
 * chosen on its own (by the install operator today; per org in #1179).
 *
 * The ids, names and descriptions live here because the web renders them
 * (Settings → AI models and the output labels, #1180). Each role's default
 * model and call settings are install config and stay in the API
 * (`apps/api/src/config/ai-models.config.ts`).
 */

/**
 * The models the platform ships (#1253): the API's default catalog
 * (`DEFAULT_CATALOG`) is built from these, the tier catalog lists them, and
 * `portalops` warns on an `--allowed-models` id outside them. Connections,
 * capabilities and role defaults stay API install config; an install's own
 * catalog (`AI_MODEL_CATALOG`) may add more ids.
 */
export interface BuiltinAiModel {
  id: string;
  displayName: string;
  /** Supports adaptive thinking; a reasoning role on it runs without. */
  reasoning: boolean;
}

export const BUILTIN_AI_MODELS: readonly BuiltinAiModel[] = [
  {
    id: "claude-sonnet-4-6",
    displayName: "Claude Sonnet 4.6",
    reasoning: true,
  },
  { id: "claude-opus-4-8", displayName: "Claude Opus 4.8", reasoning: true },
  {
    id: "claude-haiku-4-5-20251001",
    displayName: "Claude Haiku 4.5",
    reasoning: false,
  },
];

export const BUILTIN_AI_MODEL_IDS: readonly string[] = BUILTIN_AI_MODELS.map(
  (m) => m.id
);

export const AI_MODEL_ROLES = [
  "agent",
  "chart_codegen",
  "spreadsheet_interpret",
  "api_field_classifier",
  "api_transform_suggester",
  "view_filter_suggester",
] as const;

export type AiModelRole = (typeof AI_MODEL_ROLES)[number];

export const AiModelRoleSchema = z.enum(AI_MODEL_ROLES);

export interface AiModelRoleInfo {
  /** Short user-facing name. Names no model or vendor. */
  name: string;
  /** One sentence on where the role is used. */
  description: string;
}

export const AI_MODEL_ROLE_INFO: Record<AiModelRole, AiModelRoleInfo> = {
  agent: {
    name: "Portal agent",
    description: "Answers questions and runs tools in portal sessions.",
  },
  chart_codegen: {
    name: "Chart builder",
    description: "Writes the code behind custom charts.",
  },
  spreadsheet_interpret: {
    name: "Spreadsheet reader",
    description:
      "Reads an uploaded spreadsheet's layout and matches its columns to your fields.",
  },
  api_field_classifier: {
    name: "API field matcher",
    description: "Matches an API connector's fields to your columns.",
  },
  api_transform_suggester: {
    name: "API transform suggester",
    description:
      "Suggests a transform that shapes an API response into records.",
  },
  view_filter_suggester: {
    name: "View filter suggester",
    description: "Turns a description of the rows you want into a view filter.",
  },
};

/**
 * The kinds of connection an install's model catalog can serve a model
 * through (#1176). An install declares named connections of these types
 * (`AI_CONNECTIONS`); each catalog entry names one.
 */
export const AI_CONNECTION_TYPES = [
  "anthropic",
  "bedrock",
  "azure",
  "vertex",
  "openai",
  "openai-compatible",
] as const;

export type AiConnectionType = (typeof AI_CONNECTION_TYPES)[number];

/** Whose account paid for a call. `org` arrives with #1181. */
export const AiAccountSchema = z.enum(["platform"]);
export type AiAccount = z.infer<typeof AiAccountSchema>;

/** Which model served a call, returned by every AI service wrapper. */
export interface AiAttribution {
  role: AiModelRole;
  /** The catalog entry's id. */
  modelId: string;
  /** The catalog entry's name for people, e.g. "Claude Haiku 4.5". */
  displayName: string;
  /** The type of the connection that served the call. */
  provider: AiConnectionType;
  account: AiAccount;
}

/** The part of an {@link AiAttribution} users see: which model produced an
 *  output and whose account it ran on (#1179). Stored on portal messages and
 *  returned with every AI feature's result; a snapshot, so it survives the
 *  catalog changing. `provider` stays in logs. */
export const AiModelAttributionSchema = z.object({
  modelId: z.string().min(1),
  displayName: z.string().min(1),
  account: AiAccountSchema,
});
export type AiModelAttribution = z.infer<typeof AiModelAttributionSchema>;

export function toModelAttribution(a: AiAttribution): AiModelAttribution {
  return {
    modelId: a.modelId,
    displayName: a.displayName,
    account: a.account,
  };
}
