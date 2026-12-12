/**
 * The install's model catalog (#1176).
 *
 * An install declares named **connections** (`AI_CONNECTIONS`): where a
 * provider is reached and how it authenticates. It also declares a **catalog**
 * (`AI_MODEL_CATALOG`): each entry is one pinned model on one connection, the
 * roles it may serve and the capabilities the operator vouches for. Tier
 * entitlements (#1177) and the org's saved choice (#1179) refer to catalog
 * ids, so an id names one model for good: a new version is a new entry, and
 * an old one retires through `deprecated`.
 *
 * A connection never holds a secret. It names the env var that does
 * (`apiKeyEnv`), or uses the platform's ambient identity (the AWS credential
 * chain for Bedrock, Application Default Credentials for Vertex).
 *
 * Unset, empty or `none` means today's config: the implicit `anthropic`
 * connection (`ANTHROPIC_API_KEY`, `ANTHROPIC_BASE_URL`) and three Claude
 * entries. `resolveAiConfig` is pure and collects every problem, so boot
 * refuses once with the whole list (`index.ts`, `AI_MODEL_CONFIG_INVALID`).
 */

import { z } from "zod";

import type {
  AiModelFallbackReason,
  AiOrgAccountProblem,
} from "@portalai/core/contracts";
import type { AllowedModels } from "@portalai/core/models";
import {
  AI_CONNECTION_TYPES,
  AI_MODEL_ROLES,
  BUILTIN_AI_MODELS,
  type AiConnectionType,
  type AiModelRole,
} from "@portalai/core/registries";

import { createLogger } from "../utils/logger.util.js";

import {
  AI_PROMPT_CACHING_ENV_VAR,
  AI_ROLE_ENV_VARS,
  AI_ROLE_SETTINGS,
  AiModelConfigError,
  parsePromptCaching,
} from "./ai-models.config.js";

// ─── Schemas ────────────────────────────────────────────────────────────────

const Id = z
  .string()
  .regex(
    /^[a-z0-9][a-z0-9._-]{0,63}$/,
    "must be lower-case letters, digits, '.', '_' or '-' (at most 64)"
  );
const EnvName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/, "must be an environment variable name");

export const AiConnectionSchema = z.discriminatedUnion("type", [
  z
    .object({
      id: Id,
      type: z.literal("anthropic"),
      apiKeyEnv: EnvName.default("ANTHROPIC_API_KEY"),
      baseURL: z.url().optional(),
    })
    .strict(),
  z
    .object({
      id: Id,
      type: z.literal("bedrock"),
      region: z.string().min(1),
      accessKeyIdEnv: EnvName.optional(),
      secretAccessKeyEnv: EnvName.optional(),
      sessionTokenEnv: EnvName.optional(),
    })
    .strict(),
  z
    .object({
      id: Id,
      type: z.literal("azure"),
      resourceName: z.string().min(1).optional(),
      baseURL: z.url().optional(),
      apiKeyEnv: EnvName,
      apiVersion: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      id: Id,
      type: z.literal("vertex"),
      project: z.string().min(1),
      location: z.string().min(1),
      credentialsJsonEnv: EnvName.optional(),
    })
    .strict(),
  z
    .object({
      id: Id,
      type: z.literal("openai"),
      apiKeyEnv: EnvName,
      baseURL: z.url().optional(),
      organization: z.string().min(1).optional(),
    })
    .strict(),
  z
    .object({
      id: Id,
      type: z.literal("openai-compatible"),
      baseURL: z.url(),
      apiKeyEnv: EnvName.optional(),
    })
    .strict(),
]);

export const AiCapabilitiesSchema = z
  .object({
    tools: z.boolean(),
    streaming: z.boolean(),
    structuredOutput: z.enum(["native", "json", "none"]),
    contextTokens: z.number().int().positive(),
    reasoning: z.boolean().default(false),
  })
  .strict();

