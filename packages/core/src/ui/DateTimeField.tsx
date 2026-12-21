import type React from "react";
import { useState } from "react";
import type { Dayjs } from "dayjs";
import { DesktopDateTimePicker } from "@mui/x-date-pickers/DesktopDateTimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";

import {
  INVALID_DATE,
  type PickerFieldBaseProps,
  type PickerFieldName,
} from "./DateField.js";
import { usePickerBlur, usePickerDraft } from "./use-picker-draft.util.js";
import { zoneLabel, type DisplayZone } from "../utils/date-display.util.js";
import {
  AdapterDayjsWallTime,
  instantFromWallTime,
  wallTimeIn,
  zoneOffsetMinutes,
} from "./zoned-date-adapter.util.js";

/**
 * `YYYY-MM-DD`, then optionally a time (after `T` or a space), seconds and
 * an offset (`Z`, `+00`, `+0000` or `+00:00`): the forms a stored or
 * imported value takes.
 */
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}(?::?\d{2})?)?)?$/;

/** Minutes east of UTC that an offset names. */
const offsetMinutes = (offset: string): number => {
  if (offset === "Z") return 0;
  const digits = offset.slice(1).replace(":", "");
  const minutes =
    Number(digits.slice(0, 2)) * 60 + Number(digits.slice(2) || 0);
  return offset.startsWith("-") ? -minutes : minutes;
};

/**
 * The instant a value names (epoch ms), or null. A value with an offset
 * names its instant; one without (a legacy `YYYY-MM-DDTHH:mm`, an import)
 * is read as UTC, as the API reads it.
 */
const toInstant = (value: string): number | null => {
  const m = DATE_TIME.exec(value);
  if (!m) return null;
  const [year, month, day, hours, minutes] = m
    .slice(1, 6)
    .map((part) => Number(part ?? 0));
  // setUTCFullYear, not Date.UTC, which reads years 0-99 as 1900-1999.
  const check = new Date(0);
  check.setUTCFullYear(year, month - 1, day);
  check.setUTCHours(hours, minutes);
  const wall = check.getTime();
  // A date or time that doesn't exist (30 Feb, 24:10) rolls over; refuse it.
  if (
    check.getUTCFullYear() !== year ||
    check.getUTCMonth() !== month - 1 ||
    check.getUTCDate() !== day ||
    check.getUTCHours() !== hours ||
    check.getUTCMinutes() !== minutes
  ) {
    return null;
  }
  return m[6] ? wall - offsetMinutes(m[6]) * 60_000 : wall;
};

/** An invalid date, for the draft hook to report an incomplete entry by. */
const INVALID_DAYJS = wallTimeIn(Number.NaN, "UTC");

export type DateTimeFieldProps = PickerFieldBaseProps &
  PickerFieldName & {
    /**
     * ISO 8601 with an offset (`2026-12-21T14:30:00-05:00`), a legacy
     * zoneless `YYYY-MM-DDTHH:mm` (read as UTC), `""` for none, or
     * `INVALID_DATE`.
     */
    value: string;
    /** The zone the field shows and takes times in (#1407). */
    timeZone: DisplayZone;
    /** Where an empty field's calendar opens: `YYYY-MM-DDTHH:mm` or `YYYY-MM-DD`; now otherwise. */
    referenceDate?: string;
  };

/**
 * A date and time typed section by section or picked from a calendar
 * (#1398), in the zone it's given (#1407): "21 Dec 2026 14:30 EST" in every
 * locale. It reports ISO 8601 with that zone's offset
 * (`2026-12-21T14:30:00-05:00`), so the instant never depends on how the
 * API reads a zoneless value. Incomplete or impossible input reports
 * `INVALID_DATE` and keeps what was typed.
 */
export const DateTimeField: React.FC<DateTimeFieldProps> = ({
  label,
  "aria-label": ariaLabel,
  value,
  onChange,
  onBlur,
  required,
  disabled,
  error,
  helperText,
  fullWidth,
  referenceDate,
  timeZone,
  size,
  inputRef,
  ...rest
}) => {
  const tz = timeZone.timeZone;
  const [openedAt] = useState(() => Date.now());
  const toDate = (text: string): Dayjs | null => {
    const ms = toInstant(text);
    return ms === null ? null : wallTimeIn(ms, tz);
  };
  // A time in the hour the zone repeats stays in the occurrence the current
  // value is in, so editing another part never moves it an hour.
  const currentMs = toInstant(value);
  const currentOffset =
    currentMs === null ? undefined : zoneOffsetMinutes(currentMs, tz);
  const toValue = (date: Dayjs | null): string =>
    date === null
      ? ""
      : date.isValid()
        ? instantFromWallTime(date, tz, currentOffset)
        : INVALID_DATE;
  const { draft, handleChange, fieldRef, syncPartial } = usePickerDraft(
    value,
    toDate,
    toValue,
    onChange,
    INVALID_DAYJS
  );
  const { rootRef, popperId, handleBlur } = usePickerBlur(onBlur, syncPartial);
  // The field names its zone (EST or EDT, by the date shown). The label is
  // part of the picker's format, and a format change rebuilds the sections,
  // dropping a digit mid-entry, so it holds while the field has focus.
  const shownZone = zoneLabel(
    timeZone,
    draft?.isValid() ? instantFromWallTime(draft, tz, currentOffset) : undefined
  );
  const [heldLabel, setHeldLabel] = useState<string | null>(null);
  const shownLabel = heldLabel ?? shownZone;

  return (
    <LocalizationProvider dateAdapter={AdapterDayjsWallTime}>
      <DesktopDateTimePicker
        label={label}
        value={draft}
        onChange={(date) => handleChange(date as Dayjs | null)}
        // The field names its zone (EST or EDT, by the date shown); the
        // label is a fixed part, never a section.
        format={`DD MMM YYYY HH:mm [${shownLabel}]`}
        // The picker edits the zone's wall time as UTC (see
        // zoned-date-adapter.util.ts), so it runs in UTC.
        timezone="UTC"
        ampm={false}
        disabled={disabled}
        // An empty field's calendar opens at now in the field's zone.
        referenceDate={
          (referenceDate ? toDate(referenceDate) : null) ??
          wallTimeIn(openedAt, tz)
        }
        slotProps={{
          textField: {
            ref: rootRef,
            inputRef,
            required,
            error,
            helperText,
            fullWidth,
            size,
            slotProps: {
              // On the root, so leaving from the calendar button counts too.
              root: {
                onFocus: () => setHeldLabel((held) => held ?? shownZone),
                onBlur: (event: React.FocusEvent) => {
                  handleBlur(event);
                  if (!rootRef.current?.contains(event.relatedTarget as Node))
                    setHeldLabel(null);
                },
                onKeyUp: syncPartial,
              },
              // The section group carries the name when there's no label.
              ...(ariaLabel ? { input: { "aria-label": ariaLabel } } : {}),
            },
            ...rest,
          },
          field: { fieldRef },
          // A field named only by aria-label has no label for the calendar
          // dialog to point at, so the dialog takes the same name.
          popper: {
            id: popperId,
            ...(ariaLabel ? { "aria-label": ariaLabel } : {}),
          },
        }}
      />
    </LocalizationProvider>
  );
};
