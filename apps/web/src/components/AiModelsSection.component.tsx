import React, { useEffect, useId, useRef, useState } from "react";

import {
  Button,
  Icon,
  PageGrid,
  PageSection,
  Stack,
  StatusMessage,
  Typography,
} from "@portalai/core/ui";
import {
  AI_CREDENTIAL_REJECTION_COPY,
  type AiCredentialCreateBody,
  type AiCredentialReplaceBody,
  type AiModelSelection,
} from "@portalai/core/contracts";
import { AI_PROVIDER_NAMES, type AiModelRole } from "@portalai/core/registries";

import { sdk } from "../api/sdk";
import { aiCredentialSaveKeys } from "../api/ai-credentials.api";
import { aiModelSaveKeys } from "../api/ai-models.api";

import { AiCredentialKeyDialogUI } from "./AiCredentialKeyDialog.component";
import { AiCredentialUseForDialogUI } from "./AiCredentialUseForDialog.component";
import { AiModelRoleRowUI } from "./AiModelRoleRow.component";
import { AiModelsSaveDialogUI } from "./AiModelsSaveDialog.component";
import { AiProviderAccountsUI } from "./AiProviderAccounts.component";
import { RemoveAiCredentialDialogUI } from "./RemoveAiCredentialDialog.component";
import {
  AI_MODEL_GROUPS,
  FALLBACK_REASONS,
  accountChoicesFor,
  agentChangeLosesContext,
  aiModelChanges,
  aiModelGroup,
  aiModelSelections,
  isPaused,
  modelOnAccount,
  moveToAccountSelections,
  orgModelsFor,
  toAiModelRoleViews,
  toAiProviderAccountView,
  accountRoleChoices,
  type AiAccountDraft,
  type AiAccountOption,
  type AiModelChange,
  type AiModelDraft,
  type AiModelRoleView,
} from "../utils/ai-models-view.util";
import { aiAccountName } from "../utils/ai-account-name.util";
import { toServerError, type ServerError } from "../utils/api.util";
import { AI_MODELS_SECTION_ID } from "../utils/routes.util";
import { getRuntimeConfig } from "../utils/runtime-config.util";
import { serverErrorMessage } from "../utils/permission-denied.util";
import { useCapabilities } from "../utils/use-capabilities.util";
import { UpgradeLink } from "./UpgradeLink.component";

export interface AiModelsSectionUIProps {
  /** The roles, or undefined while loading or after an error. */
  roles: AiModelRoleView[] | undefined;
  loading?: boolean;
  /** Why the settings couldn't load. */
  loadError?: string | null;
  /** When set, the caller can't change models, and this says why. */
  readOnlyReason?: string | null;
  /** Rendered beside a role whose plan excludes some models. */
  upgradeAction?: React.ReactNode;
  /** The Provider accounts part (`AiProviderAccountsUI`). Omitted for
   *  callers without permission to manage keys, which hides it. */
  providerAccounts?: React.ReactNode;
  isSaving: boolean;
  saveError?: ServerError | null;
  /** Called when the save confirmation opens; the container resets its
   *  mutation here so a failed attempt's alert doesn't greet the next. */
  onSaveOpen?: () => void;
  /** Saves the changed roles. Resolves on success, which closes the
   *  confirmation and clears the edits; rejects to keep it open. */
  onSave: (
    selections: Partial<Record<AiModelRole, AiModelSelection | null>>
  ) => Promise<void>;
  /** The section's id, the target of links to it (#1180). */
  sectionId?: string;
  /** The org's own provider accounts a role can move to (#1181); empty for
   *  a caller who can't manage them, which hides the account selector. */
  accounts?: AiAccountOption[];
  /** What the platform's account is called ("Portals AI"). */
  platformAccountName?: string;
  /** False when the caller can't manage provider accounts: a role on one
   *  is then read-only for them, since moving it needs that permission. */
  canUseOrgAccounts?: boolean;
}

/** Why a role on the org's account is read-only for a caller who can't
 *  manage provider accounts (#1181). */