export const AiCatalogEntrySchema = z
  .object({
    id: Id,
    connection: Id,
    /** The provider's model string; for Azure, the deployment name. */
    model: z.string().min(1),
    displayName: z.string().min(1).max(60),
    roles: z.array(z.enum(AI_MODEL_ROLES)).min(1),
    capabilities: AiCapabilitiesSchema,
    byoOnly: z.boolean().default(false),
    deprecated: z.object({ retiresOn: z.iso.date() }).strict().optional(),
  })
  .strict();

export const AiByoPolicySchema = z
  .object({
    enabled: z.boolean(),
    connectionTypes: z.array(z.enum(AI_CONNECTION_TYPES)),
  })
  .strict()
  .refine(
    (p) => !p.enabled || p.connectionTypes.length > 0,
    "an enabled policy names at least one connection type"
  );

export type AiConnection = z.infer<typeof AiConnectionSchema>;
export type AiCatalogEntry = z.infer<typeof AiCatalogEntrySchema>;
export type AiCapabilities = AiCatalogEntry["capabilities"];
export type AiByoPolicy = z.infer<typeof AiByoPolicySchema>;

export interface AiConfig {
  connections: ReadonlyMap<string, AiConnection>;
  /** Every entry as configured, retired ones included. */
  catalog: readonly AiCatalogEntry[];
  /** Each role's default, a catalog id. */
  roleDefaults: Record<AiModelRole, string>;
  byoPolicy: AiByoPolicy;
  promptCaching: boolean;
}

export const AI_CONNECTIONS_ENV_VAR = "AI_CONNECTIONS";
export const AI_MODEL_CATALOG_ENV_VAR = "AI_MODEL_CATALOG";
export const AI_BYO_POLICY_ENV_VAR = "AI_BYO_POLICY";

/** The whole process env: a connection's secret lives in a variable it names. */
export type AiConfigEnv = Readonly<Record<string, string | undefined>>;

// ─── Defaults ───────────────────────────────────────────────────────────────

export const DEFAULT_CONNECTION_ID = "anthropic";

/** The implicit connection: today's Anthropic client settings. */
export function defaultConnection(env: AiConfigEnv): AiConnection {
  const baseURL = env.ANTHROPIC_BASE_URL?.trim();
  return {
    id: DEFAULT_CONNECTION_ID,
    type: "anthropic",
    apiKeyEnv: "ANTHROPIC_API_KEY",
    ...(baseURL ? { baseURL } : {}),
  };
}

const CLAUDE_CAPABILITIES: AiCapabilities = {
  tools: true,
  streaming: true,
  structuredOutput: "native",
  contextTokens: 200_000,
  reasoning: true,
};

const claude = (
  id: string,
  displayName: string,
  reasoning = true
): AiCatalogEntry => ({
  id,
  connection: DEFAULT_CONNECTION_ID,
  model: id,
  displayName,
  roles: [...AI_MODEL_ROLES],
  capabilities: { ...CLAUDE_CAPABILITIES, reasoning },
  byoOnly: false,
});

/** The catalog when none is configured: core's BUILTIN_AI_MODELS (#1253),
 *  every role. Haiku 4.5 has no adaptive thinking, so a reasoning role on it
 *  runs without (and boot names the drop) rather than failing each call. */
export const DEFAULT_CATALOG: readonly AiCatalogEntry[] = BUILTIN_AI_MODELS.map(
  (m) => claude(m.id, m.displayName, m.reasoning)
);

export const DEFAULT_BYO_POLICY: AiByoPolicy = {
  enabled: false,
  connectionTypes: [],
};

// ─── Checks ─────────────────────────────────────────────────────────────────

export const AGENT_MIN_CONTEXT_TOKENS = 65_536;
export const CHART_CODEGEN_MIN_CONTEXT_TOKENS = 16_384;

const tokens = (n: number): string => n.toLocaleString("en-US");

function contextFloor(min: number) {
  return (c: AiCapabilities): string[] =>
    c.contextTokens >= min
      ? []
      : [
          `a context of at least ${tokens(min)} tokens (declares ${tokens(c.contextTokens)})`,
        ];
}

