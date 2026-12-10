import React from "react";

import { FooterCard, Typography } from "@portalai/core/ui";

import { AiModelPickerUI } from "./AiModelPicker.component";
import {
  FALLBACK_REASONS,
  fallbackLabel,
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
}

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
}) => {
  const runsOn = view.fallback
    ? `${view.effective.displayName}, ${fallbackLabel(view.fallback)}`
    : view.effective.displayName;
  return (
    <FooterCard
      footer={
        <>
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
            onChange={onChange}
          />
          <Typography variant="body2">
            Runs on {runsOn} · {view.accountName}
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
      {view.excluded.length > 0 && !readOnly ? upgradeAction : null}
    </FooterCard>
  );
};
