import type React from "react";
import { useId, useRef, useState } from "react";

/**
 * The picker's own value for a field whose form value is a string (#1350,
 * #1398). The draft may be an Invalid Date mid-typing: handing it back as
 * null would clear the sections being typed. A value set from outside
 * replaces the draft, unless it's the one the draft reported.
 */
export function usePickerDraft(
  value: string,
  toDate: (value: string) => Date | null,
  toValue: (date: Date | null) => string,
  onChange: (value: string) => void
): { draft: Date | null; handleChange: (date: Date | null) => void } {
  const [draft, setDraft] = useState<Date | null>(() => toDate(value));
  const [received, setReceived] = useState(value);
  let current = draft;
  if (value !== received) {
    setReceived(value);
    if (toValue(draft) !== value) {
      current = toDate(value);
      setDraft(current);
    }
  }

  const handleChange = (date: Date | null) => {
    setDraft(date);
    const next = toValue(date);
    if (next !== value) onChange(next);
  };

  return { draft: current, handleChange };
}

/**
 * A blur that means leaving the field (#1398): moving between its sections,
 * to its calendar button or into its open calendar isn't one. Attach
 * `rootRef` and `handleBlur` to the field's root, and `popperId` to its
 * calendar popper (portalled, so it isn't inside the root).
 */
export function usePickerBlur(onBlur?: React.FocusEventHandler) {
  const rootRef = useRef<HTMLDivElement>(null);
  const popperId = `${useId()}-calendar`;

  const handleBlur: React.FocusEventHandler = (event) => {
    const next = event.relatedTarget;
    if (
      next instanceof Element &&
      (rootRef.current?.contains(next) ||
        next.closest(`[id="${popperId}"]`) !== null)
    ) {
      return;
    }
    onBlur?.(event);
  };

  return { rootRef, popperId, handleBlur };
}
