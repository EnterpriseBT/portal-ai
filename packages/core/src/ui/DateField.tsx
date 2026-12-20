import type React from "react";
import { format, isValid, parseISO } from "date-fns";
import { AdapterDateFns } from "@mui/x-date-pickers/AdapterDateFns";
import { DesktopDatePicker } from "@mui/x-date-pickers/DesktopDatePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";

import { usePickerBlur, usePickerDraft } from "./use-picker-draft.util.js";

/** What a DateField reports while its typed date is incomplete or not real,
 *  so a form's validation can say so rather than treating it as empty. */
export const INVALID_DATE = "invalid";

const ISO_DATE = /^\d{4}-\d{2}-\d{2}$/;

const toDate = (value: string): Date | null => {
  if (!ISO_DATE.test(value)) return null;
  const date = parseISO(value);
  return isValid(date) ? date : null;
};

const toValue = (date: Date | null): string =>
  date === null
    ? ""
    : isValid(date)
      ? format(date, "yyyy-MM-dd")
      : INVALID_DATE;

/** How a picker field is named: a visible label, or only an accessible name. */
export type PickerFieldName =
  | { label: string; "aria-label"?: never }
  | { label?: never; "aria-label": string };

/** The props `DateField` and `DateTimeField` share (#1398). */
export interface PickerFieldBaseProps {
  value: string;
  onChange: (value: string) => void;
  /** Fires only when focus leaves the field's sections and its calendar. */
  onBlur?: React.FocusEventHandler;
  required?: boolean;
  disabled?: boolean;
  error?: boolean;
  helperText?: React.ReactNode;
  fullWidth?: boolean;
  size?: "small" | "medium";
  /** Focusing it puts the caret in the field's first section. */
  inputRef?: React.Ref<HTMLInputElement>;
  [key: `data-${string}`]: string;
}

export type DateFieldProps = PickerFieldBaseProps &
  PickerFieldName & {
    /** A `YYYY-MM-DD` date, `""` for none, or `INVALID_DATE`. */
    value: string;
    /** The earliest and latest dates the calendar offers, `YYYY-MM-DD`. */
    minDate?: string;
    maxDate?: string;
    /** Where an empty field's calendar opens, `YYYY-MM-DD`; today otherwise. */
    referenceDate?: string;
  };

/**
 * A date typed day by day or picked from a calendar (#1350), as a
 * `YYYY-MM-DD` string so it drops into a form whose values are strings. It
 * shows dates as "01 Feb 2025", which reads the same in every locale. A typed
 * date that isn't complete or real reports `INVALID_DATE`, and keeps what was
 * typed.
 */
export const DateField: React.FC<DateFieldProps> = ({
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
  minDate,
  maxDate,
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
    new Date(Number.NaN)
  );
  const { rootRef, popperId, handleBlur } = usePickerBlur(onBlur, syncPartial);

  return (
    <LocalizationProvider dateAdapter={AdapterDateFns}>
      <DesktopDatePicker
        label={label}
        value={draft}
        onChange={(date) => handleChange(date as Date | null)}
        format="dd MMM yyyy"
        disabled={disabled}
        minDate={minDate ? (toDate(minDate) ?? undefined) : undefined}
        maxDate={maxDate ? (toDate(maxDate) ?? undefined) : undefined}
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
