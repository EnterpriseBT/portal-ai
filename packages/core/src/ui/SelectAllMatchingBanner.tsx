import React from "react";

import Box from "@mui/material/Box";
import Typography from "@mui/material/Typography";

import { Button } from "./Button.js";
import { Icon, IconName } from "./Icon.js";

export interface SelectAllMatchingBannerProps {
  /** Selectable rows on the loaded page. */
  pageCount: number;
  /** Rows matching the list's current filter and search. */
  totalMatching: number;
  allMatching: boolean;
  onSelectAllMatching: () => void;
  onClear: () => void;
}

const countFormat = new Intl.NumberFormat("en-US");

/**
 * Offered once the whole page is selected (#1304): extend the selection to
 * every row matching the list's filter, so a bulk action isn't limited to one
 * page. Renders nothing when the page already holds every match. The caller
 * shows it only while the page is fully selected.
 */
export const SelectAllMatchingBanner: React.FC<
  SelectAllMatchingBannerProps
> = ({
  pageCount,
  totalMatching,
  allMatching,
  onSelectAllMatching,
  onClear,
}) => {
  if (totalMatching <= pageCount) return null;
  const total = countFormat.format(totalMatching);
  return (
    <Box
      sx={{
        display: "flex",
        flexWrap: "wrap",
        alignItems: "center",
        gap: 1,
        py: 0.5,
      }}
    >
      <Typography variant="body2">
        {allMatching
          ? `All ${total} matching are selected.`
          : `All ${countFormat.format(pageCount)} on this page are selected.`}
      </Typography>
      {allMatching ? (
        <Button
          size="small"
          variant="text"
          startIcon={<Icon name={IconName.Close} fontSize="small" />}
          onClick={onClear}
        >
          Clear selection
        </Button>
      ) : (
        <Button size="small" variant="text" onClick={onSelectAllMatching}>
          {`Select all ${total} matching`}
        </Button>
      )}
    </Box>
  );
};

export default SelectAllMatchingBanner;
