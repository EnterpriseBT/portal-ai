import React from "react";
import Alert from "@mui/material/Alert";

import { Typography } from "@portalai/core/ui";

/**
 * #1458: shown for a region that holds only its header. A labelled region
 * rather than an alert role, like the #1009 overhang notice, since it
 * describes the region instead of announcing a change.
 */
export const HeaderOnlyRegionNoticeUI: React.FC = () => (
  <Alert severity="warning" role="region" aria-label="Header only">
    <Typography variant="body2">
      This region holds only its header, so it has no records. Rows added to the
      source later won&apos;t be read unless you draw the region larger or set
      its Extent to grow.
    </Typography>
  </Alert>
);
