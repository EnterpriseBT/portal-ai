import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { generatePeriods } from "@portalai/core/utils";

import { PeriodSetPeriodsDialogUI } from "../components/PeriodSetPeriodsDialog.component";
import { describePeriodSet } from "../utils/period-set-display.util";
import {
  FEB_CONTEXT,
  FISCAL_QUARTERS,
  GOAL_WINDOW,
  PREVIEW_DATE,
  SPRINTS,
} from "./period-sets-fixtures";

/** View periods (#1350): a set's periods, one calendar year at a time. */

const inYear = (
  periods: { name: string; start: string; end: string }[],
  year: number
) =>
  periods.filter((p) => p.start <= `${year}-12-31` && p.end >= `${year}-01-01`);

const QUARTER_PERIODS = generatePeriods(
  FISCAL_QUARTERS.definition,
  FEB_CONTEXT
);
const SPRINT_PERIODS = generatePeriods(SPRINTS.definition, FEB_CONTEXT);

const meta = {
  title: "Components/PeriodSetPeriodsDialog",
  component: PeriodSetPeriodsDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    setName: FISCAL_QUARTERS.name,
    description: describePeriodSet(FISCAL_QUARTERS.definition),
    year: 2025,
    minYear: 1950,
    maxYear: 2149,
    today: PREVIEW_DATE,
    lengthUnit: "months",
    periods: inYear(QUARTER_PERIODS, 2025),
    isLoading: false,
    error: null,
    onYearChange: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof PeriodSetPeriodsDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Quarters following a Feb-1 fiscal year: 2025 overlaps FY2025 Q4 to
 *  FY2026 Q4, and the quarter containing today is marked Current. */
export const FiscalQuarters: Story = {};

/** Stepped away from today's year: This year returns to it. */
export const AnotherYear: Story = {
  args: { year: 2031, periods: inYear(QUARTER_PERIODS, 2031) },
};

/** Two-week sprints, numbered continuously across the year boundary. */
export const Sprints: Story = {
  args: {
    setName: SPRINTS.name,
    description: describePeriodSet(SPRINTS.definition),
    minYear: 2025,
    lengthUnit: "days",
    periods: inYear(SPRINT_PERIODS, 2025),
  },
};

/** A listed goal window: one period, nothing before or after its year. */
export const GoalWindow: Story = {
  args: {
    setName: GOAL_WINDOW.name,
    description: describePeriodSet(GOAL_WINDOW.definition),
    minYear: 2025,
    maxYear: 2025,
    lengthUnit: "days",
    periods:
      GOAL_WINDOW.definition.kind === "listed"
        ? GOAL_WINDOW.definition.periods
        : [],
  },
};

/** A year the set has no periods in (a gap). */
export const EmptyYear: Story = {
  args: {
    setName: GOAL_WINDOW.name,
    description: describePeriodSet(GOAL_WINDOW.definition),
    minYear: 2024,
    maxYear: 2026,
    year: 2026,
    periods: [],
  },
};

export const Loading: Story = { args: { isLoading: true, periods: [] } };

export const Failed: Story = {
  args: { error: "The periods couldn't be loaded. Try again.", periods: [] },
};
