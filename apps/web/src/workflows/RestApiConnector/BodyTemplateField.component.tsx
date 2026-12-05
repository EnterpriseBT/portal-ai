/**
 * Pure UI sub-field rendered inside `ApiEndpointForm` when the method
 * is `POST`. A multi-line textarea for the request body template with
 * a hint tooltip listing the closed variable set ({{cursor}} +
 * {{pageNumber}}).
 *
 * Pure presentational: state + validation live in the workflow
 * container.
 */

import React from "react";

import Tooltip from "@mui/material/Tooltip";
import { Stack, Typography } from "@portalai/core/ui";

import { CodeFieldUI } from "../../components/CodeField.component";
import { blurUnlessDialogControl } from "../../utils/dialog-blur.util";

export interface BodyTemplateFieldUIProps {
  value: string;
  onChange: (value: string) => void;
  onBlur?: () => void;
  error?: string;
  touched?: boolean;
}

export const BodyTemplateFieldUI: React.FC<BodyTemplateFieldUIProps> = ({
  value,
  onChange,
  onBlur,
  error,
  touched,
}) => (
  <Stack spacing={0.5}>
    <Stack direction="row" alignItems="center" spacing={1}>
      <Typography variant="body2">Request body template</Typography>
      <Tooltip
        title={
          "Available template variables: {{cursor}}, {{pageNumber}}. " +
          "Other {{...}} placeholders will be rejected on save."
        }
      >
        <Typography
          variant="caption"
          sx={{ cursor: "help", color: "text.secondary" }}
          aria-label="Template variables hint"
        >
          (?)
        </Typography>
      </Tooltip>
    </Stack>
    {/* #1220: highlighted, with Format; an unquoted {{pageNumber}} stays unquoted. */}
    <CodeFieldUI
      copyable
      aria-label="Body template"
      language="json-template"
      minRows={3}
      value={value}
      onChange={onChange}
      onBlur={blurUnlessDialogControl(() => onBlur?.())}
      placeholder='{"page":{{pageNumber}},"size":50}'
      error={touched && !!error}
      helperText={touched && error}
    />
  </Stack>
);
