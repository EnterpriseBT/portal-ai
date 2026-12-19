import {
  PeriodSetCreateRequestSchema,
  PeriodSetUpdateRequestSchema,
  type PeriodSetCreateRequest,
  type PeriodSetUpdateRequest,
} from "@portalai/core/contracts";
import {
  RESERVED_PERIOD_SET_KEYS,
  type PeriodSet,
  type PeriodSetDefinition,
} from "@portalai/core/models";
import {
  findOverlap,
  generatePeriods,
  isYearSet,
  periodAt,
  PeriodSetGenerationError,
  type FiscalYearContext,
  type GeneratedPeriod,
} from "@portalai/core/utils";

import { validateWithSchema, type FormErrors } from "./form-validation.util";

/**
 * Form state for the period set editor (#1350) and its translation to and
 * from a definition. Every field is the string the input holds; the request
 * contract does the parsing and the validation, so the editor's errors read
 * like the API's.
 */

export type PeriodSetFormKind = "months" | "weeks" | "cycle" | "listed";

export interface PeriodSetFormPeriod {
  name: string;
  start: string;
  end: string;
}

export interface PeriodSetFormValues {
  name: string;
  key: string;
  kind: PeriodSetFormKind;
  /** Months and weeks: start with the fiscal year, or on dates of its own. */
  follow: "fiscal_year" | "fixed";
  startMonth: string;
  startDay: string;
  monthsPerPeriod: string;
  yearEndWeekday: string;
  yearEndMonth: string;
  yearEndRule: "last" | "nearest";
  /** A common week pattern, or `custom` to type one into `periodWeeks`. */
  weeksPattern: WeeksPatternChoice;
  /** Comma-separated week counts, e.g. "4,4,5", for a custom pattern. */
  periodWeeks: string;
  fiscalYearLabel: "end" | "start";
  nameTemplate: string;
  startDate: string;
  lengthDays: string;
  endDate: string;
  periods: PeriodSetFormPeriod[];
  /** Whether this set is the organization's fiscal year. */
  isFiscalYear: boolean;
}

/** The week patterns the editor offers, by the weeks they repeat. */
export const WEEKS_PATTERNS = [
  { value: "4,4,5", label: "4-4-5" },
  { value: "4,5,4", label: "4-5-4" },
  { value: "5,4,4", label: "5-4-4" },
  { value: "13", label: "13-week quarters" },
  { value: "1", label: "Single weeks" },
  { value: "52", label: "Whole 52/53-week years" },
] as const;

export type WeeksPatternChoice =
  | (typeof WEEKS_PATTERNS)[number]["value"]
  | "custom";

const weeksPatternOf = (weeks: string): WeeksPatternChoice =>
  WEEKS_PATTERNS.find((p) => p.value === weeks.replace(/\s+/g, ""))?.value ??
  "custom";

/** The week counts a form's pattern stands for. */
const periodWeeksOf = (form: PeriodSetFormValues): string =>
  form.weeksPattern === "custom" ? form.periodWeeks : form.weeksPattern;

export const EMPTY_PERIOD_SET_FORM: PeriodSetFormValues = {
  name: "",
  key: "",
  kind: "months",
  follow: "fiscal_year",
  startMonth: "1",
  startDay: "1",
  monthsPerPeriod: "3",
  yearEndWeekday: "6",
  yearEndMonth: "1",
  yearEndRule: "nearest",
  weeksPattern: "4,4,5",
  periodWeeks: "4,4,5",
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy} Q{n}",
  startDate: "",
  lengthDays: "14",
  endDate: "",
  periods: [{ name: "", start: "", end: "" }],
  isFiscalYear: false,
};

/** Starting points for a new set; each fills in fields that stay editable. */
export type PeriodSetPreset =
  | "fiscal_year"
  | "fiscal_quarters"
  | "fiscal_months"
  | "retail_445"
  | "sprints"
  | "list";

