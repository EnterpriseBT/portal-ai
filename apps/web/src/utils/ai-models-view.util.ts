import type {
  AiCredential,
  AiModelChoice,
  AiModelFallbackReason,
  AiOrgAccountProblem,
  AiModelSelection,
  OrganizationAiModelsGetResponsePayload,
} from "@portalai/core/contracts";
import {
  AI_PROVIDER_NAMES,
  type AiAccount,
  type AiConnectionType,
  type AiModelRole,
} from "@portalai/core/registries";
import { IconName } from "@portalai/core/ui";

/**
 * View types for the Settings → AI models section (#1178). They follow
 * `OrganizationAiModelRole` (#1179) and add what its GET doesn't return
 * yet, which #1180 supplies: each model's provider, the models the plan
 * excludes, and what each role sends.
 */
export interface AiModelOption {
  modelId: string;
  displayName: string;
  /** ISO date the install retires the model, or null. */
  retiresOn: string | null;
  /** The provider the model runs through, e.g. "Anthropic". */
  provider: string;
  /** That provider's id, which matches it to the org's accounts (#1181). */
  providerId: AiConnectionType;
}

export interface AiModelRoleView {
  role: AiModelRole;
  name: string;
  description: string;
  /** One line on what the role sends to the model. */
  sends: string;
  default: AiModelOption;
  /** The saved model; null when the role follows its default. */
  selectedModelId: string | null;
  /** The org account the saved choice names; null on the platform's
   *  (#1181). */
  selectedCredentialId: string | null;
  /** The saved model's name, or its id once the catalog no longer lists it
   *  (#1180). Absent when nothing is saved. */
  selectedName?: string | null;
  /** What the role's next call runs on. */
  effective: AiModelOption;
  /** The account the role runs on: the platform's, or one of the org's own
   *  provider accounts (#1181). A save keeps the role's account while the
   *  model stays with its provider. */
  account: AiModelSelection["account"];
  /** The org credential, on the org's account; null otherwise. */
  credentialId: string | null;
  /** The account it runs on, as the user reads it ("Portals AI"). */
  accountName: string;
  fallback: AiModelFallbackReason | null;
  /** Why the role's own account can't serve it, when it's paused
   *  (#1181); null otherwise. */
  accountProblem?: AiOrgAccountProblem | null;
  /** What the plan offers, the default first. */
  choices: AiModelOption[];
  /** Models the install offers for the role that the plan excludes. */
  excluded: AiModelOption[];
  /** The models the role can run on the org's own accounts, each with the
   *  provider that matches it to an account (#1181). */
  orgChoices: AiModelOption[];
}

const toOption = (c: AiModelChoice): AiModelOption => ({
  modelId: c.modelId,
  displayName: c.displayName,
  retiresOn: c.retiresOn,
  provider: AI_PROVIDER_NAMES[c.provider],
  providerId: c.provider,
});

/**
 * The settings GET as the section shows it (#1180): providers by name, the
 * account by `accountName` (which knows the deploy mode), and a saved model
 * the catalog dropped by its id.
 */
export function toAiModelRoleViews(
  payload: OrganizationAiModelsGetResponsePayload,
  accountName: (account: AiAccount, orgAccountName: string | null) => string
): AiModelRoleView[] {
  return payload.roles.map((r) => ({
    role: r.role,
    name: r.name,
    description: r.description,
    sends: r.sends,
    default: toOption(r.default),
    selectedModelId: r.selected?.modelId ?? null,
    selectedCredentialId: r.selected?.credentialId ?? null,
    selectedName: r.selected
      ? (r.selected.displayName ?? r.selected.modelId)
      : null,
    effective: toOption(r.effective),
    account: r.effective.account,
    credentialId: r.effective.credentialId,
    accountName: accountName(r.effective.account, r.effective.accountName),
    fallback: r.fallback?.reason ?? null,
    accountProblem: r.fallback?.accountProblem ?? null,
    choices: r.choices.map(toOption),
    excluded: r.excluded.map(toOption),
    orgChoices: r.orgChoices.map(toOption),
  }));
}

export type AiModelGroup = "portal" | "setup";