const structuredOutputFloor = (c: AiCapabilities): string[] =>
  c.structuredOutput === "none" ? ["structured output"] : [];

/** What each role needs of a model (the epic's Decision 3,
 *  docs/AI_MODEL_CONTROL.discovery.md). */
export const ROLE_CAPABILITY_FLOOR: Record<
  AiModelRole,
  (c: AiCapabilities) => string[]
> = {
  agent: (c) => [
    ...(c.tools ? [] : ["tool calling"]),
    ...(c.streaming ? [] : ["streaming"]),
    ...contextFloor(AGENT_MIN_CONTEXT_TOKENS)(c),
  ],
  chart_codegen: contextFloor(CHART_CODEGEN_MIN_CONTEXT_TOKENS),
  spreadsheet_interpret: structuredOutputFloor,
  api_field_classifier: structuredOutputFloor,
  api_transform_suggester: structuredOutputFloor,
  view_filter_suggester: structuredOutputFloor,
};

/**
 * Every requirement `entry` misses for `role`; empty when it qualifies. Boot
 * runs it over the whole catalog; #1181's save-time test reuses it.
 */
export function checkCapabilityFloor(
  entry: Pick<AiCatalogEntry, "capabilities">,
  role: AiModelRole
): string[] {
  return ROLE_CAPABILITY_FLOOR[role](entry.capabilities);
}

/** The UTC calendar day of `now`, as YYYY-MM-DD. */
const utcDay = (now: number): string =>
  new Date(now).toISOString().slice(0, 10);

/** Whether `entry` has retired: its `retiresOn` day has begun (UTC). */
export function isRetired(
  entry: Pick<AiCatalogEntry, "deprecated">,
  now: number
): boolean {
  return (
    entry.deprecated !== undefined && utcDay(now) >= entry.deprecated.retiresOn
  );
}

/** OpenAI family names that move to a new snapshot over time. */
const OPENAI_MOVING_ALIASES = new Set([
  "gpt-4o",
  "gpt-4o-mini",
  "gpt-4.1",
  "gpt-4.1-mini",
  "gpt-4.1-nano",
  "gpt-5",
  "gpt-5-mini",
  "gpt-5-nano",
  "o1",
  "o3",
  "o3-mini",
  "o4-mini",
]);

const BEDROCK_PROFILE_PREFIX = /^(us|eu|apac|global)\./;

/**
 * Why `model` looks like a moving alias rather than a pinned version, or
 * null. Only recognisable patterns: an in-cluster name is the operator's
 * responsibility.
 */
export function aliasProblem(
  type: AiConnectionType,
  model: string
): string | null {
  if (/(^|[-:@/._])latest($|[-:@/._])/i.test(model)) {
    return `"${model}" is a moving alias; name an exact version`;
  }
  if (type === "openai" && OPENAI_MOVING_ALIASES.has(model)) {
    return `"${model}" is a moving alias; name a dated snapshot, e.g. gpt-4o-2024-08-06`;
  }
  if (
    type === "bedrock" &&
    model.startsWith("anthropic.") &&
    !BEDROCK_PROFILE_PREFIX.test(model)
  ) {
    return `"${model}" has no inference profile; use the inference profile id, e.g. us.anthropic.claude-sonnet-4-6`;
  }
  return null;
}

// ─── Resolve ────────────────────────────────────────────────────────────────

/** A raw JSON variable: undefined for unset, "" or "none". */
function rawJson(env: AiConfigEnv, variable: string): string | undefined {
  const raw = env[variable]?.trim();
  return raw === undefined || raw === "" || raw === "none" ? undefined : raw;
}

/** `schema` over the variable's JSON, or a problem naming it. */
function parseJsonVar<S extends z.ZodType>(
  env: AiConfigEnv,
  variable: string,
  schema: S,
  problems: string[]
): z.infer<S> | undefined {
  const raw = rawJson(env, variable);
  if (raw === undefined) return undefined;
  let json: unknown;
  try {
    json = JSON.parse(raw);
  } catch {
    problems.push(`${variable} is not valid JSON.`);
    return undefined;
  }
  const parsed = schema.safeParse(json);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const path = issue.path.length > 0 ? issue.path.join(".") : "(root)";
    problems.push(`${variable} is invalid at ${path}: ${issue.message}.`);
    return undefined;
  }
  return parsed.data;
}

