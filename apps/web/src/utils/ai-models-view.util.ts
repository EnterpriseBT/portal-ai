import type {
  AiModelChoice,
  AiModelFallbackReason,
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
  /** What the plan offers, the default first. */
  choices: AiModelOption[];
  /** Models the install offers for the role that the plan excludes. */
  excluded: AiModelOption[];
}

const toOption = (c: AiModelChoice): AiModelOption => ({
  modelId: c.modelId,
  displayName: c.displayName,
  retiresOn: c.retiresOn,
  provider: AI_PROVIDER_NAMES[c.provider],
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
    selectedName: r.selected
      ? (r.selected.displayName ?? r.selected.modelId)
      : null,
    effective: toOption(r.effective),
    account: r.effective.account,
    credentialId: r.effective.credentialId,
    accountName: accountName(r.effective.account, r.effective.accountName),
    fallback: r.fallback?.reason ?? null,
    choices: r.choices.map(toOption),
    excluded: r.excluded.map(toOption),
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

/** The label a role shows when a saved choice isn't serving (#1170). */
export const fallbackLabel = (reason: AiModelFallbackReason) =>
  `default (${FALLBACK_REASONS[reason]})`;

/**
 * A role's pending edit: a model id, or null to follow the default. A
 * model id is stored as chosen, the current default included, and stays
 * when the operator changes the default; only null follows it (#1178).
 */
export type AiModelDraft = Partial<Record<AiModelRole, string | null>>;

export interface AiModelChange {
  role: AiModelRole;
  name: string;
  from: string;
  to: string;
}

const findOption = (view: AiModelRoleView, modelId: string) =>
  [view.default, ...view.choices, ...view.excluded].find(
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

/** The account a pick runs on: the role's, while the provider stays. */
const accountFor = (
  view: AiModelRoleView,
  modelId: string
): AiModelSelection => {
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
  draft: AiModelDraft
): AiModelChange[] {
  return roles.flatMap((view) => {
    if (!(view.role in draft)) return [];
    const next = draft[view.role] ?? null;
    if (next === view.selectedModelId) return [];
    return [
      {
        role: view.role,
        name: view.name,
        from: describeValue(view, view.selectedModelId),
        to: describeValue(view, next),
      },
    ];
  });
}

/** The PATCH body's `selections` for the changes in `draft`. */
export function aiModelSelections(
  roles: AiModelRoleView[],
  draft: AiModelDraft
): Partial<Record<AiModelRole, AiModelSelection | null>> {
  const out: Partial<Record<AiModelRole, AiModelSelection | null>> = {};
  for (const change of aiModelChanges(roles, draft)) {
    const next = draft[change.role] ?? null;
    const view = roles.find((r) => r.role === change.role)!;
    out[change.role] = next === null ? null : accountFor(view, next);
  }
  return out;
}

/**
 * #1170 Decision 7: earlier turns may lose detail only when the agent moves
 * to another provider or account, so only that change carries the warning.
 */
export function agentChangeLosesContext(
  roles: AiModelRoleView[],
  draft: AiModelDraft
): boolean {
  const agent = roles.find((r) => r.role === "agent");
  if (!agent || !("agent" in draft)) return false;
  const next = draft.agent ?? null;
  if (next === agent.selectedModelId) return false;
  // Compare with what the agent runs on now, which after a fallback isn't
  // the saved model. An unknown id can't be judged, so it doesn't warn.
  const nextProvider = providerOf(agent, next);
  if (nextProvider === undefined) return false;
  const nextAccount =
    next === null ? "platform" : accountFor(agent, next).account;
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
  /** The provider's reason, when rejected. */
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
