import React from "react";

import type { PinViewerSourceState } from "@portalai/core/contracts";
import { Select, Stack, Typography } from "@portalai/core/ui";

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
 * views each of its sources reads from. A source with one view names it; a
 * source with several offers a choice; one with none says so.
 */
export const ViewerSourcePickerUI: React.FC<ViewerSourcePickerUIProps> = ({
  sources,
  onChoose,
  pendingKey = null,
}) => (
  <Stack spacing={1.5} data-testid="viewer-source-picker">
    <Typography variant="subtitle2" component="h3">
      Your data comes from
    </Typography>
    {sources.map((source) => {
      const label = sources.length > 1 ? `View for ${source.key}` : "View";
      if (source.views.length === 0) {
        return (
          <Typography
            key={source.key}
            variant="body2"
            data-testid={`viewer-source-${source.key}`}
          >
            You can&apos;t read any view with this data.
          </Typography>
        );
      }
      if (source.views.length === 1) {
        return (
          <Typography
            key={source.key}
            variant="body2"
            data-testid={`viewer-source-${source.key}`}
          >
            {source.views[0]!.label}
          </Typography>
        );
      }
      return (
        <Select
          key={source.key}
          label={label}
          value={source.effectiveViewId ?? ""}
          options={source.views.map((v) => ({ value: v.id, label: v.label }))}
          disabled={pendingKey === source.key}
          onChange={(event) => onChoose(source.key, String(event.target.value))}
          helperText={
            pendingKey === source.key
              ? "Saving…"
              : "Only views you can read that have every column this pin uses are offered."
          }
          data-testid={`viewer-source-${source.key}`}
        />
      );
    })}
  </Stack>
);
