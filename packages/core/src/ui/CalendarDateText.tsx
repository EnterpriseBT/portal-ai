import React from "react";

import { formatCalendarDate } from "../utils/date-display.util.js";

export interface CalendarDateTextProps {
  /** `YYYY-MM-DD`, or a longer ISO string whose date part is the day. */
  value: string;
}

/**
 * A calendar date (#1407): a record's date, a period boundary, a release
 * date. It names a day, not a moment, so it's shown as written, never
 * converted and never zone-labelled. A value that isn't a date shows as it
 * came.
 */
export const CalendarDateText: React.FC<CalendarDateTextProps> = ({
  value,
}) => {
  const text = formatCalendarDate(value);
  if (!text) return <>{value}</>;
  return <time dateTime={value.slice(0, 10)}>{text}</time>;
};

export default CalendarDateText;