/** #1170 Decision 7: the two groups, in the order they render. */
/** The section's groups, each marked with its area's icon (#1180): the
 *  portal's, and the sidebar's Connectors icon for setup. */
export const AI_MODEL_GROUPS: {
  group: AiModelGroup;
  title: string;
  icon: IconName;
}[] = [
  { group: "portal", title: "Portal", icon: IconName.Portal },
  {
    group: "setup",
    title: "Connector & view setup",
    icon: IconName.MemoryChip,
  },
];

const PORTAL_ROLES: readonly AiModelRole[] = ["agent", "chart_codegen"];

export function aiModelGroup(role: AiModelRole): AiModelGroup {
  return PORTAL_ROLES.includes(role) ? "portal" : "setup";
}

/** Why a saved choice isn't serving, as the user reads it. */
export const FALLBACK_REASONS: Record<AiModelFallbackReason, string> = {
  not_in_plan: "your plan changed",
  retired: "model retired",
  not_in_install: "model unavailable",
  credential_unavailable: "provider account unavailable",
};

/** A role whose org account can't serve it runs on nothing: AI is paused
 *  for it until the account is fixed or the role moves (#1181). */
export const isPaused = (view: AiModelRoleView) =>
  view.fallback === "credential_unavailable";

/**
 * Why AI is paused for a role, and what fixes it (#1181), from the reason
 * its account can't serve it. The failed call says the same thing.
 * `platformAccountName` is what the platform's account is called here.
 */
export function pausedMessage(
  view: AiModelRoleView,
  platformAccountName: string
): string {
  const lead = `AI is paused for ${view.name}:`;
  switch (view.accountProblem) {
    case "not_entitled":
      return `${lead} your plan doesn't include your own provider accounts. Move this feature back to ${platformAccountName}'s account, or upgrade your plan.`;
    case "not_allowed":
      return `${lead} this installation no longer allows ${view.accountName}'s provider. Move this feature to another account.`;
    case "missing":
      return `${lead} its provider account no longer exists. Move this feature to another account.`;
    case "model_unavailable":
      return `${lead} ${view.accountName} can't run this feature's model. Choose another model or account.`;
    case "unreadable":
      return `${lead} the saved key for ${view.accountName} can't be read. Replace its key, or move this feature to another account.`;
    case "rejected":
      return `${lead} the provider didn't accept the key for ${view.accountName}. Replace its key, or move this feature to another account.`;
    default:
      return `${lead} ${view.accountName} can't be used. Move this feature to another account.`;
  }
}

/** The label a role shows when a saved choice isn't serving (#1170). */
export const fallbackLabel = (reason: AiModelFallbackReason) =>
  `default (${FALLBACK_REASONS[reason]})`;

/**
 * A role's pending edit: a model id, or null to follow the default. A
 * model id is stored as chosen, the current default included, and stays
 * when the operator changes the default; only null follows it (#1178).
 */
export type AiModelDraft = Partial<Record<AiModelRole, string | null>>;

/**
 * A role's pending account change (#1181): an org credential's id, or null
 * for the platform's account. A role absent here keeps its account while its
 * model stays with the account's provider.
 */
export type AiAccountDraft = Partial<Record<AiModelRole, string | null>>;

/** The org's accounts as the section needs them to name and match. */
export interface AiAccountOption {
  id: string;
  name: string;
  providerId: AiConnectionType;
}

/** The account a role's saved choice runs on: a credential id, or null. */
const savedAccount = (view: AiModelRoleView) =>
  view.selectedModelId !== null ? view.selectedCredentialId : null;

/** The org accounts a role can move to: those whose provider has a model
 *  for the role. Empty when the org has none, which hides the selector. */
export function accountChoicesFor(
  view: AiModelRoleView,
  accounts: AiAccountOption[]
): AiAccountOption[] {
  const providers = new Set(view.orgChoices.map((o) => o.providerId));
  const choices = accounts.filter(
    (a) => providers.has(a.providerId) || a.id === view.credentialId
  );
  // A role on an account it can no longer use (a plan without own accounts,
  // a removed key) keeps that account in its list, so the selector still
  // shows and the role can move back to the platform's.
  if (
    view.account === "org" &&
    view.credentialId &&
    !choices.some((a) => a.id === view.credentialId)
  ) {
    choices.push({
      id: view.credentialId,
      name: view.accountName,
      providerId: view.effective.providerId,
    });
  }
  return choices;
}