/** Variables holding the platform's own secrets, or another vendor's key.
 *  A connection naming one would send it to the AI provider's host as its
 *  credential (#1176, adversarial F1), so boot refuses it. */
export const PLATFORM_SECRET_VARIABLES: ReadonlySet<string> = new Set([
  "DATABASE_URL",
  "MIGRATE_DATABASE_URL",
  "MIGRATE_DATABASE_PASSWORD",
  "REDIS_URL",
  "ENCRYPTION_KEY",
  "ENCRYPTION_KEYS_PREVIOUS",
  "OAUTH_STATE_SECRET",
  "SYSTEM_ID",
  "STRIPE_SECRET_KEY",
  "STRIPE_WEBHOOK_SECRET",
  "GOOGLE_OAUTH_CLIENT_SECRET",
  "MICROSOFT_OAUTH_CLIENT_SECRET",
  "SMTP_PASSWORD",
  "GITHUB_DISPATCH_TOKEN",
  "TAVILY_API_KEY",
  "GEOCODING_API_KEY",
  "GOOGLE_PICKER_API_KEY",
]);
const PLATFORM_SECRET_PREFIXES = ["AUTH0_", "STRIPE_", "SMTP_", "DATABASE_"];

/** Whether `name` holds one of the platform's own secrets. */
export function isPlatformSecretVariable(name: string): boolean {
  return (
    PLATFORM_SECRET_VARIABLES.has(name) ||
    PLATFORM_SECRET_PREFIXES.some((prefix) => name.startsWith(prefix))
  );
}

/** The secret variables an explicit connection names, required ones first. */
function secretProblems(c: AiConnection, env: AiConfigEnv): string[] {
  const unset = (name: string | undefined): boolean =>
    name !== undefined && !env[name]?.trim();
  const problems: string[] = [];
  const need = (name: string | undefined) => {
    if (name !== undefined && isPlatformSecretVariable(name)) {
      problems.push(
        `Connection "${c.id}" names ${name} for its credential, which holds one of the platform's own secrets. Give the provider's credential its own variable.`
      );
      return;
    }
    if (unset(name)) {
      problems.push(
        `Connection "${c.id}" names ${name} for its credential, but ${name} is not set.`
      );
    }
  };
  switch (c.type) {
    case "anthropic":
    case "azure":
    case "openai":
    case "openai-compatible":
      need(c.apiKeyEnv);
      break;
    case "bedrock":
      if (
        (c.accessKeyIdEnv === undefined) !==
        (c.secretAccessKeyEnv === undefined)
      ) {
        problems.push(
          `Connection "${c.id}" must name both accessKeyIdEnv and secretAccessKeyEnv, or neither (to use the AWS credential chain).`
        );
      }
      need(c.accessKeyIdEnv);
      need(c.secretAccessKeyEnv);
      need(c.sessionTokenEnv);
      break;
    case "vertex":
      need(c.credentialsJsonEnv);
      if (c.credentialsJsonEnv && !unset(c.credentialsJsonEnv)) {
        const raw = env[c.credentialsJsonEnv]!;
        let type: unknown;
        try {
          type = (JSON.parse(raw) as { type?: unknown } | null)?.type;
        } catch {
          type = undefined;
        }
        if (typeof type !== "string") {
          problems.push(
            `Connection "${c.id}" names ${c.credentialsJsonEnv} for its credential, but it isn't a Google credentials JSON (a service-account key or an external-account config, with a "type").`
          );
        }
      }
      break;
  }
  if (
    c.type === "azure" &&
    (c.resourceName === undefined) === (c.baseURL === undefined)
  ) {
    problems.push(
      `Connection "${c.id}" must set exactly one of resourceName or baseURL.`
    );
  }
  return problems;
}