export const PERIOD_SET_PRESETS: { value: PeriodSetPreset; label: string }[] = [
  { value: "fiscal_year", label: "Fiscal year" },
  { value: "fiscal_quarters", label: "Fiscal quarters" },
  { value: "fiscal_months", label: "Fiscal months" },
  { value: "retail_445", label: "Retail 4-4-5 calendar" },
  { value: "sprints", label: "Two-week sprints" },
  { value: "list", label: "Custom list of periods" },
];

const PRESET_NAMES: Record<PeriodSetPreset, string> = {
  fiscal_year: "Fiscal year",
  fiscal_quarters: "Fiscal quarters",
  fiscal_months: "Fiscal months",
  retail_445: "Retail calendar",
  sprints: "Sprints",
  list: "",
};

/**
 * The form with a preset's fields filled in. The name and key are kept when
 * they've been typed; otherwise the preset names the set. `today` starts a
 * sprint cycle.
 */
export function applyPreset(
  form: PeriodSetFormValues,
  preset: PeriodSetPreset,
  today: string
): PeriodSetFormValues {
  const shapes: Record<PeriodSetPreset, Partial<PeriodSetFormValues>> = {
    fiscal_year: {
      kind: "months",
      follow: "fixed",
      startMonth: "1",
      startDay: "1",
      monthsPerPeriod: "12",
      nameTemplate: "FY{fy}",
      isFiscalYear: true,
    },
    fiscal_quarters: {
      kind: "months",
      follow: "fiscal_year",
      monthsPerPeriod: "3",
      nameTemplate: "FY{fy} Q{n}",
      isFiscalYear: false,
    },
    fiscal_months: {
      kind: "months",
      follow: "fiscal_year",
      monthsPerPeriod: "1",
      nameTemplate: "FY{fy} P{n}",
      isFiscalYear: false,
    },
    retail_445: {
      kind: "weeks",
      follow: "fixed",
      yearEndWeekday: "6",
      yearEndMonth: "1",
      yearEndRule: "nearest",
      weeksPattern: "4,4,5",
      periodWeeks: "4,4,5",
      nameTemplate: "FY{fy} P{n}",
      isFiscalYear: false,
    },
    sprints: {
      kind: "cycle",
      startDate: today,
      lengthDays: "14",
      endDate: "",
      nameTemplate: "Sprint {n}",
      isFiscalYear: false,
    },
    list: {
      kind: "listed",
      periods: [{ name: "", start: "", end: "" }],
      isFiscalYear: false,
    },
  };
  const shape = shapes[preset];
  const name = form.name.trim() === "" ? PRESET_NAMES[preset] : form.name;
  return { ...form, ...shape, name };
}

/** The name template a new set starts with, for its shape. */
export function defaultNameTemplate(form: PeriodSetFormValues): string {
  switch (form.kind) {
    case "months":
      return (
        {
          "12": "FY{fy}",
          "6": "FY{fy} H{n}",
          "3": "FY{fy} Q{n}",
        }[form.monthsPerPeriod] ?? "FY{fy} P{n}"
      );
    case "weeks":
      return periodWeeksOf(form).trim() === "1"
        ? "FY{fy} W{n}"
        : periodWeeksOf(form).trim() === "52"
          ? "FY{fy}"
          : "FY{fy} P{n}";
    case "cycle":
      return "Sprint {n}";
    default:
      return "";
  }
}

const isReservedKey = (key: string): boolean =>
  (RESERVED_PERIOD_SET_KEYS as readonly string[]).includes(key);

/**
 * Derive a key from a name: "Team sprints" → "team_sprints". A built-in's
 * key gains `_set` ("Fiscal year" → "fiscal_year_set"), since the API
 * refuses it.
 */
export function keyFromName(name: string): string {
  const key = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "")
    .slice(0, 58);
  return isReservedKey(key) ? `${key}_set` : key;
}

const num = (value: string): number =>
  value.trim() === "" ? Number.NaN : Number(value);

