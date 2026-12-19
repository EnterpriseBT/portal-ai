import type {
  BuiltinPeriodSetSummary,
  PeriodSetSummary,
} from "@portalai/core/contracts";
import {
  PeriodSetDefinitionSchema,
  type PeriodSet,
} from "@portalai/core/models";
import { generatePeriods, type FiscalYearContext } from "@portalai/core/utils";

/** Period set fixtures (#1350) shared by the Calendar stories and tests. */

export const BUILTIN_SETS: BuiltinPeriodSetSummary[] = [
  { key: "calendar_year", name: "Calendar year" },
  { key: "calendar_quarter", name: "Calendar quarter" },
  { key: "calendar_month", name: "Calendar month" },
];

const base = {
  organizationId: "org-1",
  created: 1_765_000_000_000,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

const summary = (
  set: Omit<PeriodSet, keyof typeof base | "definition"> & {
    definition: unknown;
  }
): PeriodSetSummary => {
  const definition = PeriodSetDefinitionSchema.parse(set.definition);
  // Anchored sets follow the Feb-1 fiscal year, as they would on the server.
  const periods = generatePeriods(definition, {
    definition: {
      kind: "pattern",
      unit: "months",
      anchor: { type: "fixed", startMonth: 2, startDay: 1 },
      monthsPerPeriod: 12,
      fiscalYearLabel: "end",
      nameTemplate: "FY{fy}",
    },
  });
  return {
    ...base,
    ...set,
    definition,
    periodCount: periods.length,
    firstStart: periods[0]?.start ?? null,
    lastEnd: periods[periods.length - 1]?.end ?? null,
  };
};

export const FEB_FISCAL_YEAR = summary({
  id: "ps-fy",
  key: "fiscal_feb",
  name: "Fiscal year",
  kind: "pattern",
  isFiscalYear: true,
  definition: {
    kind: "pattern",
    unit: "months",
    anchor: { type: "fixed", startMonth: 2, startDay: 1 },
    monthsPerPeriod: 12,
    nameTemplate: "FY{fy}",
  },
});

export const FISCAL_QUARTERS = summary({
  id: "ps-q",
  key: "quarters",
  name: "Quarters",
  kind: "pattern",
  isFiscalYear: false,
  definition: {
    kind: "pattern",
    unit: "months",
    anchor: { type: "fiscal_year" },
    monthsPerPeriod: 3,
    nameTemplate: "FY{fy} Q{n}",
  },
});

export const RETAIL_445 = summary({
  id: "ps-445",
  key: "retail_445",
  name: "Retail months",
  kind: "pattern",
  isFiscalYear: false,
  definition: {
    kind: "pattern",
    unit: "weeks",
    anchor: {
      type: "fixed",
      yearEnd: { weekday: 6, month: 1, rule: "nearest" },
    },
    periodWeeks: [4, 4, 5],
    nameTemplate: "FY{fy} P{n}",
  },
});

export const SPRINTS = summary({
  id: "ps-sprints",
  key: "sprints",
  name: "Sprints",
  kind: "pattern",
  isFiscalYear: false,
  definition: {
    kind: "pattern",
    unit: "cycle",
    startDate: "2025-01-08",
    lengthDays: 14,
    nameTemplate: "Sprint {n}",
  },
});

export const ENDED_SPRINTS = summary({
  ...SPRINTS,
  id: "ps-sprints-old",
  key: "sprints_2024",
  name: "Sprints (2024 cadence)",
  definition: {
    ...SPRINTS.definition,
    startDate: "2024-01-03",
    lengthDays: 21,
    endDate: "2024-12-31",
  },
});

export const GOAL_WINDOW = summary({
  id: "ps-goal",
  key: "goal_window",
  name: "Goal window",
  kind: "listed",
  isFiscalYear: false,
  definition: {
    kind: "listed",
    periods: [{ name: "Spring goal", start: "2025-03-15", end: "2025-09-14" }],
  },
});

export const FEB_CONTEXT: FiscalYearContext = {
  definition: FEB_FISCAL_YEAR.definition as FiscalYearContext["definition"],
};

export const PREVIEW_DATE = "2025-06-01";
