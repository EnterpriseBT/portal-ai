import React from "react";

import type { ColumnDataType } from "@portalai/core/models";
import { CalendarDateText, DateTimeText, NumberText } from "@portalai/core/ui";
import {
  datetimeFieldInstant,
  type DisplayZone,
  type NumberDisplay,
} from "@portalai/core/utils";
import Typography from "@mui/material/Typography";

import { HighlightedCode } from "./HighlightedCode.component";
import { Formatter } from "../utils/format.util";

// ── Types ────────────────────────────────────────────────────────────

export interface EntityRecordFieldValueProps {
  value: unknown;
  type: ColumnDataType;
  canonicalFormat?: string | null;
  /** A `number` column's decimal places and unit (#1349). */
  display?: NumberDisplay;
  /** The zone a `datetime` shows in, with its label (#1407). */
  zone: DisplayZone;
  /**
   * Names a JSON value's code block while it scrolls (a focusable region
   * needs a name), e.g. "meta value". Distinct per page.
   */
  label?: string;
}

const NO_DISPLAY: NumberDisplay = { scale: null, unit: null };

// ── Component ────────────────────────────────────────────────────────

export const EntityRecordFieldValue: React.FC<EntityRecordFieldValueProps> = ({
  value,
  type,
  canonicalFormat,
  display,
  zone,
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

  // #1407: a datetime shows in the viewer's zone with the zone; a date is
  // a calendar day shown as written.
  if (
    type === "datetime" &&
    (typeof value === "string" || typeof value === "number")
  ) {
    return (
      <Typography variant="body2">
        <DateTimeText value={datetimeFieldInstant(value)} zone={zone} />
      </Typography>
    );
  }
  // #1349: a number shows with its column's places and unit, a currency
  // also naming itself to screen readers.
  if (
    type === "number" &&
    (typeof value === "string" || typeof value === "number")
  ) {
    return (
      <Typography variant="body2">
        <NumberText value={value} display={display ?? NO_DISPLAY} />
      </Typography>
    );
  }
  if (type === "date" && typeof value === "string") {
    return (
      <Typography variant="body2">
        <CalendarDateText value={value} />
      </Typography>
    );
  }

  return (
    <Typography variant="body2">
      {Formatter.format(value, type, { canonicalFormat, zone })}
    </Typography>
  );
};
