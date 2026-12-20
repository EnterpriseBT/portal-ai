import type React from "react";
import type { Dayjs } from "dayjs";
import { DesktopDateTimePicker } from "@mui/x-date-pickers/DesktopDateTimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";

import {
  INVALID_DATE,
  type PickerFieldBaseProps,
  type PickerFieldName,
} from "./DateField.js";
import { usePickerBlur, usePickerDraft } from "./use-picker-draft.util.js";
import { AdapterDayjsUtc, utcDayjs } from "./utc-date-adapter.util.js";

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
 * The UTC date and time a value names. A value without an offset is read
 * as UTC, as the API reads it; one with an offset (a stored
 * `…:00.000+00:00`) shows its instant in UTC, so saving it unchanged means
 * the same instant. A UTC Day.js date, never a local `Date`, so a time
 * missing from the browser's own clock (a daylight-saving gap) still shows
 * and edits as itself.
 */
const toDate = (value: string): Dayjs | null => {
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
  return utcDayjs(m[6] ? wall - offsetMinutes(m[6]) * 60_000 : wall);
};

/** An invalid date, for the draft hook to report an incomplete entry by. */
const INVALID_DAYJS = utcDayjs(Number.NaN);

const toValue = (date: Dayjs | null): string =>
  date === null
    ? ""
    : date.isValid()
      ? date.utc().format("YYYY-MM-DDTHH:mm")
      : INVALID_DATE;

export type DateTimeFieldProps = PickerFieldBaseProps &
  PickerFieldName & {
    /** A `YYYY-MM-DDTHH:mm` value, `""` for none, or `INVALID_DATE`. */
    value: string;
    /** Where an empty field's calendar opens: `YYYY-MM-DDTHH:mm` or `YYYY-MM-DD`; now otherwise. */
    referenceDate?: string;
  };

/**
 * A date and time typed section by section or picked from a calendar
 * (#1398), as the `YYYY-MM-DDTHH:mm` string a `datetime-local` input gave,
 * so callers' values don't change. It shows "01 Feb 2025 14:30 UTC" in
 * every locale. Incomplete or impossible input reports `INVALID_DATE` and keeps
 * what was typed.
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
  size,
  inputRef,
  ...rest
}) => {
  const { draft, handleChange, fieldRef, syncPartial } = usePickerDraft(
    value,
    toDate,
    toValue,
    onChange,
    INVALID_DAYJS
  );
  const { rootRef, popperId, handleBlur } = usePickerBlur(onBlur, syncPartial);

  return (
    <LocalizationProvider dateAdapter={AdapterDayjsUtc}>
      <DesktopDateTimePicker
        label={label}
        value={draft}
        onChange={(date) => handleChange(date as Dayjs | null)}
        // The time is UTC (the zone the API reads a value without one in),
        // so the field says so; "UTC" is a fixed part, never a section.
        format="DD MMM YYYY HH:mm [UTC]"
        timezone="UTC"
        ampm={false}
        disabled={disabled}
        referenceDate={
          referenceDate ? (toDate(referenceDate) ?? undefined) : undefined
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
              root: { onBlur: handleBlur, onKeyUp: syncPartial },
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
