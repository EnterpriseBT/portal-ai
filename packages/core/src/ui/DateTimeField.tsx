import type React from "react";
import { format, isValid } from "date-fns";
import { AdapterDateFns } from "@mui/x-date-pickers/AdapterDateFns";
import { DesktopDateTimePicker } from "@mui/x-date-pickers/DesktopDateTimePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";

import {
  INVALID_DATE,
  type PickerFieldBaseProps,
  type PickerFieldName,
} from "./DateField.js";
import { usePickerBlur, usePickerDraft } from "./use-picker-draft.util.js";

/** `YYYY-MM-DD`, then optionally `THH:mm`, seconds and an offset. */
const DATE_TIME =
  /^(\d{4})-(\d{2})-(\d{2})(?:T(\d{2}):(\d{2})(?::\d{2}(?:\.\d+)?)?(Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * The wall-clock date a value names. A stored value carries an offset
 * (`…:00.000+00:00`): it shows in UTC, the zone the API reads a value
 * without one in, so saving it unchanged means the same instant.
 */
const toDate = (value: string): Date | null => {
  const m = DATE_TIME.exec(value);
  if (!m) return null;
  if (m[6]) {
    const instant = new Date(value);
    if (!isValid(instant)) return null;
    return new Date(
      instant.getUTCFullYear(),
      instant.getUTCMonth(),
      instant.getUTCDate(),
      instant.getUTCHours(),
      instant.getUTCMinutes()
    );
  }
  const [year, month, day, hours, minutes] = m
    .slice(1, 6)
    .map((part) => Number(part ?? 0));
  const date = new Date(year, month - 1, day, hours, minutes);
  // A date that doesn't exist (30 Feb) rolls over; refuse it instead.
  return date.getFullYear() === year &&
    date.getMonth() === month - 1 &&
    date.getDate() === day &&
    date.getHours() === hours &&
    date.getMinutes() === minutes
    ? date
    : null;
};

const toValue = (date: Date | null): string =>
  date === null
    ? ""
    : isValid(date)
      ? format(date, "yyyy-MM-dd'T'HH:mm")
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
    onChange
  );
  const { rootRef, popperId, handleBlur } = usePickerBlur(onBlur, syncPartial);

  return (
    <LocalizationProvider dateAdapter={AdapterDateFns}>
      <DesktopDateTimePicker
        label={label}
        value={draft}
        onChange={handleChange}
        // The time is UTC (the zone the API reads a value without one in),
        // so the field says so; "UTC" is a fixed part, never a section.
        format="dd MMM yyyy HH:mm 'UTC'"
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
