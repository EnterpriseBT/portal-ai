// Types only: `models/base.model` imports the utils barrel, so a value
// import from a model here would be an import cycle.
import type {
  ListedPeriod,
  MonthsPattern,
  PeriodSetDefinition,
  WeeksPattern,
} from "../models/period-set.model.js";

/**
 * The one period generator (#1350). The editor's preview, the API's stored
 * rows and, through those rows, SQL (#1370) and the agent all read what this
 * produced, so a convention lives here once.
 *
 * Everything works in calendar dates (`YYYY-MM-DD`), as whole UTC days:
 * there is no time and no zone. A caller resolves a datetime to its date in
 * the org's timezone first.
 */

/** One dated period. `start` and `end` are inclusive. `ordinal` is the
 *  position in the fiscal year, from 1; for a cycle, the continuous count
 *  from its start date; for a listed set, the position in date order. */
export interface GeneratedPeriod {
  name: string;
  ordinal: number;
  fiscalYear: number;
  start: string;
  end: string;
}

/** The organization's marked fiscal year, or `null` for the calendar year. */
export interface FiscalYearContext {
  definition: MonthsPattern | WeeksPattern;
}

export type PeriodSetGenerationErrorCode =
  /** An anchored set's unit differs from the fiscal year's. */
  | "ANCHOR_MISMATCH"
  /** The fiscal-year context isn't a whole-year pattern. */
  | "INVALID_FISCAL_YEAR";

export class PeriodSetGenerationError extends Error {
  constructor(
    readonly code: PeriodSetGenerationErrorCode,
    message: string
  ) {
    super(message);
    this.name = "PeriodSetGenerationError";
  }
}

export interface PeriodSpan {
  firstFiscalYear: number;
  lastFiscalYear: number;
}

/** Fiscal years a repeating set is generated for, by the year each one ends
 *  in. A date outside resolves to no period, like a gap. */
export const PERIOD_SPAN: PeriodSpan = {
  firstFiscalYear: 1950,
  lastFiscalYear: 2149,
};

const MONTH_NAMES = [
  "Jan",
  "Feb",
  "Mar",
  "Apr",
  "May",
  "Jun",
  "Jul",
  "Aug",
  "Sep",
  "Oct",
  "Nov",
  "Dec",
];

const CALENDAR_YEAR: MonthsPattern = {
  kind: "pattern",
  unit: "months",
  anchor: { type: "fixed", startMonth: 1, startDay: 1 },
  monthsPerPeriod: 12,
  fiscalYearLabel: "end",
  nameTemplate: "{fy}",
};

/** The calendar sets every org has. They aren't stored: they're generated
 *  from these fixed definitions on demand. */
export const BUILTIN_PERIOD_SETS = {
  calendar_year: { name: "Calendar year", definition: CALENDAR_YEAR },
  calendar_quarter: {
    name: "Calendar quarter",
    definition: {
      ...CALENDAR_YEAR,
      monthsPerPeriod: 3,
      nameTemplate: "{fy} Q{n}",
    } as MonthsPattern,
  },
  calendar_month: {
    name: "Calendar month",
    definition: {
      ...CALENDAR_YEAR,
      monthsPerPeriod: 1,
      nameTemplate: "{mon} {fy}",
    } as MonthsPattern,
  },
} as const satisfies Record<
  string,
  { name: string; definition: MonthsPattern }
>;

// ── Day arithmetic ──────────────────────────────────────────────────

const MS_PER_DAY = 86_400_000;

const dayOf = (y: number, m: number, d: number): number =>
  Date.UTC(y, m - 1, d) / MS_PER_DAY;

const toDay = (iso: string): number => {
  const [y, m, d] = iso.split("-").map(Number);
  return dayOf(y, m, d);
};

const toIso = (day: number): string =>
  new Date(day * MS_PER_DAY).toISOString().slice(0, 10);

