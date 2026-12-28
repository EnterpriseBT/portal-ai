import React from "react";

import List from "@mui/material/List";
import ListItem from "@mui/material/ListItem";
import ListItemText from "@mui/material/ListItemText";
import { CircularProgress, Stack, Typography } from "@portalai/core/ui";

export interface ImpactSummaryUIProps {
  /** What the delete also removes; a zero count is left out. Null until known. */
  items: { count: number; label: string }[] | null;
  isLoading?: boolean;
}

/** What else a delete dialog's delete removes. */
export const ImpactSummaryUI: React.FC<ImpactSummaryUIProps> = ({
  items,
  isLoading,
}) => {
  if (isLoading) {
    return (
      <Stack direction="row" alignItems="center" spacing={1}>
        <CircularProgress size={16} />
        <Typography variant="body2" color="text.secondary">
          Checking associated data...
        </Typography>
      </Stack>
    );
  }

  if (!items) return null;

  const nonZeroItems = items.filter(({ count }) => count > 0);

  if (nonZeroItems.length === 0) {
    return (
      <Typography variant="body2" color="text.secondary">
        No associated data found.
      </Typography>
    );
  }

  return (
    <List dense disablePadding>
      {nonZeroItems.map(({ count, label }) => (
        <ListItem key={label} disableGutters sx={{ py: 0 }}>
          <ListItemText
            primary={`${count} ${label}`}
            slotProps={{ primary: { variant: "body2" } }}
          />
        </ListItem>
      ))}
    </List>
  );
};
