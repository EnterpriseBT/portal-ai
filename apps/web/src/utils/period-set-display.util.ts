import type { PeriodSetDefinition } from "@portalai/core/models";

/** Plain-language descriptions of period sets for the Calendar tab
 *  (#1350). */

export const MONTH_LABELS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

export const WEEKDAY_LABELS = [
  "Sunday",
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
];

/** "8 Jan 2025" from "2025-01-08", without time zones. */
export function formatPeriodDate(iso: string): string {
  const [y, m, d] = iso.split("-").map(Number);
  return `${d} ${MONTH_LABELS[m - 1].slice(0, 3)} ${y}`;
}

/** One line saying how a set divides time. */
export function describePeriodSet(def: PeriodSetDefinition): string {
  if (def.kind === "listed") {
    const n = def.periods.length;
    return `${n} listed ${n === 1 ? "period" : "periods"}`;
  }
  if (def.unit === "cycle") {
    const weeks = def.lengthDays % 7 === 0 ? def.lengthDays / 7 : null;
    const every =
      weeks === 1
        ? "Every week"
        : weeks
          ? `Every ${weeks} weeks`
          : `Every ${def.lengthDays} days`;
    const until = def.endDate ? ` until ${formatPeriodDate(def.endDate)}` : "";
    return `${every} from ${formatPeriodDate(def.startDate)}${until}`;
  }
  if (def.unit === "months") {
    const size =
      def.monthsPerPeriod === 12
        ? "Whole years"
        : def.monthsPerPeriod === 1
          ? "Months"
          : `${def.monthsPerPeriod}-month periods`;
    const start =
      def.anchor.type === "fiscal_year"
        ? "following the fiscal year"
        : `starting ${def.anchor.startDay} ${MONTH_LABELS[def.anchor.startMonth - 1]}`;
    return `${size}, ${start}`;
  }
  const size =
    def.periodWeeks.length === 1 && def.periodWeeks[0] === 52
      ? "Whole 52/53-week years"
      : def.periodWeeks.length === 1 && def.periodWeeks[0] === 1
        ? "Weeks"
        : `${def.periodWeeks.join("-")} weeks`;
  if (def.anchor.type === "fiscal_year")
    return `${size}, following the fiscal year`;
  const { weekday, month, rule } = def.anchor.yearEnd;
  const end =
    rule === "last"
      ? `the last ${WEEKDAY_LABELS[weekday]} of ${MONTH_LABELS[month - 1]}`
      : `the ${WEEKDAY_LABELS[weekday]} nearest the end of ${MONTH_LABELS[month - 1]}`;
  return `${size}, year ending on ${end}`;
}
