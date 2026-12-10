import React from "react";

import { Stack, Typography } from "@portalai/core/ui";

import { AiModelPickerUI } from "./AiModelPicker.component";
import {
  FALLBACK_REASONS,
  fallbackLabel,
  type AiModelRoleView,
} from "../utils/ai-models-view.util";

export interface AiModelRoleRowUIProps {
  view: AiModelRoleView;
  /** The picker's value: the pending edit if any, else what's saved. */
  value: string | null;
  readOnly: boolean;
  /** Id of the element explaining why the section is read-only. */
  readOnlyReasonId?: string;
  /** Shown beside the picker when the plan excludes some models. */
  upgradeAction?: React.ReactNode;
  onChange: (modelId: string | null) => void;
}

/**
 * One role in Settings → AI models (#1178): its name, where it appears,
 * what it sends, its model and the account it runs on.
 */
export const AiModelRoleRowUI: React.FC<AiModelRoleRowUIProps> = ({
  view,
  value,
  readOnly,
  readOnlyReasonId,
  upgradeAction,
  onChange,
}) => {
  const runsOn = view.fallback
    ? `${view.effective.displayName}, ${fallbackLabel(view.fallback)}`
    : view.effective.displayName;
  return (
    <Stack spacing={1}>
      <Typography variant="subtitle1" component="h4">
        {view.name}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        {view.description}
      </Typography>
      <Typography variant="body2" color="text.secondary">
        Sends: {view.sends}
      </Typography>
      <AiModelPickerUI
        label={`${view.name} model`}
        value={value}
        defaultOption={view.default}
        choices={view.choices}
        excluded={view.excluded}
        readOnly={readOnly}
        unavailableLabel={
          view.fallback && view.selectedModelId
            ? `${view.selectedModelId} (${FALLBACK_REASONS[view.fallback]})`
            : undefined
        }
        describedBy={readOnly ? readOnlyReasonId : undefined}
        onChange={onChange}
      />
      <Typography variant="body2">
        Runs on {runsOn} · {view.accountName}
      </Typography>
      {view.excluded.length > 0 && !readOnly ? upgradeAction : null}
    </Stack>
  );
};
