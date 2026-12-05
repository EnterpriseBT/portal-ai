import React from "react";

import type { ColumnDataType } from "@portalai/core/models";
import Typography from "@mui/material/Typography";

import { HighlightedCode } from "./HighlightedCode.component";
import { Formatter } from "../utils/format.util";

// ── Types ────────────────────────────────────────────────────────────

export interface EntityRecordFieldValueProps {
  value: unknown;
  type: ColumnDataType;
  canonicalFormat?: string | null;
  /**
   * Names a JSON value's code block while it scrolls (a focusable region
   * needs a name), e.g. "meta value". Distinct per page.
   */
  label?: string;
}

// ── Component ────────────────────────────────────────────────────────

export const EntityRecordFieldValue: React.FC<EntityRecordFieldValueProps> = ({
  value,
  type,
  canonicalFormat,
  label = "Field value",
}) => {
  if (value == null) {
    return (
      <Typography variant="body2" color="text.disabled">
        —
      </Typography>
    );
  }

  if (type === "json" || type === "array" || type === "reference-array") {
    let parsed = value;
    if (typeof value === "string") {
      try {
        parsed = JSON.parse(value);
      } catch {
        // leave as-is if not valid JSON
      }
    }
    const text = JSON.stringify(parsed, null, 2);

    // #1220: highlighted like every other read-only code block, with the
    // same copy button and the theme's code colours.
    return (
      <HighlightedCode
        code={text}
        language="json"
        label={label}
        fontSize="0.8125rem"
      />
    );
  }

  return (
    <Typography variant="body2">
      {Formatter.format(value, type, { canonicalFormat })}
    </Typography>
  );
};