/** The models a role can run on one org account. */
export const orgModelsFor = (
  view: AiModelRoleView,
  account: AiAccountOption | undefined
) =>
  account
    ? view.orgChoices.filter((o) => o.providerId === account.providerId)
    : [];

/**
 * The model a role takes when it moves to an org account (#1181): the model
 * it runs on now when that account's provider offers it, else the provider's
 * first model for the role.
 */
export function modelOnAccount(
  view: AiModelRoleView,
  account: AiAccountOption
): string | null {
  const models = orgModelsFor(view, account);
  return (
    models.find((o) => o.modelId === view.effective.modelId)?.modelId ??
    models[0]?.modelId ??
    null
  );
}

export interface AiModelChange {
  role: AiModelRole;
  name: string;
  from: string;
  to: string;
}

// orgChoices too: a model offered only on organizations' own accounts
// (byoOnly) is in no platform list, and missing it sent such a pick to the
// platform's account.
const findOption = (view: AiModelRoleView, modelId: string) =>
  [view.default, ...view.choices, ...view.excluded, ...view.orgChoices].find(
    (o) => o.modelId === modelId
  );

const describeValue = (view: AiModelRoleView, modelId: string | null) => {
  if (modelId === null) return `Default (${view.default.displayName})`;
  return findOption(view, modelId)?.displayName ?? modelId;
};

/** The provider a value runs through; undefined for an unknown id. */
const providerOf = (view: AiModelRoleView, modelId: string | null) =>
  modelId === null
    ? view.default.provider
    : findOption(view, modelId)?.provider;

/** The account a pick runs on: the one the user chose, else the role's,
 *  while the provider stays. */
const accountFor = (
  view: AiModelRoleView,
  modelId: string,
  accounts: AiAccountDraft = {}
): AiModelSelection => {
  if (view.role in accounts) {
    const credentialId = accounts[view.role] ?? null;
    return credentialId
      ? { modelId, account: "org", credentialId }
      : { modelId, account: "platform" };
  }
  if (
    providerOf(view, modelId) === view.effective.provider &&
    view.account === "org" &&
    view.credentialId
  ) {
    return { modelId, account: "org", credentialId: view.credentialId };
  }
  return { modelId, account: "platform" };
};

/** The edits that differ from what's saved, in the roles' order. */
export function aiModelChanges(
  roles: AiModelRoleView[],
  draft: AiModelDraft,
  accounts: AiAccountDraft = {},
  accountName: (credentialId: string | null) => string = () => ""
): AiModelChange[] {
  return roles.flatMap((view) => {
    const modelEdited = view.role in draft;
    const accountEdited =
      view.role in accounts &&
      (accounts[view.role] ?? null) !== savedAccount(view);
    if (!modelEdited && !accountEdited) return [];
    const next = modelEdited
      ? (draft[view.role] ?? null)
      : view.selectedModelId;
    if (next === view.selectedModelId && !accountEdited) return [];
    const from = describeValue(view, view.selectedModelId);
    const to = describeValue(view, next);
    return [
      {
        role: view.role,
        name: view.name,
        ...(accountEdited
          ? {
              from: `${from} on ${accountName(savedAccount(view))}`,
              to: `${to} on ${accountName(accounts[view.role] ?? null)}`,
            }
          : { from, to }),
      },
    ];
  });
}

/** The PATCH body's `selections` for the changes in `draft`. */
export function aiModelSelections(
  roles: AiModelRoleView[],
  draft: AiModelDraft,
  accounts: AiAccountDraft = {}
): Partial<Record<AiModelRole, AiModelSelection | null>> {
  const out: Partial<Record<AiModelRole, AiModelSelection | null>> = {};
  for (const change of aiModelChanges(roles, draft, accounts)) {
    const view = roles.find((r) => r.role === change.role)!;
    const next =
      change.role in draft
        ? (draft[change.role] ?? null)
        : view.selectedModelId;
    out[change.role] = next === null ? null : accountFor(view, next, accounts);
  }
  return out;
}

