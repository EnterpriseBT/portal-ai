import React from "react";

import {
  FooterCard,
  Select,
  StatusMessage,
  Typography,
} from "@portalai/core/ui";

import { AiModelPickerUI } from "./AiModelPicker.component";
import {
  FALLBACK_REASONS,
  fallbackLabel,
  isPaused,
  pausedMessage,
  type AiModelOption,
  type AiModelRoleView,
} from "../utils/ai-models-view.util";

export interface AiModelRoleRowUIProps {
  view: AiModelRoleView;
  /** The pending edit if any, else what's saved; null follows the
   *  default. */
  value: string | null;
  readOnly: boolean;
  /** Id of the element explaining why the section is read-only. */
  readOnlyReasonId?: string;
  /** Shown under what the role sends when the plan excludes some models. */
  upgradeAction?: React.ReactNode;
  /** Lets the section move focus to the row's picker. */
  pickerRef?: React.Ref<{ focus: () => void }>;
  onChange: (modelId: string | null) => void;
  /** The accounts the role can run on (#1181): the platform's (id null)
   *  first, then the org's own. The selector shows only when there's a
   *  choice. */
  accountOptions?: { id: string | null; name: string }[];
  /** The account chosen: the pending edit, else the saved one. */
  accountValue?: string | null;
  /** The models the chosen org account can run; unset on the platform's. */
  accountModels?: AiModelOption[];
  onAccountChange?: (credentialId: string | null) => void;
  /** What the platform's account is called here ("Portals AI"). */
  platformAccountName?: string;
}

/** The account selector's value for the platform's account. */
const PLATFORM = "__platform__";

/**
 * One role in Settings → AI models (#1178), as a card in its group's grid
 * (#1180): its name, where it appears, what it sends, then its picker and
 * the model and account it runs on, pinned to the card's bottom so the
 * pickers in a row line up. Picking the "(default)" model follows the
 * default; the section's intro says so once.
 */
export const AiModelRoleRowUI: React.FC<AiModelRoleRowUIProps> = ({
  view,
  value,
  readOnly,
  readOnlyReasonId,
  upgradeAction,
  pickerRef,
  onChange,
  accountOptions = [],
  accountValue = null,
  accountModels,
  onAccountChange,
  platformAccountName = "Portals AI",
}) => {
  const paused = isPaused(view);
  const runsOn = paused
    ? "Paused"
    : view.fallback
      ? `Runs on ${view.effective.displayName}, ${fallbackLabel(view.fallback)}`
      : `Runs on ${view.effective.displayName}`;
  return (
    <FooterCard
      footer={
        <>
          {accountOptions.length > 1 ? (
            <Select
              label={`${view.name} account`}
              fullWidth
              value={accountValue ?? PLATFORM}
              options={accountOptions.map((a) => ({
                value: a.id ?? PLATFORM,
                label: a.name,
              }))}
              onChange={(e) => {
                const picked = String(e.target.value);
                onAccountChange?.(picked === PLATFORM ? null : picked);
              }}
              slotProps={{
                input: { readOnly },
                select: {
                  SelectDisplayProps: {
                    ...(readOnly ? { "aria-readonly": true } : {}),
                    ...(readOnly && readOnlyReasonId
                      ? { "aria-describedby": readOnlyReasonId }
                      : {}),
                  },
                },
              }}
            />
          ) : null}
          <AiModelPickerUI
            label={`${view.name} model`}
            value={value}
            defaultOption={view.default}
            choices={view.choices}
            excluded={view.excluded}
            readOnly={readOnly}
            unavailableLabel={
              view.fallback && view.selectedModelId
                ? `${view.selectedName ?? view.selectedModelId} (${FALLBACK_REASONS[view.fallback]})`
                : undefined
            }
            describedBy={readOnly ? readOnlyReasonId : undefined}
            inputRef={pickerRef}
            accountModels={accountModels}
            onChange={onChange}
          />
          <Typography variant="body2">
            {runsOn} · {view.accountName}
          </Typography>
        </>
      }
    >
      <Typography variant="subtitle1" component="h4">
        {view.name}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {view.description}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        Sends: {view.sends}
      </Typography>
      {paused ? (
        <StatusMessage
          variant="error"
          message={pausedMessage(view, platformAccountName)}
        />
      ) : null}
      {view.excluded.length > 0 && !readOnly && !accountModels
        ? upgradeAction
        : null}
    </FooterCard>
  );
};