function duplicates(ids: readonly string[]): string[] {
  const seen = new Set<string>();
  const dup = new Set<string>();
  for (const id of ids) (seen.has(id) ? dup : seen).add(id);
  return [...dup];
}

/**
 * The install's AI config from its env. Pure: `now` decides retirement.
 * Collects every problem and throws one `AiModelConfigError` listing them
 * all; returns warnings (entries already retired) for the boot log.
 */
export function resolveAiConfig(
  env: AiConfigEnv,
  now: number = Date.now()
): { config: AiConfig; warnings: string[] } {
  const problems: string[] = [];
  const warnings: string[] = [];

  // Connections: the implicit Anthropic one unless an explicit one takes
  // its id. Its secret isn't checked: an install that never calls a model
  // boots without one, as before #1176.
  const before = problems.length;
  const explicit =
    parseJsonVar(
      env,
      AI_CONNECTIONS_ENV_VAR,
      z.array(AiConnectionSchema),
      problems
    ) ?? [];
  // A refused AI_CONNECTIONS is already reported; checking entries against
  // the empty list it leaves would add a false line per entry.
  const connectionsRefused = problems.length > before;
  for (const id of duplicates(explicit.map((c) => c.id))) {
    problems.push(
      `${AI_CONNECTIONS_ENV_VAR} lists connection "${id}" more than once.`
    );
  }
  for (const c of explicit) problems.push(...secretProblems(c, env));
  const connections = new Map<string, AiConnection>();
  if (!explicit.some((c) => c.id === DEFAULT_CONNECTION_ID)) {
    connections.set(DEFAULT_CONNECTION_ID, defaultConnection(env));
  }
  for (const c of explicit) connections.set(c.id, c);

  // Catalog: a configured one replaces the default entirely.
  const beforeCatalog = problems.length;
  const configured = parseJsonVar(
    env,
    AI_MODEL_CATALOG_ENV_VAR,
    z.array(AiCatalogEntrySchema).min(1),
    problems
  );
  // A refused AI_MODEL_CATALOG is already reported; checking role defaults
  // against the built-in catalog it falls back to would add a false
  // "not a known model" line naming the built-in ids (adversarial F4).
  const catalogRefused = problems.length > beforeCatalog;
  const catalog: readonly AiCatalogEntry[] = configured ?? DEFAULT_CATALOG;
  for (const id of duplicates(catalog.map((e) => e.id))) {
    problems.push(
      `${AI_MODEL_CATALOG_ENV_VAR} lists model "${id}" more than once.`
    );
  }
  for (const entry of catalog) {
    const connection = connections.get(entry.connection);
    if (!connection) {
      if (connectionsRefused) continue;
      problems.push(
        `Model "${entry.id}" names connection "${entry.connection}", which ${AI_CONNECTIONS_ENV_VAR} doesn't define.`
      );
      continue;
    }
    if (
      entry.capabilities.structuredOutput === "json" &&
      connection.type !== "openai-compatible"
    ) {
      problems.push(
        `Model "${entry.id}" declares structuredOutput "json", which only an openai-compatible connection supports; use "native" or "none".`
      );
    }
    for (const role of entry.roles) {
      const missing = checkCapabilityFloor(entry, role);
      if (missing.length > 0) {
        problems.push(
          `Model "${entry.id}" can't serve ${role}: it needs ${missing.join(", ")}.`
        );
      }
    }
    const alias = aliasProblem(connection.type, entry.model);
    if (alias) problems.push(`Model "${entry.id}": ${alias}.`);
    if (isRetired(entry, now)) {
      warnings.push(
        `Model "${entry.id}" retired on ${entry.deprecated!.retiresOn}; no role or org can use it.`
      );
    }
  }

  // Role defaults: the override, else the role's built-in default.
  const ids = catalog.map((e) => e.id).join(", ");
  const roleDefaults = {} as Record<AiModelRole, string>;
  for (const role of AI_MODEL_ROLES) {
    const variable = AI_ROLE_ENV_VARS[role];
    const fallback = AI_ROLE_SETTINGS[role].defaultModelId;
    const raw = env[variable];
    let id = fallback;
    if (raw !== undefined) {
      id = raw.trim();
      if (id === "") {
        problems.push(
          `${variable} is set but empty. Unset it to use the default (${fallback}), or set one of: ${ids}.`
        );
        continue;
      }
    }
    roleDefaults[role] = id;
    if (catalogRefused) continue;
    const source =
      raw !== undefined
        ? `${variable} is "${raw}", which`
        : `The ${role} default (${id})`;
    const entry = catalog.find((e) => e.id === id);
    if (!entry) {
      problems.push(`${source} is not a known model. Expected one of: ${ids}.`);
    } else if (!entry.roles.includes(role)) {
      problems.push(`${source} doesn't list ${role} among its roles.`);
    } else if (entry.byoOnly) {
      problems.push(
        `${source} is byoOnly, so it can't serve ${role} on the platform's account.`
      );
    } else if (entry.deprecated) {
      problems.push(`${source} is deprecated; a role default can't be.`);
    }
  }

  const byoPolicy =
    parseJsonVar(env, AI_BYO_POLICY_ENV_VAR, AiByoPolicySchema, problems) ??
    DEFAULT_BYO_POLICY;

  // #1181: an org account runs only catalog models on its own provider's
  // connection, so a type no entry runs on would take keys that can serve
  // nothing (each save fails its test). Refuse it at boot; warn when every
  // model left for a type is on its way out. Skipped when the connections or
  // catalog were refused: the fallback they leave would add false lines.
  if (byoPolicy.enabled && !connectionsRefused && !catalogRefused) {
    for (const type of byoPolicy.connectionTypes) {
      const onType = catalog.filter(
        (e) => connections.get(e.connection)?.type === type
      );
      if (onType.length === 0) {
        problems.push(
          `${AI_BYO_POLICY_ENV_VAR} allows "${type}", but no model in the catalog runs on an ${type} connection, so an organization's ${type} account could run nothing. Add a ${type} connection and catalog entries on it (byoOnly: true offers them only on organizations' own accounts), or remove "${type}" from the policy.`
        );
      } else if (onType.every((e) => e.deprecated || isRetired(e, now))) {
        warnings.push(
          `${AI_BYO_POLICY_ENV_VAR} allows "${type}", but every model on a ${type} connection is deprecated; organizations' ${type} accounts will run nothing once they retire. Add a current model on a ${type} connection.`
        );
      }
    }
  }

  let promptCaching = true;
  try {
    promptCaching = parsePromptCaching(env[AI_PROMPT_CACHING_ENV_VAR]);
  } catch (err) {
    problems.push((err as Error).message);
  }

  if (problems.length > 0) {
    throw new AiModelConfigError(
      `AI model config is invalid:\n- ${problems.join("\n- ")}`
    );
  }
  return {
    config: { connections, catalog, roleDefaults, byoPolicy, promptCaching },
    warnings,
  };
}