const yearOf = (day: number): number =>
  new Date(day * MS_PER_DAY).getUTCFullYear();

const monthOf = (day: number): number =>
  new Date(day * MS_PER_DAY).getUTCMonth() + 1;

const weekdayOf = (day: number): number =>
  new Date(day * MS_PER_DAY).getUTCDay();

// ── Fiscal-year frames ──────────────────────────────────────────────

/** One fiscal year: its days and both ways of naming it. */
interface Frame {
  start: number;
  end: number;
  endLabel: number;
  startLabel: number;
}

type YearDefinition = MonthsPattern | WeeksPattern;

/** The year end of a weeks pattern, for the year its `month` falls in. */
function weeksYearEnd(
  rule: { weekday: number; month: number; rule: "last" | "nearest" },
  year: number
): number {
  const lastDay = dayOf(year, rule.month + 1, 1) - 1;
  if (rule.rule === "last") {
    return lastDay - ((weekdayOf(lastDay) - rule.weekday + 7) % 7);
  }
  for (let offset = -3; offset <= 3; offset += 1) {
    if (weekdayOf(lastDay + offset) === rule.weekday) return lastDay + offset;
  }
  /* istanbul ignore next -- seven consecutive days hold every weekday */
  throw new Error("unreachable");
}

/** A whole-year definition as a sequence of frames. Months frames are
 *  indexed by the calendar year they start in; weeks frames by the year
 *  of their reference month (the year they end in). */
function frames(def: YearDefinition) {
  if (def.anchor.type !== "fixed") {
    throw new PeriodSetGenerationError(
      "INVALID_FISCAL_YEAR",
      "A fiscal year needs a start of its own"
    );
  }
  if (def.unit === "months") {
    const { startMonth, startDay } = def.anchor;
    const at = (k: number): Frame => {
      const start = dayOf(k, startMonth, startDay);
      const end = dayOf(k + 1, startMonth, startDay) - 1;
      return { start, end, startLabel: k, endLabel: yearOf(end) };
    };
    const containing = (day: number): Frame => {
      const k = yearOf(day);
      return day >= dayOf(k, startMonth, startDay) ? at(k) : at(k - 1);
    };
    const inSpan = (span: PeriodSpan): Frame[] => {
      const out: Frame[] = [];
      for (let k = span.firstFiscalYear - 1; k <= span.lastFiscalYear; k += 1) {
        const f = at(k);
        if (
          f.endLabel >= span.firstFiscalYear &&
          f.endLabel <= span.lastFiscalYear
        ) {
          out.push(f);
        }
      }
      return out;
    };
    return { containing, inSpan };
  }

  const { yearEnd } = def.anchor;
  const at = (y: number): Frame => ({
    start: weeksYearEnd(yearEnd, y - 1) + 1,
    end: weeksYearEnd(yearEnd, y),
    endLabel: y,
    startLabel: yearEnd.month === 12 ? y : y - 1,
  });
  const containing = (day: number): Frame => {
    const y = yearOf(day);
    if (day > weeksYearEnd(yearEnd, y)) return at(y + 1);
    if (day <= weeksYearEnd(yearEnd, y - 1)) return at(y - 1);
    return at(y);
  };
  const inSpan = (span: PeriodSpan): Frame[] => {
    const out: Frame[] = [];
    for (let y = span.firstFiscalYear; y <= span.lastFiscalYear; y += 1) {
      out.push(at(y));
    }
    return out;
  };
  return { containing, inSpan };
}

const labelOf = (frame: Frame, label: "end" | "start"): number =>
  label === "end" ? frame.endLabel : frame.startLabel;

/** The fiscal-year definition in force: the marked set's, or the calendar
 *  year's. */
function fiscalYearDefinition(
  fiscalYear: FiscalYearContext | null
): YearDefinition {
  if (!fiscalYear) return CALENDAR_YEAR;
  if (!isYearSet(fiscalYear.definition)) {
    throw new PeriodSetGenerationError(
      "INVALID_FISCAL_YEAR",
      "The fiscal year must be a whole-year pattern"
    );
  }
  return fiscalYear.definition;
}

