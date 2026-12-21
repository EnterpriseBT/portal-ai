import React, { useMemo } from "react";

import { SearchableSelect } from "./searchable-select/SearchableSelect.js";
import type { SelectBaseProps } from "./searchable-select/types.js";
import {
  timeZoneOffsetLabel,
  timeZoneOptions,
} from "../utils/time-zone.util.js";

export interface TimeZoneFieldProps extends SelectBaseProps {
  /** An IANA zone name, or `null` for none. */
  value: string | null;
  onChange: (value: string | null) => void;
}

const toOption = (tz: string) => ({
  value: tz,
  label: `${tz} (${timeZoneOffsetLabel(tz) ?? "not recognised"})`,
});

/**
 * Picks an IANA time zone (#1407), each listed with its current offset:
 * "America/New_York (GMT-05:00)". Typing filters the list. A current value
 * the browser doesn't list stays an option, so it can still be saved, and
 * one it doesn't recognise at all reads "(not recognised)" until replaced.
 */
export const TimeZoneField: React.FC<TimeZoneFieldProps> = ({
  value,
  onChange,
  size = "medium",
  ...rest
}) => {
  // About 420 offset labels: built once, not on every pick.
  const listed = useMemo(() => timeZoneOptions().map(toOption), []);
  const options = useMemo(
    () =>
      value && !listed.some((o) => o.value === value)
        ? [...listed, toOption(value)]
        : listed,
    [listed, value]
  );

  return (
    <SearchableSelect
      options={options}
      value={value}
      onChange={onChange}
      size={size}
      {...rest}
    />
  );
};

export default TimeZoneField;
