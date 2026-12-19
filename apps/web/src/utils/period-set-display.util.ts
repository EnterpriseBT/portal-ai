import type {
  PeriodSetInUseDetails,
  PeriodSetSummary,
} from "@portalai/core/contracts";
import type { PeriodSetDefinition } from "@portalai/core/models";
import {
  BUILTIN_PERIOD_SETS,
  generatePeriods,
  isYearSet,
  type FiscalYearContext,
} from "@portalai/core/utils";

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

export interface PeriodSpan {
  periodCount: number;
  firstStart: string | null;
  lastEnd: string | null;
}

/**
 * A compact span for a table cell: "800 periods · 1950 – 2149", or
 * "1 period · 15 Mar – 14 Sep 2025" inside one year.
 */
export function formatPeriodSpan({
  periodCount,
  firstStart,
  lastEnd,
}: PeriodSpan): string {
  if (periodCount === 0 || !firstStart || !lastEnd) return "No periods";
  const count = `${periodCount.toLocaleString("en-US")} ${periodCount === 1 ? "period" : "periods"}`;
  const [fy, fm, fd] = firstStart.split("-").map(Number);
  const [ly, lm, ld] = lastEnd.split("-").map(Number);
  const span =
    fy === ly
      ? `${fd} ${MONTH_LABELS[fm - 1].slice(0, 3)} – ${ld} ${MONTH_LABELS[lm - 1].slice(0, 3)} ${ly}`
      : `${fy} – ${ly}`;
  return `${count} · ${span}`;
}

const builtinSpans = new Map<string, PeriodSpan>();

/** A built-in set's span, generated once (built-ins aren't stored). */
export function builtinPeriodSpan(key: string): PeriodSpan {
  const cached = builtinSpans.get(key);
  if (cached) return cached;
  const builtin = (
    BUILTIN_PERIOD_SETS as Record<string, { definition: PeriodSetDefinition }>
  )[key];
  const periods = builtin ? generatePeriods(builtin.definition, null) : [];
  const span = {
    periodCount: periods.length,
    firstStart: periods[0]?.start ?? null,
    lastEnd: periods[periods.length - 1]?.end ?? null,
  };
  builtinSpans.set(key, span);
  return span;
}

/** Where a period set's user lives, for the in-use list (#1350): a pin's or a
 *  view's page. A period set has no page of its own, so none. */
export function periodSetReferrerHref(
  referrer: PeriodSetInUseDetails["referrers"][number]
): string | null {
  switch (referrer.type) {
    case "pin":
      return `/portal-results/${referrer.id}`;
    case "curated_view":
      return `/views/${referrer.id}`;
    default:
      return null;
  }
}

/** A set the fiscal-year marker offers (#1350); a disabled one says why. */
export interface FiscalYearChoice {
  key: string;
  name: string;
  disabledReason?: string;
}

type YearUnit = "months" | "weeks";

/**
 * What the fiscal year can be, and how many sets follow it: the calendar
 * year, then each whole-year set. Sets that follow the fiscal year must share
 * its unit (a set of weeks can't follow a year of months), so a choice that
 * would strand them is offered but disabled, saying which sets hold it back.
 * The calendar year counts as months. The current fiscal year is always
 * available.
 */
export function fiscalYearChoices(
  periodSets: PeriodSetSummary[],
  currentKey: string
): { choices: FiscalYearChoice[]; followerCount: number } {
  const followers = periodSets.filter(
    (s) =>
      s.definition.kind === "pattern" &&
      s.definition.unit !== "cycle" &&
      s.definition.anchor.type === "fiscal_year"
  );
  const unitOf = (s: PeriodSetSummary): YearUnit =>
    s.definition.kind === "pattern" && s.definition.unit === "weeks"
      ? "weeks"
      : "months";
  const reason = (key: string, unit: YearUnit): string | undefined => {
    if (key === currentKey) return undefined;
    const stranded = followers.filter((f) => unitOf(f) !== unit).length;
    if (stranded === 0) return undefined;
    const other = unit === "months" ? "weeks" : "months";
    return `${stranded} ${stranded === 1 ? "set" : "sets"} of ${other} ${stranded === 1 ? "follows" : "follow"} the fiscal year, and a year of ${unit} can't place ${stranded === 1 ? "it" : "them"}`;
  };
  const choices: FiscalYearChoice[] = [
    {
      key: "calendar_year",
      name: BUILTIN_PERIOD_SETS.calendar_year.name,
      disabledReason: reason("calendar_year", "months"),
    },
    ...periodSets
      .filter((s) => s.isFiscalYear || isYearSet(s.definition))
      .map((s) => ({
        key: s.key,
        name: s.name,
        disabledReason: reason(s.key, unitOf(s)),
      })),
  ];
  return { choices, followerCount: followers.length };
}

/** How a set's period lengths read: whole months for a set of months, days
 *  (as weeks when they divide evenly) for everything else. */
export type PeriodLengthUnit = "months" | "days";

/** A period's length (#1350): "3 months", "4 weeks", "14 days". Dates are
 *  `YYYY-MM-DD` and inclusive. */
export function formatPeriodLength(
  start: string,
  end: string,
  unit: PeriodLengthUnit
): string {
  const [sy, sm, sd] = start.split("-").map(Number);
  const [ey, em, ed] = end.split("-").map(Number);
  const from = Date.UTC(sy, sm - 1, sd);
  const after = Date.UTC(ey, em - 1, ed + 1);
  const plural = (n: number, word: string) =>
    `${n.toLocaleString("en-US")} ${word}${n === 1 ? "" : "s"}`;
  if (unit === "months") {
    const next = new Date(after);
    const months =
      (next.getUTCFullYear() - sy) * 12 + (next.getUTCMonth() - (sm - 1));
    if (next.getUTCDate() === sd && months > 0) return plural(months, "month");
  }
  const days = Math.round((after - from) / 86_400_000);
  return days % 7 === 0 ? plural(days / 7, "week") : plural(days, "day");
}

/** How each built-in set divides time, for the tab and the periods dialog. */
export const BUILTIN_DESCRIPTIONS: Record<string, string> = {
  calendar_year: "January to December",
  calendar_quarter: "Quarters of the calendar year",
  calendar_month: "Calendar months",
};

/** Today in the organization's timezone, `YYYY-MM-DD`; UTC for a timezone
 *  this browser doesn't know, as the API falls back. */
export function orgToday(timezone: string, now: Date = new Date()): string {
  const format = (timeZone: string) =>
    new Intl.DateTimeFormat("en-CA", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
    }).format(now);
  try {
    return format(timezone);
  } catch {
    return format("UTC");
  }
}

/** How a set's period lengths read: months for a set of months. */
export function periodLengthUnit(
  definition: PeriodSetDefinition
): PeriodLengthUnit {
  return definition.kind === "pattern" && definition.unit === "months"
    ? "months"
    : "days";
}

/** The periods overlapping a calendar year. */
export function periodsInYear<T extends { start: string; end: string }>(
  periods: T[],
  year: number
): T[] {
  return periods.filter(
    (p) => p.start <= `${year}-12-31` && p.end >= `${year}-01-01`
  );
}

/** The marked fiscal year, which sets that follow it are placed by; null
 *  for the calendar year. */
export function fiscalYearContext(
  periodSets: PeriodSetSummary[]
): FiscalYearContext | null {
  const marked = periodSets.find((s) => s.isFiscalYear);
  return marked &&
    marked.definition.kind === "pattern" &&
    marked.definition.unit !== "cycle"
    ? { definition: marked.definition }
    : null;
}
