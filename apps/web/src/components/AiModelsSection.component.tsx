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
import type { AiModelSelection } from "@portalai/core/contracts";
import type { AiModelRole } from "@portalai/core/registries";

import { sdk } from "../api/sdk";
import { aiModelSaveKeys } from "../api/ai-models.api";

import { AiModelRoleRowUI } from "./AiModelRoleRow.component";
import { AiModelsSaveDialogUI } from "./AiModelsSaveDialog.component";
import {
  AI_MODEL_GROUPS,
  FALLBACK_REASONS,
  agentChangeLosesContext,
  aiModelChanges,
  aiModelGroup,
  aiModelSelections,
  toAiModelRoleViews,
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
}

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
}) => {
  const [draft, setDraft] = useState<AiModelDraft>({});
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
  const readOnly = !!readOnlyReason;

  const changes = roles ? aiModelChanges(roles, draft) : [];
  const fellBack = roles?.filter((r) => r.fallback) ?? [];

  useEffect(() => {
    if (confirming || !focusAfterSave.current) return;
    pickers.current[focusAfterSave.current]?.focus();
    focusAfterSave.current = null;
  }, [confirming]);

  const openConfirm = () => {
    if (!roles) return;
    onSaveOpen?.();
    setPending({ changes, warn: agentChangeLosesContext(roles, draft) });
    setConfirming(true);
  };
  const confirm = () => {
    if (!roles) return;
    onSave(aiModelSelections(roles, draft)).then(
      () => {
        focusAfterSave.current = pending.changes[0]?.role ?? null;
        setConfirming(false);
        setDraft({});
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
                {inGroup.map((view) => (
                  <AiModelRoleRowUI
                    key={view.role}
                    view={view}
                    value={
                      view.role in draft
                        ? (draft[view.role] ?? null)
                        : view.selectedModelId
                    }
                    readOnly={readOnly}
                    readOnlyReasonId={readOnlyId}
                    upgradeAction={upgradeAction}
                    pickerRef={(el) => {
                      if (el) pickers.current[view.role] = el;
                      else delete pickers.current[view.role];
                    }}
                    onChange={(modelId) =>
                      setDraft((d) => ({ ...d, [view.role]: modelId }))
                    }
                  />
                ))}
              </PageGrid>
            </Stack>
          );
        })}
        {changes.length > 0 && !readOnly ? (
          <Stack direction="row" spacing={1}>
            <Button type="button" variant="contained" onClick={openConfirm}>
              Save
            </Button>
            <Button
              type="button"
              variant="outlined"
              onClick={() => setDraft({})}
            >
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

/**
 * The section's container (#1180): reads the settings and the caller's
 * capabilities, and saves through the settings PATCH. Every member sees it;
 * without `ai_model.write` it is read-only.
 */
export const AiModelsSection: React.FC = () => {
  const query = sdk.aiModels.get();
  const update = sdk.aiModels.update();
  const { can, capabilitiesKnown } = useCapabilities();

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
  const roles = query.data
    ? toAiModelRoleViews(query.data, (account, orgAccountName) =>
        aiAccountName(account, config, orgAccountName)
      )
    : undefined;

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
