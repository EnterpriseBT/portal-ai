import React, { useId } from "react";

import Chip from "@mui/material/Chip";
import type { PinViewerSourceState } from "@portalai/core/contracts";
import { Icon, IconName, Select, Stack, Typography } from "@portalai/core/ui";

export interface ViewerSourcePickerUIProps {
  /** Each source of the pin, with the caller's views of it. */
  sources: PinViewerSourceState[];
  /** Records the caller's choice of view for one source. */
  onChoose: (key: string, curatedViewId: string) => void;
  /** The source whose choice is saving. */
  pendingKey?: string | null;
}

/**
 * #1248: for a pin that runs as each viewer, which of the caller's own
 * views each of its sources reads from. One row per source: its data's
 * name, then a choice among several views, the one view as a chip, or a
 * warning chip when there's none.
 */
export const ViewerSourcePickerUI: React.FC<ViewerSourcePickerUIProps> = ({
  sources,
  onChoose,
  pendingKey = null,
}) => {
  const ids = useId();
  return (
    <Stack spacing={1} data-testid="viewer-source-picker">
      <Typography variant="subtitle2" component="h3">
        Your data comes from
      </Typography>
      <Typography variant="caption" color="text.secondary">
        Only views you can read that have every column this pin uses are
        offered.
      </Typography>
      {sources.map((source) => {
        const nameId = `${ids}-${source.key}`;
        const testId = `viewer-source-${source.key}`;
        return (
          <Stack
            key={source.key}
            direction="row"
            flexWrap="wrap"
            alignItems="center"
            columnGap={1.5}
            rowGap={0.5}
          >
            {source.views.length > 1 ? (
              <Select
                label={source.entityLabel}
                value={source.effectiveViewId ?? ""}
                options={source.views.map((v) => ({
                  value: v.id,
                  label: v.label,
                }))}
                disabled={pendingKey === source.key}
                onChange={(event) =>
                  onChoose(source.key, String(event.target.value))
                }
                helperText={pendingKey === source.key ? "Saving…" : undefined}
                sx={{ width: 320, maxWidth: "100%" }}
                data-testid={testId}
              />
            ) : (
              <>
                <Typography variant="body2" id={nameId}>
                  {source.entityLabel}
                </Typography>
                {source.views.length === 1 ? (
                  <Chip
                    size="small"
                    variant="outlined"
                    icon={<Icon name={IconName.ViewColumn} />}
                    label={source.views[0]!.label}
                    aria-describedby={nameId}
                    data-testid={testId}
                  />
                ) : (
                  <Chip
                    size="small"
                    variant="outlined"
                    color="warning"
                    icon={<Icon name={IconName.Warning} />}
                    label="No view you can read"
                    aria-describedby={nameId}
                    data-testid={testId}
                  />
                )}
              </>
            )}
          </Stack>
        );
      })}
    </Stack>
  );
};
