/**
 * Optional per-endpoint sync limits (#1164): stop after a number of pages
 * or records. A sync that reaches one keeps what it imported. Rendered
 * under every pagination strategy by `PaginationFieldsUI`; pure UI.
 */

import React from "react";

import TextField from "@mui/material/TextField";
import { Stack, Typography } from "@portalai/core/ui";

import { blurUnlessDialogControl } from "../../utils/dialog-blur.util";

export type PaginationLimitField = "maxPages" | "maxRecords";

export interface PaginationLimitsFieldsUIProps {
  /** As typed; blank is no limit. */
  maxPages: string;
  maxRecords: string;
  onChange: (field: PaginationLimitField, value: string) => void;
  onBlur: (field: PaginationLimitField) => void;
  errors: Partial<Record<PaginationLimitField, string>>;
  touched: Partial<Record<PaginationLimitField, boolean>>;
  /** False for a single-page endpoint, which only takes a record limit. */
  showMaxPages: boolean;
}

export const PaginationLimitsFieldsUI: React.FC<
  PaginationLimitsFieldsUIProps
> = ({
  maxPages,
  maxRecords,
  onChange,
  onBlur,
  errors,
  touched,
  showMaxPages,
}) => {
  const field = (
    name: PaginationLimitField,
    label: string,
    value: string,
    hint: string
  ) => {
    const invalid = !!touched[name] && !!errors[name];
    return (
      <TextField
        label={label}
        value={value}
        onChange={(e: React.ChangeEvent<HTMLInputElement>) =>
          onChange(name, e.target.value)
        }
        onBlur={blurUnlessDialogControl(() => onBlur(name))}
        fullWidth
        error={invalid}
        helperText={(touched[name] && errors[name]) || hint}
        slotProps={{
          htmlInput: { "aria-invalid": invalid, inputMode: "numeric" },
        }}
      />
    );
  };

  return (
    <Stack spacing={1.5} data-testid="pagination-limits">
      <Typography variant="body2" component="p">
        Sync limits (optional)
      </Typography>
      <Stack direction={{ xs: "column", sm: "row" }} spacing={2}>
        {showMaxPages
          ? field(
              "maxPages",
              "Max pages",
              maxPages,
              "Stop after this many pages (up to 1,000). The sync keeps what it imported."
            )
          : null}
        {field(
          "maxRecords",
          "Max records",
          maxRecords,
          "Stop after this many records (up to 1,000,000)."
        )}
      </Stack>
    </Stack>
  );
};
