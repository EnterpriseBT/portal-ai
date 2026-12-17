import React from "react";

import Box from "@mui/material/Box";
import type { ButtonProps as MuiButtonProps } from "@mui/material/Button";
import Typography from "@mui/material/Typography";

import type { ActionGate } from "./ActionGate.js";
import { GatedButton } from "./GatedButton.js";
import { Icon, type IconName } from "./Icon.js";
import { StatusMessage } from "./StatusMessage.js";

export interface BulkActionBarItem {
  id: string;
  label: string;
  icon: IconName;
  /** MUI button colour, as `ActionSuiteItem` takes it: "error" for a delete. Default "primary". */
  color?: MuiButtonProps["color"];
  /** Permission, plan or state, decided by the app (#688). */
  gate: ActionGate;
  onSelect: () => void;
}

export interface BulkActionBarProps {
  /** Rows selected; the matching total when `allMatching`. */
  count: number;
  /** Every row matching the list's filter is selected (#1304). */
  allMatching: boolean;
  actions: BulkActionBarItem[];
  /** A slot after the actions, for "Export selected" (#912). */
  trailing?: React.ReactNode;
  onClear: () => void;
  /** An action is starting: every action reads as unavailable meanwhile. */
  pending?: boolean;
}

const countFormat = new Intl.NumberFormat("en-US");

/** What the bar says about the selection, visibly and to a screen reader. */
export const bulkSelectionSummary = (
  count: number,
  allMatching: boolean
): string =>
  count === 0
    ? ""
    : allMatching
      ? `All ${countFormat.format(count)} selected`
      : `${countFormat.format(count)} selected`;

/**
 * The actions for a table's selected rows (#1304): the count, the actions the
 * caller passes (each through its gate) and a trailing slot. Mount it for the
 * table's lifetime: with nothing selected it renders only its live region, so
 * the first selection is announced.
 */
export const BulkActionBar: React.FC<BulkActionBarProps> = ({
  count,
  allMatching,
  actions,
  trailing,
  onClear,
  pending = false,
}) => {
  const summary = bulkSelectionSummary(count, allMatching);
  return (
    <>
      <StatusMessage visuallyHidden message={summary} />
      {count > 0 && (
        <Box
          sx={{
            display: "flex",
            flexWrap: "wrap",
            alignItems: "center",
            gap: 1,
            py: 1,
          }}
        >
          <Typography variant="body2" aria-hidden="true">
            {summary}
          </Typography>
          {actions.map((a) => (
            <GatedButton
              key={a.id}
              size="small"
              variant="outlined"
              color={a.color ?? "primary"}
              startIcon={<Icon name={a.icon} fontSize="small" />}
              gate={pending ? { kind: "disable", reason: "Starting…" } : a.gate}
              onClick={a.onSelect}
            >
              {a.label}
            </GatedButton>
          ))}
          {trailing}
          <GatedButton size="small" variant="text" onClick={onClear}>
            Clear selection
          </GatedButton>
        </Box>
      )}
    </>
  );
};

export default BulkActionBar;