/**
 * #1170 Decision 7: earlier turns may lose detail only when the agent moves
 * to another provider or account, so only that change carries the warning.
 */
export function agentChangeLosesContext(
  roles: AiModelRoleView[],
  draft: AiModelDraft,
  accounts: AiAccountDraft = {}
): boolean {
  const agent = roles.find((r) => r.role === "agent");
  if (!agent || (!("agent" in draft) && !("agent" in accounts))) return false;
  const next = "agent" in draft ? (draft.agent ?? null) : agent.selectedModelId;
  if ("agent" in accounts) {
    // Another account is another conversation store, whatever the model.
    if ((accounts.agent ?? null) !== (agent.credentialId ?? null)) return true;
  }
  if (next === agent.selectedModelId) return false;
  // Compare with what the agent runs on now, which after a fallback isn't
  // the saved model. An unknown id can't be judged, so it doesn't warn.
  const nextProvider = providerOf(agent, next);
  if (nextProvider === undefined) return false;
  const nextAccount =
    next === null ? "platform" : accountFor(agent, next, accounts).account;
  return (
    nextProvider !== agent.effective.provider || nextAccount !== agent.account
  );
}

/**
 * A provider account (credential) the org has saved (#1178 design for
 * #1181). The key itself never reaches the browser: only its mask.
 */
export interface AiProviderAccountView {
  id: string;
  /** The org's name for the key, e.g. "Acme Anthropic key". */
  name: string;
  /** Which provider the key is for; picks the logo. */
  providerId: AiConnectionType;
  /** The provider's name, e.g. "Anthropic". */
  provider: string;
  /** The key with all but its last characters hidden, e.g. "sk-…4f2a". */
  maskedKey: string;
  /** `rejected`: the provider refused the key on a call, so AI is paused
   *  for the roles it covers until it's replaced. */
  status: "active" | "rejected";
  /** Why it can't be used, in the user's words (never the provider's
   *  text), when rejected. */
  rejectedReason?: string;
  /** The names of the roles that run on this account. */
  usedBy: string[];
}

/** A role offered in the "Use this key for" step. */
export interface AiCredentialRoleChoice {
  role: AiModelRole;
  name: string;
  /** Ticked when the dialog opens. */
  checked: boolean;
}

/**
 * A saved credential as Provider accounts shows it (#1181): the masked hint,
 * the cause's fixed copy when it's rejected, and the names of the roles on it.
 */
export function toAiProviderAccountView(
  credential: AiCredential,
  roleName: (role: AiModelRole) => string,
  rejectionCopy: (cause: NonNullable<AiCredential["rejectedReason"]>) => string
): AiProviderAccountView {
  return {
    id: credential.id,
    name: credential.name,
    providerId: credential.provider,
    provider: AI_PROVIDER_NAMES[credential.provider],
    maskedKey: credential.keyHint,
    status: credential.status,
    ...(credential.status === "rejected" && credential.rejectedReason
      ? { rejectedReason: rejectionCopy(credential.rejectedReason) }
      : {}),
    usedBy: credential.usedBy.map(roleName),
  };
}

/**
 * The "Use this key for" step's roles (#1181): every role with a model on
 * the account's provider, ticked when it already runs on that provider, so
 * confirming moves it with its model.
 */
export function accountRoleChoices(
  roles: AiModelRoleView[],
  account: AiAccountOption
): AiCredentialRoleChoice[] {
  return roles
    .filter((r) => orgModelsFor(r, account).length > 0)
    .map((r) => ({
      role: r.role,
      name: r.name,
      checked: r.effective.providerId === account.providerId,
    }));
}

/** The settings PATCH that moves `picked` roles onto an account. */
export function moveToAccountSelections(
  roles: AiModelRoleView[],
  account: AiAccountOption,
  picked: AiModelRole[]
): Partial<Record<AiModelRole, AiModelSelection>> {
  const out: Partial<Record<AiModelRole, AiModelSelection>> = {};
  for (const role of picked) {
    const view = roles.find((r) => r.role === role);
    const modelId = view ? modelOnAccount(view, account) : null;
    if (modelId) {
      out[role] = { modelId, account: "org", credentialId: account.id };
    }
  }
  return out;
}