/** The definition the form describes, unparsed: the contract parses it. */
export function definitionFromForm(form: PeriodSetFormValues): unknown {
  switch (form.kind) {
    case "months":
      return {
        kind: "pattern",
        unit: "months",
        anchor:
          form.follow === "fiscal_year"
            ? { type: "fiscal_year" }
            : {
                type: "fixed",
                startMonth: num(form.startMonth),
                startDay: num(form.startDay),
              },
        monthsPerPeriod: num(form.monthsPerPeriod),
        fiscalYearLabel: form.fiscalYearLabel,
        nameTemplate: form.nameTemplate,
      };
    case "weeks":
      return {
        kind: "pattern",
        unit: "weeks",
        anchor:
          form.follow === "fiscal_year"
            ? { type: "fiscal_year" }
            : {
                type: "fixed",
                yearEnd: {
                  weekday: num(form.yearEndWeekday),
                  month: num(form.yearEndMonth),
                  rule: form.yearEndRule,
                },
              },
        periodWeeks: periodWeeksOf(form)
          .split(",")
          .map((w) => num(w)),
        fiscalYearLabel: form.fiscalYearLabel,
        nameTemplate: form.nameTemplate,
      };
    case "cycle":
      return {
        kind: "pattern",
        unit: "cycle",
        startDate: form.startDate,
        lengthDays: num(form.lengthDays),
        endDate: form.endDate === "" ? null : form.endDate,
        nameTemplate: form.nameTemplate,
      };
    case "listed":
      return { kind: "listed", periods: form.periods };
  }
}

/** The form for an existing set, to edit it. */
export function formFromSet(set: PeriodSet): PeriodSetFormValues {
  const base = {
    ...EMPTY_PERIOD_SET_FORM,
    name: set.name,
    key: set.key,
    isFiscalYear: set.isFiscalYear,
  };
  const def = set.definition;
  if (def.kind === "listed") {
    return {
      ...base,
      kind: "listed",
      periods: def.periods.map((p) => ({ ...p })),
    };
  }
  if (def.unit === "cycle") {
    return {
      ...base,
      kind: "cycle",
      startDate: def.startDate,
      lengthDays: String(def.lengthDays),
      endDate: def.endDate ?? "",
      nameTemplate: def.nameTemplate,
    };
  }
  const shared = {
    follow: def.anchor.type,
    fiscalYearLabel: def.fiscalYearLabel,
    nameTemplate: def.nameTemplate,
  };
  if (def.unit === "months") {
    return {
      ...base,
      ...shared,
      kind: "months",
      monthsPerPeriod: String(def.monthsPerPeriod),
      ...(def.anchor.type === "fixed"
        ? {
            startMonth: String(def.anchor.startMonth),
            startDay: String(def.anchor.startDay),
          }
        : {}),
    };
  }
  return {
    ...base,
    ...shared,
    kind: "weeks",
    weeksPattern: weeksPatternOf(def.periodWeeks.join(",")),
    periodWeeks: def.periodWeeks.join(","),
    ...(def.anchor.type === "fixed"
      ? {
          yearEndWeekday: String(def.anchor.yearEnd.weekday),
          yearEndMonth: String(def.anchor.yearEnd.month),
          yearEndRule: def.anchor.yearEnd.rule,
        }
      : {}),
  };
}

/** The form field an error path belongs to: `definition.anchor.startMonth`
 *  → `startMonth`, `definition.periods.0.name` → `periods.0.name`. */
export function formFieldOf(path: string): string {
  const rest = path.replace(/^definition\./, "");
  if (rest.startsWith("anchor.yearEnd.")) {
    const leaf = rest.slice("anchor.yearEnd.".length);
    return `yearEnd${leaf[0].toUpperCase()}${leaf.slice(1)}`;
  }
  if (rest.startsWith("anchor.")) return rest.slice("anchor.".length);
  if (rest.startsWith("periodWeeks")) return "periodWeeks";
  if (rest === "periods") return "periods";
  return rest;
}

const DATE_FIELD = /^(startDate|endDate|periods\.\d+\.(start|end))$/;

/** A date field is picked or typed by day, month and year, so the contract's
 *  format message ("Use a YYYY-MM-DD date") would describe a shape the
 *  user never sees. */
function dateFieldMessage(field: string, message: string): string {
  return DATE_FIELD.test(field) && /YYYY-MM-DD/.test(message)
    ? "Enter a date"
    : message;
}

