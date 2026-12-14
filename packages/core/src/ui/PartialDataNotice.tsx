import React from "react";
import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import { StatusMessage } from "./StatusMessage.js";

export interface PartialDataNoticeProps {
  /** From `partialDataNote`; undefined leaves the reserved line empty. */
  message?: string;
  "data-testid"?: string;
}

/**
 * Says a view holds only part of its result (#1267). The line keeps its
 * height while empty (the theme's `[data-partial-data-notice]` rule), so the
 * layout doesn't shift when the message arrives. The visible caption is
 * hidden from assistive tech; a status region mounted for the notice's
 * lifetime carries the same text, so the change is announced once.
 */
export const PartialDataNotice: React.FC<PartialDataNoticeProps> = ({
  message,
  "data-testid": testId,
}) => (
  <Box data-partial-data-notice="" data-testid={testId}>
    <Typography variant="body2" component="p" aria-hidden="true">
      {message}
    </Typography>
    <StatusMessage visuallyHidden message={message} />
  </Box>
);

export default PartialDataNotice;