/** The label of the fiscal year containing `day`. */
function fiscalYearLabelOf(day: number, fy: YearDefinition): number {
  return labelOf(frames(fy).containing(day), fy.fiscalYearLabel);
}

// ── Names ───────────────────────────────────────────────────────────

function renderName(
  template: string,
  values: { fiscalYear: number; ordinal: number; start: number }
): string {
  const tokens: Record<string, string> = {
    fy2: String(values.fiscalYear % 100).padStart(2, "0"),
    fy: String(values.fiscalYear),
    n: String(values.ordinal),
    mon: MONTH_NAMES[monthOf(values.start) - 1],
  };
  return template.replace(
    /\{(fy2|fy|n|mon)\}/g,
    (_, token: string) => tokens[token]
  );
}

// ── Generation ──────────────────────────────────────────────────────

function emit(
  template: string,
  fiscalYear: number,
  ordinal: number,
  start: number,
  end: number
): GeneratedPeriod {
  return {
    name: renderName(template, { fiscalYear, ordinal, start }),
    ordinal,
    fiscalYear,
    start: toIso(start),
    end: toIso(end),
  };
}

function generateMonths(
  def: MonthsPattern,
  fiscalYear: FiscalYearContext | null,
  span: PeriodSpan
): GeneratedPeriod[] {
  let frameDef: MonthsPattern = def;
  if (def.anchor.type === "fiscal_year") {
    const fy = fiscalYearDefinition(fiscalYear);
    if (fy.unit !== "months") {
      throw new PeriodSetGenerationError(
        "ANCHOR_MISMATCH",
        "A months set can't follow a fiscal year made of weeks"
      );
    }
    frameDef = fy;
  }
  if (frameDef.anchor.type !== "fixed") {
    /* istanbul ignore next -- fiscalYearDefinition guarantees a fixed start */
    throw new PeriodSetGenerationError("INVALID_FISCAL_YEAR", "No start");
  }
  const { startMonth, startDay } = frameDef.anchor;
  const perYear = 12 / def.monthsPerPeriod;
  const out: GeneratedPeriod[] = [];
  for (const frame of frames(frameDef).inSpan(span)) {
    const label = labelOf(frame, frameDef.fiscalYearLabel);
    const k = frame.startLabel;
    for (let i = 0; i < perYear; i += 1) {
      const start = dayOf(k, startMonth + i * def.monthsPerPeriod, startDay);
      const end =
        dayOf(k, startMonth + (i + 1) * def.monthsPerPeriod, startDay) - 1;
      out.push(emit(def.nameTemplate, label, i + 1, start, end));
    }
  }
  return out;
}

function generateWeeks(
  def: WeeksPattern,
  fiscalYear: FiscalYearContext | null,
  span: PeriodSpan
): GeneratedPeriod[] {
  let frameDef: WeeksPattern = def;
  if (def.anchor.type === "fiscal_year") {
    if (!fiscalYear) {
      throw new PeriodSetGenerationError(
        "ANCHOR_MISMATCH",
        "A weeks set can only follow a fiscal year made of weeks"
      );
    }
    const fy = fiscalYearDefinition(fiscalYear);
    if (fy.unit !== "weeks") {
      throw new PeriodSetGenerationError(
        "ANCHOR_MISMATCH",
        "A weeks set can only follow a fiscal year made of weeks"
      );
    }
    frameDef = fy;
  }
  const cycleWeeks = def.periodWeeks.reduce((sum, w) => sum + w, 0);
  const sizes: number[] = [];
  for (let i = 0; i < 52 / cycleWeeks; i += 1) sizes.push(...def.periodWeeks);
  // A long year's 53rd week joins the last period (the NRF convention),
  // except in a set of single weeks, where it is week 53.
  const weekly = def.periodWeeks.length === 1 && def.periodWeeks[0] === 1;

  const out: GeneratedPeriod[] = [];
  for (const frame of frames(frameDef).inSpan(span)) {
    const label = labelOf(frame, frameDef.fiscalYearLabel);
    const extraWeeks = (frame.end - frame.start + 1) / 7 - 52;
    let start = frame.start;
    const yearSizes = weekly
      ? [...sizes, ...Array<number>(extraWeeks).fill(1)]
      : sizes.map((w, i) => w + (i === sizes.length - 1 ? extraWeeks : 0));
    yearSizes.forEach((length, i) => {
      const end = start + length * 7 - 1;
      out.push(emit(def.nameTemplate, label, i + 1, start, end));
      start = end + 1;
    });
  }
  return out;
}