export type PeriodSetFormResult =
  | {
      success: true;
      body: PeriodSetCreateRequest | PeriodSetUpdateRequest;
      definition: PeriodSetDefinition;
    }
  | { success: false; errors: FormErrors };

/** Why a set can't be the fiscal year, for the disabled checkbox. */
export const NOT_A_YEAR_REASON =
  "Only whole years with a start of their own (12 months, or 52 weeks) can be your fiscal year.";

/**
 * Validate the form against the request contract, plus the two rules the
 * contract can't see: listed periods that overlap, and a fiscal year that
 * isn't a whole year. `wasFiscalYear` is the edited set's mark, so the
 * update sends `isFiscalYear` only when it changed.
 */
export function validatePeriodSetForm(
  form: PeriodSetFormValues,
  options: { editing: boolean; wasFiscalYear: boolean }
): PeriodSetFormResult {
  const definition = definitionFromForm(form);
  const mark = options.editing
    ? form.isFiscalYear !== options.wasFiscalYear
      ? { isFiscalYear: form.isFiscalYear }
      : {}
    : form.isFiscalYear
      ? { isFiscalYear: true }
      : {};
  const result = options.editing
    ? validateWithSchema(PeriodSetUpdateRequestSchema, {
        name: form.name,
        definition,
        ...mark,
      })
    : validateWithSchema(PeriodSetCreateRequestSchema, {
        key: form.key,
        name: form.name,
        definition,
        ...mark,
      });
  if (!result.success) {
    const errors: FormErrors = {};
    for (const [path, message] of Object.entries(result.errors)) {
      const field = formFieldOf(path);
      if (!errors[field]) errors[field] = dateFieldMessage(field, message);
    }
    return { success: false, errors };
  }
  if (!options.editing && isReservedKey(form.key)) {
    return {
      success: false,
      errors: {
        key: `"${form.key}" is a built-in period set key. Choose another key.`,
      },
    };
  }
  const parsed = result.data.definition as PeriodSetDefinition;
  if (parsed.kind === "listed") {
    const overlap = findOverlap(parsed.periods);
    if (overlap) {
      return {
        success: false,
        errors: { periods: `"${overlap[0]}" and "${overlap[1]}" overlap` },
      };
    }
  }
  if (form.isFiscalYear && !isYearSet(parsed)) {
    return {
      success: false,
      errors: {
        isFiscalYear:
          "Your fiscal year must be whole years with a start of its own. Change its periods, or untick this.",
      },
    };
  }
  return { success: true, body: result.data, definition: parsed };
}

export interface PeriodSetPreview {
  periods: GeneratedPeriod[];
  /** Why there's no preview: the set can't follow this fiscal year. */
  error: string | null;
}

/**
 * What the set's periods look like: the fiscal year containing `date` for a
 * repeating set, eight sprints from the one containing it for a cycle, and
 * every period for a listed set. Generates a few years around `date` only,
 * so it stays cheap on every keystroke.
 */
export function previewPeriods(
  definition: PeriodSetDefinition,
  fiscalYear: FiscalYearContext | null,
  date: string
): PeriodSetPreview {
  const year = Number(date.slice(0, 4));
  try {
    const all = generatePeriods(definition, fiscalYear, {
      firstFiscalYear: year - 1,
      lastFiscalYear: year + 2,
    });
    if (definition.kind === "listed") return { periods: all, error: null };
    if (definition.unit === "cycle") {
      const current = periodAt(all, date);
      const from = current ? all.indexOf(current) : 0;
      return { periods: all.slice(from, from + 8), error: null };
    }
    const current = periodAt(all, date) ?? all[0];
    return {
      periods: current
        ? all.filter((p) => p.fiscalYear === current.fiscalYear)
        : [],
      error: null,
    };
  } catch (err) {
    if (err instanceof PeriodSetGenerationError) {
      return {
        periods: [],
        error:
          err.code === "ANCHOR_MISMATCH"
            ? "This set can't follow your fiscal year: a set of weeks follows a fiscal year of weeks, and a set of months a fiscal year of months. Give it a start of its own instead."
            : "Your fiscal year can't be used to place this set.",
      };
    }
    throw err;
  }
}
