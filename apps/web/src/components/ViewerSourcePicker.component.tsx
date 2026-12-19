import React, { useEffect, useId, useRef, useState } from "react";

import Box from "@mui/material/Box";
import Chip from "@mui/material/Chip";
import type { PinViewerSourceState } from "@portalai/core/contracts";
import { Icon, IconName, Select, Stack, Typography } from "@portalai/core/ui";

import { sdk, queryKeys } from "../api/sdk";

export interface ViewerSourcePickerUIProps {
  /** Each source of the pin, with the caller's views of it. */
  sources: PinViewerSourceState[];
  /** Records the caller's choice of view for one source. #1389: null
   *  chooses the whole entity, on a pin of a view or an entity. */
  onChoose: (key: string, curatedViewId: string | null) => void;
  /** The source whose choice is saving. */
  pendingKey?: string | null;
}

/** The Select value standing for the whole entity (#1389). */
const WHOLE_ENTITY = "__entity__";

/**
 * #1248: for a pin that runs as each viewer, which of the caller's own
 * views each of its sources reads from. One row per source: its data's
 * name, then a choice among several views, the one view as a chip, or a
 * warning chip when there's none.
 *
 * #1389: on a pin of a view or an entity, the one source is the reader's
 * base: "All of <entity>" when they read the entity, then their views of it
 * that have every column the pin's filter uses.
 */
export const ViewerSourcePickerUI: React.FC<ViewerSourcePickerUIProps> = ({
  sources,
  onChoose,
  pendingKey = null,
}) => {
  const ids = useId();
  const ofSource = sources.some((s) => s.entityReadable !== undefined);
  return (
    <Stack spacing={1} data-testid="viewer-source-picker">
      <Typography variant="subtitle2" component="h3">
        Your data comes from
      </Typography>
      <Typography variant="caption" color="text.secondary">
        {ofSource
          ? "This pin shows its rows among the ones you can read. Only views with every column its filter uses are offered."
          : "Only views you can read that have every column this pin uses are offered."}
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
          const options = [
            ...(source.entityReadable
              ? [
                  {
                    value: WHOLE_ENTITY,
                    label: `All of ${source.entityLabel}`,
                    icon: (
                      <Icon
                        name={IconName.DataObject}
                        fontSize="small"
                        aria-hidden
                      />
                    ),
                  },
                ]
              : []),
            ...source.views.map((v) => ({
              value: v.id,
              label: v.label,
              icon: (
                <Icon name={IconName.Layers} fontSize="small" aria-hidden />
              ),
            })),
          ];
          const value =
            source.effectiveViewId ??
            (source.entityReadable ? WHOLE_ENTITY : "");
          return (
            <React.Fragment key={source.key}>
              <Typography variant="body2" id={nameId}>
                {source.entityLabel}
              </Typography>
              <Box>
                {options.length > 1 ? (
                  <Select
                    fullWidth
                    value={value}
                    options={options}
                    disabled={pendingKey === source.key}
                    onChange={(event) => {
                      const picked = String(event.target.value);
                      onChoose(
                        source.key,
                        picked === WHOLE_ENTITY ? null : picked
                      );
                    }}
                    helperText={
                      pendingKey === source.key ? "Saving…" : undefined
                    }
                    slotProps={{ select: { labelId: nameId } }}
                    data-testid={testId}
                  />
                ) : options.length === 1 ? (
                  <Chip
                    size="small"
                    variant="outlined"
                    icon={options[0]!.icon}
                    label={options[0]!.label}
                    aria-describedby={nameId}
                    data-testid={testId}
                  />
                ) : (
                  <Chip
                    size="small"
                    variant="outlined"
                    color="warning"
                    icon={<Icon name={IconName.Warning} />}
                    label={
                      source.entityReadable === false
                        ? `You can't read any of ${source.entityLabel}`
                        : "No view you can read"
                    }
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
  // #1389: the pin's data, as the page reads it (this observer never fetches
  // on its own). Each time it answers again (Refresh, a refetch), the
  // reader's views may have changed under them (a share revoked, a column
  // dropped), so the list is read again rather than naming a view they lost.
  const dataQuery = sdk.portalResults.data(pinId, { enabled: false });
  const answeredAt = `${dataQuery.dataUpdatedAt}:${dataQuery.errorUpdatedAt}`;
  const lastAnsweredAt = useRef(answeredAt);
  const { refetch: refetchSources } = sourcesQuery;
  useEffect(() => {
    if (lastAnsweredAt.current === answeredAt) return;
    lastAnsweredAt.current = answeredAt;
    void refetchSources();
  }, [answeredAt, refetchSources]);
  const chooseMutation = sdk.portalResults.chooseViewerSource(pinId);
  const [pendingKey, setPendingKey] = useState<string | null>(null);

  const handleChoose = (key: string, curatedViewId: string | null) => {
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