export const AI_MODELS_ORG_ACCOUNT_REASON =
  "This feature runs on your organization's provider account. Changing it needs permission to manage provider accounts.";

/**
 * Settings → Organization → AI models (#1178): each role's model, grouped
 * as #1170 agreed, saved together after a confirmation.
 */
export const AiModelsSectionUI: React.FC<AiModelsSectionUIProps> = ({
  roles,
  loading,
  loadError,
  readOnlyReason,
  upgradeAction,
  providerAccounts,
  isSaving,
  saveError,
  onSaveOpen,
  onSave,
  sectionId = AI_MODELS_SECTION_ID,
  accounts = [],
  platformAccountName = "Portals AI",
  canUseOrgAccounts = true,
}) => {
  const [draft, setDraft] = useState<AiModelDraft>({});
  const [accountDraft, setAccountDraft] = useState<AiAccountDraft>({});
  const [confirming, setConfirming] = useState(false);
  // What the confirmation lists, fixed when it opens, so it doesn't empty
  // while it closes after a save.
  const [pending, setPending] = useState<{
    changes: AiModelChange[];
    warn: boolean;
  }>({ changes: [], warn: false });
  // After a save the Save button is gone, so focus goes to the first
  // changed role's picker.
  const focusAfterSave = useRef<AiModelRole | null>(null);
  const pickers = useRef<Partial<Record<AiModelRole, { focus: () => void }>>>(
    {}
  );
  const readOnlyId = useId();
  const orgLockedId = useId();
  const readOnly = !!readOnlyReason;

  const accountName = (id: string | null) =>
    id === null
      ? platformAccountName
      : (accounts.find((a) => a.id === id)?.name ??
        roles?.find((r) => r.credentialId === id)?.accountName ??
        id);
  const changes = roles
    ? aiModelChanges(roles, draft, accountDraft, accountName)
    : [];
  // A paused role isn't running on a fallback: it says so on its own card.
  const fellBack = roles?.filter((r) => r.fallback && !isPaused(r)) ?? [];
  const discard = () => {
    setDraft({});
    setAccountDraft({});
  };

  /** The account a role is on: the pending choice, else what it runs on. */
  const currentAccount = (view: AiModelRoleView) =>
    view.role in accountDraft
      ? (accountDraft[view.role] ?? null)
      : view.account === "org"
        ? view.credentialId
        : null;
  const changeAccount = (view: AiModelRoleView, id: string | null) => {
    const saved = view.account === "org" ? view.credentialId : null;
    if (id === saved) {
      // Back where it was: drop both edits.
      setAccountDraft(({ [view.role]: _a, ...rest }) => rest);
      setDraft(({ [view.role]: _m, ...rest }) => rest);
      return;
    }
    const account = accounts.find((a) => a.id === id);
    setAccountDraft((d) => ({ ...d, [view.role]: id }));
    setDraft((d) => ({
      ...d,
      [view.role]: account ? modelOnAccount(view, account) : null,
    }));
  };

  useEffect(() => {
    if (confirming || !focusAfterSave.current) return;
    pickers.current[focusAfterSave.current]?.focus();
    focusAfterSave.current = null;
  }, [confirming]);

  const openConfirm = () => {
    if (!roles) return;
    onSaveOpen?.();
    setPending({
      changes,
      warn: agentChangeLosesContext(roles, draft, accountDraft),
    });
    setConfirming(true);
  };
  const confirm = () => {
    if (!roles) return;
    onSave(aiModelSelections(roles, draft, accountDraft)).then(
      () => {
        focusAfterSave.current = pending.changes[0]?.role ?? null;
        setConfirming(false);
        discard();
      },
      () => undefined
    );
  };

  let body: React.ReactNode;
  if (loading) {
    body = <StatusMessage loading message="Loading AI model settings" />;
  } else if (loadError || !roles) {
    body = (
      <StatusMessage
        variant="error"
        message={loadError ?? "Couldn't load the AI model settings."}
      />
    );
  } else {
    body = (
      <Stack spacing={3}>
        <Typography variant="body2" color="text.secondary">
          Choose the AI model each feature uses. Your plan sets which models are
          available. A feature on its default model follows it, so it changes
          when Portals AI changes the default.
        </Typography>
        {readOnly ? (
          <Typography id={readOnlyId} variant="body2">
            {readOnlyReason}
          </Typography>
        ) : !canUseOrgAccounts && roles.some((r) => r.account === "org") ? (
          <Typography id={orgLockedId} variant="body2">
            {AI_MODELS_ORG_ACCOUNT_REASON}
          </Typography>
        ) : null}
        {fellBack.length > 0 ? (
          <StatusMessage
            variant="warning"
            message={`Using the default model for ${fellBack
              .map((r) => `${r.name} (${FALLBACK_REASONS[r.fallback!]})`)
              .join(
                ", "
              )}. Your saved choice serves again once it's available.`}
          />
        ) : null}
        {AI_MODEL_GROUPS.map(({ group, title, icon }) => {
          const inGroup = roles.filter((r) => aiModelGroup(r.role) === group);
          if (inGroup.length === 0) return null;
          return (
            <Stack key={group} spacing={2}>
              <Stack direction="row" spacing={1} alignItems="center">
                <Icon name={icon} color="primary" aria-hidden />
                <Typography variant="h5" component="h3">
                  {title}
                </Typography>
              </Stack>
              <PageGrid columns={{ xs: 1, md: 2 }} spacing={2}>
                {inGroup.map((view) => {
                  const accountId = currentAccount(view);
                  const locked =
                    !readOnly && !canUseOrgAccounts && view.account === "org";
                  return (
                    <AiModelRoleRowUI
                      key={view.role}
                      view={view}
                      value={
                        view.role in draft
                          ? (draft[view.role] ?? null)
                          : view.selectedModelId
                      }
                      readOnly={readOnly || locked}
                      readOnlyReasonId={locked ? orgLockedId : readOnlyId}
                      upgradeAction={upgradeAction}
                      accountOptions={[
                        { id: null, name: platformAccountName },
                        ...accountChoicesFor(view, accounts),
                      ]}
                      accountValue={accountId}
                      accountModels={
                        accountId === null
                          ? undefined
                          : orgModelsFor(
                              view,
                              // Without the accounts list, the role's own
                              // account still names its provider.
                              accounts.find((a) => a.id === accountId) ?? {
                                id: accountId,
                                name: view.accountName,
                                providerId: view.effective.providerId,
                              }
                            )
                      }
                      onAccountChange={(id) => changeAccount(view, id)}
                      platformAccountName={platformAccountName}
                      pickerRef={(el) => {
                        if (el) pickers.current[view.role] = el;
                        else delete pickers.current[view.role];
                      }}
                      onChange={(modelId) =>
                        setDraft((d) => ({ ...d, [view.role]: modelId }))
                      }
                    />
                  );
                })}
              </PageGrid>
            </Stack>
          );
        })}
        {changes.length > 0 && !readOnly ? (
          <Stack direction="row" spacing={1}>
            <Button type="button" variant="contained" onClick={openConfirm}>
              Save
            </Button>
            <Button type="button" variant="outlined" onClick={discard}>
              Discard
            </Button>
          </Stack>
        ) : null}
        {providerAccounts}
      </Stack>
    );
  }

  return (
    <PageSection title="AI models" variant="outlined" id={sectionId}>
      {body}
      <AiModelsSaveDialogUI
        open={confirming}
        changes={pending.changes}
        showContextWarning={pending.warn}
        isPending={isSaving}
        serverError={saveError}
        onConfirm={confirm}
        onClose={() => setConfirming(false)}
      />
    </PageSection>
  );
};

