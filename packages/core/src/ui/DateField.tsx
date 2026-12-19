import React, { useState } from "react";
import { format, isValid, parseISO } from "date-fns";
import { AdapterDateFns } from "@mui/x-date-pickers/AdapterDateFns";
import { DesktopDatePicker } from "@mui/x-date-pickers/DesktopDatePicker";
import { LocalizationProvider } from "@mui/x-date-pickers/LocalizationProvider";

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

export interface DateFieldProps {
  label: string;
  /** A `YYYY-MM-DD` date, `""` for none, or `INVALID_DATE`. */
  value: string;
  onChange: (value: string) => void;
  onBlur?: React.FocusEventHandler;
  required?: boolean;
  disabled?: boolean;
  error?: boolean;
  helperText?: React.ReactNode;
  fullWidth?: boolean;
  /** The earliest and latest dates the calendar offers, `YYYY-MM-DD`. */
  minDate?: string;
  maxDate?: string;
  /** Where an empty field's calendar opens, `YYYY-MM-DD`; today otherwise. */
  referenceDate?: string;
  size?: "small" | "medium";
  [key: `data-${string}`]: string;
}

/**
 * A date typed day by day or picked from a calendar (#1350), as a
 * `YYYY-MM-DD` string so it drops into a form whose values are strings. It
 * shows dates as "01 Feb 2025", which reads the same in every locale. A typed
 * date that isn't complete or real reports `INVALID_DATE`, and keeps what was
 * typed.
 */
export const DateField: React.FC<DateFieldProps> = ({
  label,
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
  ...rest
}) => {
  // The picker's own value, which may be an Invalid Date mid-typing: handing
  // it back as null would clear the sections being typed.
  const [draft, setDraft] = useState<Date | null>(() => toDate(value));
  // A value set from outside replaces the draft, unless it's the one the
  // draft reported.
  const [received, setReceived] = useState(value);
  if (value !== received) {
    setReceived(value);
    if (toValue(draft) !== value) setDraft(toDate(value));
  }

  const handleChange = (date: Date | null) => {
    setDraft(date);
    const next = toValue(date);
    if (next !== value) onChange(next);
  };

  return (
    <LocalizationProvider dateAdapter={AdapterDateFns}>
      <DesktopDatePicker
        label={label}
        value={draft}
        onChange={handleChange}
        format="dd MMM yyyy"
        disabled={disabled}
        minDate={minDate ? (toDate(minDate) ?? undefined) : undefined}
        maxDate={maxDate ? (toDate(maxDate) ?? undefined) : undefined}
        referenceDate={
          referenceDate ? (toDate(referenceDate) ?? undefined) : undefined
        }
        slotProps={{
          textField: {
            required,
            error,
            helperText,
            fullWidth,
            size,
            onBlur,
            ...rest,
          },
        }}
      />
    </LocalizationProvider>
  );
};
