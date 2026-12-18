import React, { useId, useState } from "react";

import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import type { PinViewerSourceState } from "@portalai/core/contracts";
import { Icon, IconName, Select, Stack, Typography } from "@portalai/core/ui";

import { sdk, queryKeys } from "../api/sdk";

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
      {/* One grid, so every source's name and view line up: the name,
          then its view as a dropdown, a chip, or a warning chip. */}
      <Box
        sx={{
          display: "grid",
          gridTemplateColumns: "max-content minmax(0, 320px)",
          columnGap: 1.5,
          rowGap: 1,
          alignItems: "center",
        }}
      >
        {sources.map((source) => {
          const nameId = `${ids}-${source.key}`;
          const testId = `viewer-source-${source.key}`;
          return (
            <React.Fragment key={source.key}>
              <Typography variant="body2" id={nameId}>
                {source.entityLabel}
              </Typography>
              <Box>
                {source.views.length > 1 ? (
                  <Select
                    fullWidth
                    value={source.effectiveViewId ?? ""}
                    options={source.views.map((v) => ({
                      value: v.id,
                      label: v.label,
                      icon: (
                        <Icon
                          name={IconName.Layers}
                          fontSize="small"
                          aria-hidden
                        />
                      ),
                    }))}
                    disabled={pendingKey === source.key}
                    onChange={(event) =>
                      onChoose(source.key, String(event.target.value))
                    }
                    helperText={
                      pendingKey === source.key ? "Saving…" : undefined
                    }
                    slotProps={{ select: { labelId: nameId } }}
                    data-testid={testId}
                  />
                ) : source.views.length === 1 ? (
                  <Chip
                    size="small"
                    variant="outlined"
                    icon={<Icon name={IconName.Layers} />}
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
              </Box>
            </React.Fragment>
          );
        })}
      </Box>
    </Stack>
  );
};

// ── Container ────────────────────────────────────────────────────────────

export interface ViewerSourcePickerProps {
  /** A pin that runs as each viewer. */
  pinId: string;
}

/**
 * #1248: the caller's sources for a pin that runs as each viewer, and
 * saving their choice of view for one. A choice changes what the pin shows
 * them, so it refreshes every pin query; a failure raises a toast, since
 * there's no dialog to hold it.
 */
export const ViewerSourcePicker: React.FC<ViewerSourcePickerProps> = ({
  pinId,
}) => {
  const sourcesQuery = sdk.portalResults.viewerSources(pinId);
  const chooseMutation = sdk.portalResults.chooseViewerSource(pinId);
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const handleChoose = (key: string, curatedViewId: string) => {
    setPendingKey(key);
    chooseMutation.mutate(
      { key, curatedViewId },
      {
        invalidate: [queryKeys.portalResults.root],
        toast: { error: "Couldn't change the view this pin reads." },
        onSettled: () => setPendingKey(null),
      }
    );
  };

  const sources = sourcesQuery.data?.sources ?? [];
  if (sources.length === 0) return null;
  return (
    <ViewerSourcePickerUI
      sources={sources}
      onChoose={handleChoose}
      pendingKey={pendingKey}
    />
  );
};
