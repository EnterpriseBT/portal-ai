import React from "react";

import CircularProgress from "@mui/material/CircularProgress";
import type { PinDefinerPreviewSide } from "@portalai/core/contracts";
import { DataTable, Stack, Typography } from "@portalai/core/ui";

/** The most columns a preview shows; the rest are named, not drawn. */
const MAX_COLUMNS = 6;

export interface PinDefinerPreviewSideUIProps {
  /** The side's heading ("Now", "After"), naming whose access it uses. */
  heading: string;
  /** The sample, or null while it loads. */
  side: PinDefinerPreviewSide | null;
}

/**
 * #1248: one side of a definer change preview: a sample of the pin's data
 * as one access reads it, a map's note, or that the access reads nothing.
 */
export const PinDefinerPreviewSideUI: React.FC<
  PinDefinerPreviewSideUIProps
> = ({ heading, side }) => {
  let body: React.ReactNode;
  if (!side) {
    body = <CircularProgress size={24} aria-label={`Loading ${heading}`} />;
  } else if (side.kind === "unavailable") {
    body = (
      <Typography variant="body2" data-testid="preview-side-unavailable">
        This access can&apos;t read this pin&apos;s data, so it would show no
        data.
      </Typography>
    );
  } else if (side.kind === "map") {
    body = (
      <Typography variant="body2" data-testid="preview-side-map">
        This pin is a map. It draws with this access once you confirm.
      </Typography>
    );
  } else if (side.rows.length === 0) {
    body = (
      <Typography variant="body2" data-testid="preview-side-empty">
        No rows.
      </Typography>
    );
  } else {
    const keys = Object.keys(side.rows[0]!);
    const shown = keys.slice(0, MAX_COLUMNS);
    body = (
      <Stack spacing={1}>
        <DataTable
          label={heading}
          columns={shown.map((key) => ({ key, label: key }))}
          rows={side.rows}
        />
        {(side.truncated || keys.length > shown.length) && (
          <Typography variant="caption" color="text.secondary">
            {side.truncated
              ? `Showing the first ${side.rows.length} rows. `
              : ""}
            {keys.length > shown.length
              ? `${keys.length - shown.length} more columns aren't shown.`
              : ""}
          </Typography>
        )}
      </Stack>
    );
  }
  return (
    <Stack spacing={1} sx={{ minWidth: 0, flex: 1 }}>
      <Typography variant="subtitle2" component="h3">
        {heading}
      </Typography>
      {body}
    </Stack>
  );
};