// ─── Process config ─────────────────────────────────────────────────────────

let current: AiConfig | undefined;

/** The process's AI config, resolved from `process.env` once. Boot resolves
 *  it first (index.ts), so a bad config never reaches a call. */
export function getAiConfig(): AiConfig {
  return (current ??= resolveAiConfig(process.env).config);
}

/** Boot: resolve the process's AI config (throwing on an invalid one),
 *  keep it for every later call, and return the warnings to log. */
export function initAiConfig(env: AiConfigEnv = process.env): {
  config: AiConfig;
  warnings: string[];
} {
  const resolved = resolveAiConfig(env);
  current = resolved.config;
  return resolved;
}

/** Tests: serve `config` (undefined: resolve from the env again). */
export function setAiConfigForTesting(config: AiConfig | undefined): void {
  current = config;
}

/** The catalog entry serving `role`: its default (#1179 adds the org's
 *  choice). Never retired, since a default can't be deprecated. */
export function roleEntry(
  role: AiModelRole,
  config: AiConfig = getAiConfig()
): AiCatalogEntry {
  const id = config.roleDefaults[role];
  // resolveAiConfig only returns defaults that are in the catalog.
  return config.catalog.find((e) => e.id === id)!;
}

/** The connection serving `entry`. */
export function entryConnection(
  entry: AiCatalogEntry,
  config: AiConfig = getAiConfig()
): AiConnection {
  // resolveAiConfig refuses an entry naming an unknown connection.
  return config.connections.get(entry.connection)!;
}

