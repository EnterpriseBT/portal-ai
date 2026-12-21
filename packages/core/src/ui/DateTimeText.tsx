import React from "react";
import Tooltip from "@mui/material/Tooltip";

import {
  formatInstant,
  formatInstantWithZone,
  formatRelative,
  instantEpoch,
  zoneLabel,
  type DisplayZone,
  type InstantInput,
  type InstantPrecision,
} from "../utils/date-display.util.js";

export interface DateTimeTextProps {
  /** The instant: a `Date`, epoch ms, or an ISO 8601 string with `Z` or an offset. */
  value: InstantInput;
  /** The zone the surface shows it in (#1407). */
  zone: DisplayZone;
  /** Default `"minute"`. */
  precision?: InstantPrecision;
  /**
   * - `absolute` (default): the time with its zone inline.
   * - `relative`: "5m ago"; the full time and zone on hover or focus.
   * - `absolute-bare`: the time alone, under a column header that names
   *   the zone; the full time and zone on hover or focus.
   */
  variant?: "absolute" | "relative" | "absolute-bare";
  /** "Now" for `relative`, for tests. Defaults to the current time. */
  nowMs?: number;
}

/**
 * One instant, shown by the app's one rule (#1407): the fixed format, in
 * the zone its surface uses, and the zone always visible or one hover or
 * focus away. The hover detail sits on a focusable `<time>`, so a
 * keyboard reaches it too. A value that isn't an instant shows as it came.
 */
export const DateTimeText: React.FC<DateTimeTextProps> = ({
  value,
  zone,
  precision = "minute",
  variant = "absolute",
  nowMs,
}) => {
  const ms = instantEpoch(value);
  if (ms === null) return <>{String(value)}</>;
  const dateTime = new Date(ms).toISOString();

  if (variant === "absolute") {
    return (
      <time dateTime={dateTime}>
        {formatInstant(ms, zone, precision)} {zoneLabel(zone, ms)}
      </time>
    );
  }

  const text =
    variant === "relative"
      ? formatRelative(ms, nowMs)
      : formatInstant(ms, zone, precision);
  return (
    <Tooltip title={formatInstantWithZone(ms, zone, "second")}>
      <time dateTime={dateTime} tabIndex={0}>
        {text}
      </time>
    </Tooltip>
  );
};

export default DateTimeText;
