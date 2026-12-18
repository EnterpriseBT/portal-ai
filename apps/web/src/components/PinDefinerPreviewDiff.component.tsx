import React from "react";

import CircularProgress from "@mui/material/CircularProgress";
import FiberManualRecordIcon from "@mui/icons-material/FiberManualRecord";
import type { PinDefinerPreviewSide } from "@portalai/core/contracts";
import { DataTable, Stack, Typography } from "@portalai/core/ui";
import type { DataTableRowTone } from "@portalai/core/ui";

import {
  diffPreviewSamples,
  type PreviewPresence,
} from "../utils/pin-preview-diff.util";

/** The most data columns a preview draws; the rest are counted. */
const MAX_COLUMNS = 6;

/** The table's own column for where each row shows. */
const PRESENCE_KEY = "__pinPreviewPresence";

const PRESENCE: Record<
  PreviewPresence,
  {
    /** The legend's words: the row's visibility under the pending access,
     *  by its name. */
    label: (newName: string) => string;
    /** The row's own words, short under the Visibility column. */
    rowLabel: (newName: string) => string;
    tone: DataTableRowTone;
    color: "success" | "info" | "error";
  }
> = {
  after: {
    label: (newName) => `Visible to ${newName} only`,
    rowLabel: (newName) => `${capitalize(newName)} only`,
    tone: "success",
    color: "success",
  },
  both: {
    label: () => "Visible to both",
    rowLabel: () => "Both",
    tone: "info",
    color: "info",
  },
  now: {
    label: (newName) => `Not visible to ${newName}`,
    rowLabel: (newName) => `Not visible to ${newName}`,
    tone: "error",
    color: "error",
  },
};

/** "you only" starts a cell, so it reads "You only". */
const capitalize = (text: string) =>
  text.charAt(0).toUpperCase() + text.slice(1);

const ORDER: PreviewPresence[] = ["after", "both", "now"];

export interface PinDefinerPreviewDiffUIProps {
  /** The sample as the pin reads now; null while it loads. */
  now: PinDefinerPreviewSide | null;
  /** The sample as it would read after the change; null while it loads. */
  after: PinDefinerPreviewSide | null;
  /** The change is to each viewer: the after sample is the caller's own. */
  toEachViewer: boolean;
  /** The pending access, as the labels name it ("West region sales", or
   *  "you" for the caller's own access and for each viewer). */
  newName: string;
}

/**
 * #1248: a definer change's two samples as one table, each row tinted by
 * where it shows: visible to the new access only (green), to both (blue),
 * or not to the new access (red). The colour is never the only cue: a leading column names it,
 * and a legend explains the dots.
 */
export const PinDefinerPreviewDiffUI: React.FC<
  PinDefinerPreviewDiffUIProps
> = ({ now, after, toEachViewer, newName }) => {
  if (!now || !after) {
    return <CircularProgress size={24} aria-label="Loading the preview" />;
  }
  if (now.kind === "map" || after.kind === "map") {
    return (
      <Typography variant="body2" data-testid="preview-map">
        This pin is a map, so there&apos;s no table to compare. It draws with
        the new access once you confirm.
      </Typography>
    );
  }
  const nowRows = now.kind === "rows" ? now : null;
  const afterRows = after.kind === "rows" ? after : null;
  const notes: string[] = [];
  if (!nowRows) notes.push("Now, this pin shows no data.");
  if (!afterRows) {
    notes.push(
      toEachViewer
        ? "You can't read this data yourself. Each reader who can will see theirs."
        : "After the change, this pin would show no data."
    );
  }
  const diff = diffPreviewSamples(nowRows, afterRows);
  const shown = diff.columns.slice(0, MAX_COLUMNS);
  const hidden = diff.columns.length - shown.length;
  const counts = Object.fromEntries(
    ORDER.map((p) => [p, diff.rows.filter((r) => r.presence === p).length])
  ) as Record<PreviewPresence, number>;

  return (
    <Stack spacing={1.5}>
      {notes.map((note) => (
        <Typography key={note} variant="body2" data-testid="preview-note">
          {note}
        </Typography>
      ))}
      {diff.rows.length === 0 ? (
        nowRows &&
        afterRows && (
          <Typography variant="body2" data-testid="preview-empty">
            No rows either way.
          </Typography>
        )
      ) : (
        <>
          <Stack
            component="ul"
            direction="row"
            flexWrap="wrap"
            columnGap={2}
            rowGap={0.5}
            aria-label="Legend"
            data-testid="preview-legend"
            sx={{ listStyle: "none", m: 0, p: 0 }}
          >
            {ORDER.map((p) => (
              <Stack
                component="li"
                key={p}
                direction="row"
                spacing={0.5}
                alignItems="center"
              >
                <FiberManualRecordIcon
                  aria-hidden
                  fontSize="inherit"
                  color={PRESENCE[p].color}
                />
                <Typography variant="caption">
                  {PRESENCE[p].label(newName)} ({counts[p]})
                </Typography>
              </Stack>
            ))}
          </Stack>
          <DataTable
            label={
              toEachViewer
                ? "Sample rows now and as you'd see them"
                : "Sample rows now and after the change"
            }
            columns={[
              {
                key: PRESENCE_KEY,
                label: "Visibility",
                render: (value) => {
                  const p = PRESENCE[value as PreviewPresence];
                  return (
                    <Stack direction="row" spacing={0.5} alignItems="center">
                      <FiberManualRecordIcon
                        aria-hidden
                        fontSize="inherit"
                        color={p.color}
                      />
                      <span>{p.rowLabel(newName)}</span>
                    </Stack>
                  );
                },
              },
              ...shown.map((key) => ({ key, label: key })),
            ]}
            rows={diff.rows.map(({ row, presence }) => ({
              ...row,
              [PRESENCE_KEY]: presence,
            }))}
            rowTone={(row) =>
              PRESENCE[row[PRESENCE_KEY] as PreviewPresence].tone
            }
          />
          {(diff.partial || hidden > 0) && (
            <Typography variant="caption" color="text.secondary">
              {diff.partial
                ? "Each sample is its first rows, so a row marked on one side may be in both. "
                : ""}
              {hidden > 0 ? `${hidden} more columns aren't shown.` : ""}
            </Typography>
          )}
        </>
      )}
    </Stack>
  );
};