/** Every entry the platform's account can serve `role` with at `now`:
 *  listed for the role, not byoOnly, not retired. For #1177 and #1179. */
export function entriesForRole(
  role: AiModelRole,
  now: number = Date.now(),
  config: AiConfig = getAiConfig()
): AiCatalogEntry[] {
  return config.catalog.filter(
    (e) => e.roles.includes(role) && !e.byoOnly && !isRetired(e, now)
  );
}

/** Every live entry an org's own `provider` account can serve, `byoOnly`
 *  included, in catalog order (#1181): the save-time key test's choices.
 *  The tier's model list doesn't apply on the org's account. */
export function orgEntriesForProvider(
  provider: AiConnectionType,
  now: number = Date.now(),
  config: AiConfig = getAiConfig()
): AiCatalogEntry[] {
  return config.catalog.filter(
    (e) => entryConnection(e, config).type === provider && !isRetired(e, now)
  );
}

/** The entries an org's own `provider` account can serve `role` with at
 *  `now`, `byoOnly` included, in catalog order (#1181). */
export function orgEntriesForRole(
  role: AiModelRole,
  provider: AiConnectionType,
  now: number = Date.now(),
  config: AiConfig = getAiConfig()
): AiCatalogEntry[] {
  return orgEntriesForProvider(provider, now, config).filter((e) =>
    e.roles.includes(role)
  );
}

const logger = createLogger({ module: "ai-catalog" });

type TierModelWarner = (id: string, role: AiModelRole) => void;

const defaultTierModelWarner: TierModelWarner = (id, role) =>
  logger.warn(
    { modelId: id, role },
    "A tier lists a model this install's catalog doesn't hold; ignoring it"
  );

let warnTierModel: TierModelWarner = defaultTierModelWarner;
const warnedTierModels = new Set<string>();

/** Tests: route the unknown-id warning to `warner` and forget which ids have
 *  warned (undefined: the logger again). */
export function setTierModelWarnerForTesting(
  warner: TierModelWarner | undefined
): void {
  warnTierModel = warner ?? defaultTierModelWarner;
  warnedTierModels.clear();
}

/**
 * The entries a tier lets `role` use on the platform's account at `now`
 * (#1177): the role's default, then each entry the tier lists for the role
 * that {@link entriesForRole} offers, in catalog order. The default is
 * always allowed, so no tier can leave a role without a model.
 *
 * Tier lists are data shared by installs with different catalogs: an id this
 * catalog doesn't hold is skipped with a warning (once per role and id per
 * process),
 * never an error. Retired and byoOnly entries drop out silently, as does an
 * entry listed under a role it doesn't serve.
 */
export function tierEntriesForRole(
  role: AiModelRole,
  allowed: AllowedModels,
  now: number = Date.now(),
  config: AiConfig = getAiConfig()
): AiCatalogEntry[] {
  const listed = new Set(allowed[role] ?? []);
  for (const id of listed) {
    const key = `${role}:${id}`;
    if (warnedTierModels.has(key)) continue;
    if (!config.catalog.some((e) => e.id === id)) {
      warnedTierModels.add(key);
      warnTierModel(id, role);
    }
  }
  const roleDefault = roleEntry(role, config);
  return [
    roleDefault,
    ...entriesForRole(role, now, config).filter(
      (e) => e.id !== roleDefault.id && listed.has(e.id)
    ),
  ];
}

/** What serves a role for a saved choice, and why the choice doesn't, if it
 *  doesn't (#1179). */
