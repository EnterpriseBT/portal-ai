import type { AiConnectionType } from "@portalai/core/registries";

import type {
  AiAccountOption,
  AiCredentialRoleChoice,
  AiModelOption,
  AiModelRoleView,
  AiProviderAccountView,
} from "../utils/ai-models-view.util";

/** Fixtures for the AI models section's stories and tests (#1178). */
export const SONNET: AiModelOption = {
  modelId: "claude-sonnet-4-6",
  displayName: "Claude Sonnet 4.6",
  retiresOn: null,
  provider: "Anthropic",
  providerId: "anthropic",
};
export const OPUS: AiModelOption = {
  modelId: "claude-opus-4-8",
  displayName: "Claude Opus 4.8",
  retiresOn: null,
  provider: "Anthropic",
  providerId: "anthropic",
};
export const HAIKU: AiModelOption = {
  modelId: "claude-haiku-4-5-20251001",
  displayName: "Claude Haiku 4.5",
  retiresOn: null,
  provider: "Anthropic",
  providerId: "anthropic",
};
export const GPT: AiModelOption = {
  modelId: "gpt-5",
  displayName: "GPT-5",
  retiresOn: null,
  provider: "OpenAI",
  providerId: "openai",
};
/** Offered only on organizations' own accounts (byoOnly, #1181). */
export const OWN_ONLY: AiModelOption = {
  modelId: "claude-own-only",
  displayName: "Claude (own account only)",
  retiresOn: null,
  provider: "Anthropic",
  providerId: "anthropic",
};
export const OLD_SONNET: AiModelOption = {
  modelId: "claude-sonnet-4-5",
  displayName: "Claude Sonnet 4.5",
  retiresOn: "2027-03-01",
  provider: "Anthropic",
  providerId: "anthropic",
};

const role = (
  view: Omit<
    AiModelRoleView,
    | "selectedModelId"
    | "selectedCredentialId"
    | "orgChoices"
    | "effective"
    | "account"
    | "credentialId"
    | "accountName"
    | "fallback"
  > &
    Partial<AiModelRoleView>
): AiModelRoleView => ({
  selectedModelId: null,
  selectedCredentialId: null,
  orgChoices: [],
  effective: view.default,
  account: "platform",
  credentialId: null,
  accountName: "Portals AI",
  fallback: null,
  ...view,
});

/** Every role on its default, on a plan that offers a little more. */
export const DEFAULT_ROLES: AiModelRoleView[] = [
  role({
    role: "agent",
    name: "Portal agent",
    description: "Answers questions and runs tools in portal sessions.",
    sends:
      "Your question, the station's view schemas and the results of the tools it runs.",
    default: SONNET,
    choices: [SONNET, HAIKU],
    excluded: [OPUS],
  }),
  role({
    role: "chart_codegen",
    name: "Chart builder",
    description: "Writes the code behind custom charts.",
    sends: "Your chart request, the view's columns and up to 10 of its rows.",
    default: OPUS,
    choices: [OPUS, SONNET],
    excluded: [],
  }),
  role({
    role: "spreadsheet_interpret",
    name: "Spreadsheet reader",
    description:
      "Reads an uploaded spreadsheet's layout and matches its columns to your fields.",
    sends:
      "Candidate headers with up to 8 sample values each, and your column names.",
    default: HAIKU,
    choices: [HAIKU],
    excluded: [SONNET],
  }),
  role({
    role: "api_field_classifier",
    name: "API field matcher",
    description: "Matches an API connector's fields to your columns.",
    sends:
      "Field names, up to 5 short sample values each, and your column names.",
    default: HAIKU,
    choices: [HAIKU],
    excluded: [],
  }),
  role({
    role: "api_transform_suggester",
    name: "API transform suggester",
    description:
      "Suggests a transform that shapes an API response into records.",
    sends: "A sample API response, with lists cut to 5 items.",
    default: HAIKU,
    choices: [HAIKU],
    excluded: [],
  }),
  role({
    role: "view_filter_suggester",
    name: "View filter suggester",
    description: "Turns a description of the rows you want into a view filter.",
    sends:
      "Your description, the view's column names and types. No row values.",
    default: HAIKU,
    choices: [HAIKU, SONNET],
    excluded: [],
  }),
];

const withRole = (
  roles: AiModelRoleView[],
  name: AiModelRoleView["role"],
  patch: Partial<AiModelRoleView>
) => roles.map((r) => (r.role === name ? { ...r, ...patch } : r));

