import {
  PeriodSetCreateRequestSchema,
  PeriodSetUpdateRequestSchema,
  type PeriodSetCreateRequest,
  type PeriodSetUpdateRequest,
} from "@portalai/core/contracts";
import type { PeriodSet, PeriodSetDefinition } from "@portalai/core/models";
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
  /** Comma-separated week counts, e.g. "4,4,5". */
  periodWeeks: string;
  fiscalYearLabel: "end" | "start";
  nameTemplate: string;
  startDate: string;
  lengthDays: string;
  endDate: string;
  periods: PeriodSetFormPeriod[];
}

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
  periodWeeks: "4,4,5",
  fiscalYearLabel: "end",
  nameTemplate: "FY{fy} Q{n}",
  startDate: "",
  lengthDays: "14",
  endDate: "",
  periods: [{ name: "", start: "", end: "" }],
};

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
      return form.periodWeeks.trim() === "1"
        ? "FY{fy} W{n}"
        : form.periodWeeks.trim() === "52"
          ? "FY{fy}"
          : "FY{fy} P{n}";
    case "cycle":
      return "Sprint {n}";
    default:
      return "";
  }
}

/** Derive a key from a name: "Team sprints" → "team_sprints". */
export function keyFromName(name: string): string {
  const key = name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^[^a-z]+/, "")
    .replace(/_+$/, "");
  return key.slice(0, 58);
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
        periodWeeks: form.periodWeeks.split(",").map((w) => num(w)),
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
  const base = { ...EMPTY_PERIOD_SET_FORM, name: set.name, key: set.key };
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

export type PeriodSetFormResult =
  | {
      success: true;
      body: PeriodSetCreateRequest | PeriodSetUpdateRequest;
      definition: PeriodSetDefinition;
    }
  | { success: false; errors: FormErrors };

/**
 * Validate the form against the request contract, plus the two rules the
 * contract can't see: listed periods that overlap, and a fiscal-year set
 * that would stop being a whole year.
 */
export function validatePeriodSetForm(
  form: PeriodSetFormValues,
  options: { editing: boolean; isFiscalYear: boolean }
): PeriodSetFormResult {
  const definition = definitionFromForm(form);
  const result = options.editing
    ? validateWithSchema(PeriodSetUpdateRequestSchema, {
        name: form.name,
        definition,
      })
    : validateWithSchema(PeriodSetCreateRequestSchema, {
        key: form.key,
        name: form.name,
        definition,
      });
  if (!result.success) {
    const errors: FormErrors = {};
    for (const [path, message] of Object.entries(result.errors)) {
      const field = formFieldOf(path);
      if (!errors[field]) errors[field] = message;
    }
    return { success: false, errors };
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
  if (options.isFiscalYear && !isYearSet(parsed)) {
    return {
      success: false,
      errors: {
        kind: "This set is the fiscal year, so it must stay a pattern of whole years with a start of its own",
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