export interface SelectionServing {
  entry: AiCatalogEntry;
  /** Null when the choice serves, or when there is no choice. */
  fallback: AiModelFallbackReason | null;
  /** Set on the org's account (#1181) when the role can't run at all: it
   *  never falls back to the platform's account. `entry` is then what would
   *  run once the account is usable. */
  failClosed?: true;
  /** With `failClosed`: why the account can't serve the role. */
  accountProblem?: AiOrgAccountProblem;
}

/** What an org-account choice is checked against (#1181). */
export interface OrgAccountContext {
  byoPolicy: AiByoPolicy;
  /** The plan's `byoModelCredentials`. */
  byoEntitled: boolean;
  /** The credential the choice names; null when it is gone. */
  credential: {
    id: string;
    provider: AiConnectionType;
    status: "active" | "rejected";
    /** Why it's rejected; `undecryptable` when its saved key can't be
     *  read here, which no provider refusal caused. */
    rejectedReason?: string | null;
  } | null;
}

/**
 * The entry serving `role` for an org's saved choice under its tier list
 * (#1179). The choice serves when {@link tierEntriesForRole} admits it;
 * otherwise the role's default serves, with the first reason that applies:
 * `not_in_install` (no such entry, byoOnly, or not offered for the role),
 * then `retired`, then `not_in_plan`. The resolver and the settings GET both
 * use it, so what GET reports is what the next call runs on.
 *
 * On the org's own account (#1181) the tier list doesn't apply and byoOnly
 * entries are allowed; the install's BYO policy, the plan's entitlement, the
 * entry and a live credential are checked in that order, and any failure
 * fails closed (`credential_unavailable`). A retired choice serves the role's
 * default on the same account when that default is the credential's
 * provider, and fails closed otherwise.
 */
export function servingForSelection(
  role: AiModelRole,
  selection: { modelId: string; account?: string } | undefined,
  allowed: AllowedModels,
  now: number = Date.now(),
  config: AiConfig = getAiConfig(),
  org?: OrgAccountContext
): SelectionServing {
  if (!selection) return { entry: roleEntry(role, config), fallback: null };
  if (selection.account === "org") {
    return orgServing(role, selection.modelId, now, config, org);
  }
  const entries = tierEntriesForRole(role, allowed, now, config);
  const chosen = entries.find((e) => e.id === selection.modelId);
  if (chosen) return { entry: chosen, fallback: null };
  // tierEntriesForRole always starts with the role default.
  const entry = entries[0];
  const listed = config.catalog.find((e) => e.id === selection.modelId);
  if (!listed || listed.byoOnly || !listed.roles.includes(role)) {
    return { entry, fallback: "not_in_install" };
  }
  if (isRetired(listed, now)) return { entry, fallback: "retired" };
  return { entry, fallback: "not_in_plan" };
}

function orgServing(
  role: AiModelRole,
  modelId: string,
  now: number,
  config: AiConfig,
  org: OrgAccountContext | undefined
): SelectionServing {
  const roleDefault = roleEntry(role, config);
  const listed = config.catalog.find(
    (e) => e.id === modelId && e.roles.includes(role)
  );
  const closed = (accountProblem: AiOrgAccountProblem): SelectionServing => ({
    entry: listed ?? roleDefault,
    fallback: "credential_unavailable",
    failClosed: true,
    accountProblem,
  });
  const credential = org?.credential;
  if (!org || !org.byoPolicy.enabled) return closed("not_allowed");
  if (!org.byoEntitled) return closed("not_entitled");
  if (!credential) return closed("missing");
  if (!org.byoPolicy.connectionTypes.includes(credential.provider)) {
    return closed("not_allowed");
  }
  if (!listed || entryConnection(listed, config).type !== credential.provider) {
    return closed("model_unavailable");
  }
  if (credential.status !== "active") {
    return closed(
      credential.rejectedReason === "undecryptable" ? "unreadable" : "rejected"
    );
  }
  if (!isRetired(listed, now)) return { entry: listed, fallback: null };
  if (entryConnection(roleDefault, config).type === credential.provider) {
    return { entry: roleDefault, fallback: "retired" };
  }
  return { ...closed("model_unavailable"), entry: roleDefault };
}