/** Saved choices on two roles, one retiring. */
export const MIXED_ROLES = withRole(
  withRole(DEFAULT_ROLES, "agent", {
    selectedModelId: HAIKU.modelId,
    effective: HAIKU,
  }),
  "view_filter_suggester",
  {
    choices: [HAIKU, SONNET, OLD_SONNET],
    selectedModelId: OLD_SONNET.modelId,
    effective: OLD_SONNET,
  }
);

/** One role per fallback reason. */
export const FALLBACK_ROLES = withRole(
  withRole(
    withRole(DEFAULT_ROLES, "agent", {
      selectedModelId: OPUS.modelId,
      fallback: "not_in_plan",
    }),
    "chart_codegen",
    { selectedModelId: OLD_SONNET.modelId, fallback: "retired" }
  ),
  "view_filter_suggester",
  { selectedModelId: "gpt-oss-120b", fallback: "not_in_install" }
);

/** An install offering a second provider for the agent. */
export const MULTI_PROVIDER_ROLES = withRole(DEFAULT_ROLES, "agent", {
  choices: [SONNET, HAIKU, GPT],
});

export const ACCOUNTS: AiProviderAccountView[] = [
  {
    id: "cred-1",
    name: "Acme Anthropic key",
    providerId: "anthropic",
    provider: "Anthropic",
    maskedKey: "sk-ant-…4f2a",
    status: "active",
    usedBy: ["Portal agent", "Chart builder"],
  },
  {
    id: "cred-2",
    name: "Acme OpenAI key",
    providerId: "openai",
    provider: "OpenAI",
    maskedKey: "sk-…9c1e",
    status: "active",
    usedBy: [],
  },
];

export const REJECTED_ACCOUNTS: AiProviderAccountView[] = [
  {
    ...ACCOUNTS[0],
    status: "rejected",
    rejectedReason:
      "The provider didn't accept this key. Check that it's correct and still active.",
  },
  ACCOUNTS[1],
];

export const USE_FOR_ROLES: AiCredentialRoleChoice[] = [
  { role: "agent", name: "Portal agent", checked: true },
  { role: "chart_codegen", name: "Chart builder", checked: true },
  { role: "spreadsheet_interpret", name: "Spreadsheet reader", checked: true },
  {
    role: "view_filter_suggester",
    name: "View filter suggester",
    checked: true,
  },
];

/** The providers an install can route an org's own key to. */
export const AI_PROVIDERS: { id: AiConnectionType; name: string }[] = [
  { id: "anthropic", name: "Anthropic" },
  { id: "openai", name: "OpenAI" },
  { id: "bedrock", name: "Amazon Bedrock" },
  { id: "azure", name: "Azure OpenAI" },
  { id: "vertex", name: "Google Vertex AI" },
];

/** The org's accounts, as the section matches them to roles (#1181). */
export const ACCOUNT_OPTIONS: AiAccountOption[] = [
  { id: "cred-1", name: "Acme Anthropic key", providerId: "anthropic" },
  { id: "cred-2", name: "Acme OpenAI key", providerId: "openai" },
];

/** Every role can run Anthropic models on the org's account, and the agent
 *  GPT-5 too; the agent runs on "Acme Anthropic key" (#1181). */
export const ORG_ROLES: AiModelRoleView[] = withRole(
  DEFAULT_ROLES.map((r) => ({
    ...r,
    orgChoices: [r.default, ...r.choices, ...r.excluded].filter(
      (o, i, all) => all.findIndex((x) => x.modelId === o.modelId) === i
    ),
  })),
  "agent",
  {
    selectedModelId: SONNET.modelId,
    selectedCredentialId: "cred-1",
    account: "org",
    credentialId: "cred-1",
    accountName: "Acme Anthropic key",
    orgChoices: [SONNET, HAIKU, OPUS, OWN_ONLY, GPT],
  }
);

/** The agent's account was rejected: AI is paused for it (#1181). */
export const PAUSED_ROLES: AiModelRoleView[] = withRole(ORG_ROLES, "agent", {
  fallback: "credential_unavailable",
  accountProblem: "rejected",
});

/** The plan no longer includes own accounts: the agent is paused on one,
 *  and the plan offers no org models (#1181). */
export const PLAN_PAUSED_ROLES: AiModelRoleView[] = withRole(
  PAUSED_ROLES,
  "agent",
  { accountProblem: "not_entitled", orgChoices: [] }
);