/** Expand a definition into its dated periods, in date order. Repeating
 *  sets cover the fiscal years in `span`; a date outside resolves to null. */
export function generatePeriods(
  def: PeriodSetDefinition,
  fiscalYear: FiscalYearContext | null,
  span: PeriodSpan = PERIOD_SPAN
): GeneratedPeriod[] {
  if (def.kind === "listed") {
    const fy = fiscalYearDefinition(fiscalYear);
    return [...def.periods]
      .sort((a, b) => a.start.localeCompare(b.start))
      .map((p, i) => ({
        name: p.name,
        ordinal: i + 1,
        fiscalYear: fiscalYearLabelOf(toDay(p.start), fy),
        start: p.start,
        end: p.end,
      }));
  }
  if (def.unit === "months") return generateMonths(def, fiscalYear, span);
  if (def.unit === "weeks") return generateWeeks(def, fiscalYear, span);

  const fy = fiscalYearDefinition(fiscalYear);
  const lastStart = Math.min(
    dayOf(span.lastFiscalYear, 12, 31),
    def.endDate === null ? Infinity : toDay(def.endDate)
  );
  const out: GeneratedPeriod[] = [];
  for (
    let start = toDay(def.startDate), n = 1;
    start <= lastStart;
    start += def.lengthDays, n += 1
  ) {
    const label = fiscalYearLabelOf(start, fy);
    out.push(
      emit(def.nameTemplate, label, n, start, start + def.lengthDays - 1)
    );
  }
  return out;
}

/** Whether a set may be marked as the fiscal year: a pattern with a start
 *  of its own whose periods are whole years. */
export function isYearSet(def: PeriodSetDefinition): boolean {
  if (def.kind !== "pattern" || def.unit === "cycle") return false;
  if (def.anchor.type !== "fixed") return false;
  return def.unit === "months"
    ? def.monthsPerPeriod === 12
    : def.periodWeeks.length === 1 && def.periodWeeks[0] === 52;
}

/** The first pair of listed periods that share a day, in date order, or
 *  null. Touching periods (one ends the day before the next starts) are
 *  fine. */
export function findOverlap(
  periods: Pick<ListedPeriod, "name" | "start" | "end">[]
): [string, string] | null {
  const sorted = [...periods].sort(
    (a, b) => a.start.localeCompare(b.start) || a.end.localeCompare(b.end)
  );
  let latest = sorted[0];
  for (const p of sorted.slice(1)) {
    if (latest && p.start <= latest.end) return [latest.name, p.name];
    if (!latest || p.end > latest.end) latest = p;
  }
  return null;
}

/** The period containing `date` in periods sorted by start that don't
 *  overlap, or null. */
export function periodAt(
  periods: GeneratedPeriod[],
  date: string
): GeneratedPeriod | null {
  let lo = 0;
  let hi = periods.length - 1;
  let found = -1;
  while (lo <= hi) {
    const mid = (lo + hi) >> 1;
    if (periods[mid].start <= date) {
      found = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  if (found === -1) return null;
  return periods[found].end >= date ? periods[found] : null;
}
