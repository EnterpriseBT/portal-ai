import React from "react";

import Card from "@mui/material/Card";
import CardContent from "@mui/material/CardContent";

import { Button, Stack, Typography } from "@portalai/core/ui";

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
  /** Shown beside the picker when the plan excludes some models. */
  upgradeAction?: React.ReactNode;
  /** Lets the section move focus to the row's picker. */
  pickerRef?: React.Ref<{ focus: () => void }>;
  onChange: (modelId: string | null) => void;
}

/**
 * One role in Settings → AI models (#1178), as a card in its group's grid
 * (#1180): its name, where it appears, what it sends, its model and the
 * account it runs on. That a role on its default follows it is said once,
 * in the section's intro.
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
  const following = value === null;
  const runsOn = view.fallback
    ? `${view.effective.displayName}, ${fallbackLabel(view.fallback)}`
    : view.effective.displayName;
  return (
    <Card variant="outlined">
      <CardContent>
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
                ? `${view.selectedName ?? view.selectedModelId} (${FALLBACK_REASONS[view.fallback]})`
                : undefined
            }
            describedBy={readOnly ? readOnlyReasonId : undefined}
            inputRef={pickerRef}
            onChange={onChange}
          />
          {following || readOnly ? null : (
            <Stack direction="row">
              <Button
                type="button"
                variant="text"
                aria-label={`Use default for ${view.name}`}
                onClick={() => onChange(null)}
              >
                Use default
              </Button>
            </Stack>
          )}
          <Typography variant="body2">
            Runs on {runsOn} · {view.accountName}
          </Typography>
          {view.excluded.length > 0 && !readOnly ? upgradeAction : null}
        </Stack>
      </CardContent>
    </Card>
  );
};