/** Why a member without `ai_model.write` sees the section read-only. */
export const AI_MODELS_READ_ONLY_REASON =
  "You can see these settings. Changing them needs permission to change the organization's AI models.";

/** What the key dialog is doing: adding an account, or replacing one's
 *  key. */
type KeyDialogState = { mode: "add" } | { mode: "replace"; id: string } | null;

/**
 * The section's container (#1180): reads the settings and the caller's
 * capabilities, and saves through the settings PATCH. Every member sees it;
 * without `ai_model.write` it is read-only. A caller with
 * `ai_credential.manage` also gets Provider accounts (#1181): the org's own
 * keys, added, replaced and removed here, and an account selector per role.
 */
export const AiModelsSection: React.FC = () => {
  const query = sdk.aiModels.get();
  const update = sdk.aiModels.update();
  // The "Use this key for" step saves through its own call, so its error
  // shows in its own dialog.
  const moveRoles = sdk.aiModels.update();
  const { can, capabilitiesKnown } = useCapabilities();
  const manageKeys = can("ai_credential.manage");
  const credentials = sdk.aiCredentials.list({ enabled: manageKeys });
  const create = sdk.aiCredentials.create();
  const replace = sdk.aiCredentials.replace();
  const remove = sdk.aiCredentials.remove();

  const [keyDialog, setKeyDialog] = useState<KeyDialogState>(null);
  const [useFor, setUseFor] = useState<AiAccountOption | null>(null);
  const [removing, setRemoving] = useState<string | null>(null);

  // A link to the section (`#ai-models`, from each AI result's label) lands
  // here; the section exists only once the settings load, so scroll then.
  const loaded = query.data !== undefined;
  useEffect(() => {
    if (!loaded || window.location.hash !== `#${AI_MODELS_SECTION_ID}`) return;
    document
      .getElementById(AI_MODELS_SECTION_ID)
      ?.scrollIntoView({ block: "start" });
  }, [loaded]);

  const config = getRuntimeConfig();
  const platformAccountName = aiAccountName("platform", config);
  const roles = query.data
    ? toAiModelRoleViews(query.data, (account, orgAccountName) =>
        aiAccountName(account, config, orgAccountName)
      )
    : undefined;
  const roleName = (role: AiModelRole) =>
    roles?.find((r) => r.role === role)?.name ?? role;

  const saved = manageKeys ? (credentials.data?.credentials ?? []) : [];
  const accounts: AiAccountOption[] = saved.map((c) => ({
    id: c.id,
    name: c.name,
    providerId: c.provider,
  }));
  const accountViews = saved.map((c) =>
    toAiProviderAccountView(
      c,
      roleName,
      (cause) => AI_CREDENTIAL_REJECTION_COPY[cause]
    )
  );
  const replacing =
    keyDialog?.mode === "replace"
      ? saved.find((c) => c.id === keyDialog.id)
      : undefined;
  const removingView = accountViews.find((a) => a.id === removing);

  const openKeyDialog = (state: KeyDialogState) => {
    create.reset();
    replace.reset();
    setKeyDialog(state);
  };
  const saveKey = async (
    body: AiCredentialCreateBody | AiCredentialReplaceBody
  ) => {
    if (keyDialog?.mode === "replace") {
      await replace.mutateAsync(
        { id: keyDialog.id, body: body as AiCredentialReplaceBody },
        {
          toast: { success: "Key replaced" },
          invalidate: aiCredentialSaveKeys(),
        }
      );
      setKeyDialog(null);
      return;
    }
    const { credential } = await create.mutateAsync(
      body as AiCredentialCreateBody,
      {
        toast: { success: "Provider account saved" },
        invalidate: aiCredentialSaveKeys(),
      }
    );
    setKeyDialog(null);
    // Saving a key changes no feature until the org says which.
    const account = {
      id: credential.id,
      name: credential.name,
      providerId: credential.provider,
    };
    if (roles && accountRoleChoices(roles, account).length > 0) {
      moveRoles.reset();
      setUseFor(account);
    }
  };
  const confirmUseFor = async (picked: AiModelRole[]) => {
    if (!useFor || !roles) return;
    const selections = moveToAccountSelections(roles, useFor, picked);
    if (Object.keys(selections).length > 0) {
      await moveRoles.mutateAsync(
        { selections },
        {
          toast: { success: "AI models saved" },
          invalidate: [...aiModelSaveKeys(), ...aiCredentialSaveKeys()],
        }
      );
    }
    setUseFor(null);
  };
  const confirmRemove = async () => {
    if (!removing) return;
    await remove.mutateAsync(
      { id: removing },
      {
        toast: { success: "Provider account removed" },
        invalidate: aiCredentialSaveKeys(),
      }
    );
    setRemoving(null);
  };
  // Errors show in each dialog's FormAlert; the rejections are handled.
  const quietly =
    <T,>(fn: (arg: T) => Promise<void>) =>
    (arg: T) => {
      fn(arg).catch(() => undefined);
    };

  const providerAccounts =
    manageKeys && credentials.data ? (
      <>
        <AiProviderAccountsUI
          accounts={accountViews}
          entitled={credentials.data.entitled}
          upgradeAction={<UpgradeLink />}
          onAdd={() => openKeyDialog({ mode: "add" })}
          onReplace={(id) => openKeyDialog({ mode: "replace", id })}
          onRemove={(id) => {
            remove.reset();
            setRemoving(id);
          }}
        />
        <AiCredentialKeyDialogUI
          open={keyDialog !== null}
          replacing={
            replacing
              ? {
                  name: replacing.name,
                  provider: replacing.provider,
                  providerName: AI_PROVIDER_NAMES[replacing.provider],
                }
              : null
          }
          providers={credentials.data.providers.map((id) => ({
            id,
            name: AI_PROVIDER_NAMES[id],
          }))}
          isTesting={create.isPending || replace.isPending}
          serverError={
            keyDialog?.mode === "replace"
              ? toServerError(replace.error)
              : toServerError(create.error)
          }
          onSubmit={quietly(saveKey)}
          onClose={() => setKeyDialog(null)}
        />
        <AiCredentialUseForDialogUI
          open={useFor !== null}
          accountName={useFor?.name ?? ""}
          roles={useFor && roles ? accountRoleChoices(roles, useFor) : []}
          isPending={moveRoles.isPending}
          serverError={toServerError(moveRoles.error)}
          onConfirm={quietly(confirmUseFor)}
          onClose={() => setUseFor(null)}
        />
        <RemoveAiCredentialDialogUI
          open={removingView !== undefined}
          accountName={removingView?.name ?? ""}
          usedBy={removingView?.usedBy ?? []}
          isPending={remove.isPending}
          serverError={toServerError(remove.error)}
          onConfirm={() => {
            confirmRemove().catch(() => undefined);
          }}
          onClose={() => setRemoving(null)}
        />
      </>
    ) : manageKeys && credentials.error ? (
      <StatusMessage
        variant="error"
        message={serverErrorMessage(
          credentials.error,
          "Couldn't load the provider accounts."
        )}
      />
    ) : null;

  return (
    <AiModelsSectionUI
      roles={roles}
      // #1180: until the caller's capabilities load, whether they may edit
      // is unknown, so the section waits rather than show live pickers.
      loading={query.isLoading || !capabilitiesKnown}
      loadError={
        query.error
          ? serverErrorMessage(
              query.error,
              "Couldn't load the AI model settings."
            )
          : null
      }
      readOnlyReason={can("ai_model.write") ? null : AI_MODELS_READ_ONLY_REASON}
      upgradeAction={<UpgradeLink />}
      providerAccounts={providerAccounts}
      accounts={accounts}
      platformAccountName={platformAccountName}
      canUseOrgAccounts={manageKeys}
      isSaving={update.isPending}
      saveError={toServerError(update.error)}
      onSaveOpen={() => update.reset()}
      onSave={async (selections) => {
        try {
          await update.mutateAsync(
            { selections },
            {
              toast: { success: "AI models saved" },
              invalidate: aiModelSaveKeys(),
            }
          );
        } catch (error) {
          // #1180: a refusal usually means the plan or the install changed
          // under the page (a downgrade, a retired model), so re-read the
          // settings: the pickers then show what the plan offers now.
          void query.refetch();
          throw error;
        }
      }}
    />
  );
};
