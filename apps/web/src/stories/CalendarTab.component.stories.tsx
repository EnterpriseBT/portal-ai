import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { CalendarTabUI } from "../components/CalendarTab.component";
import {
  BUILTIN_SETS,
  ENDED_SPRINTS,
  FEB_FISCAL_YEAR,
  FISCAL_QUARTERS,
  GOAL_WINDOW,
  RETAIL_445,
  SPRINTS,
} from "./period-sets-fixtures";

/** Settings → Calendar (#1350). For product sign-off before wiring. */
const meta = {
  title: "Components/CalendarTab",
  component: CalendarTabUI,
  tags: ["autodocs"],
  args: {
    builtins: BUILTIN_SETS,
    periodSets: [],
    fiscalYearKey: "calendar_year",
    editGate: { kind: "allow" },
    markerPending: false,
    onMarkFiscalYear: fn(),
    onAdd: fn(),
    onEdit: fn(),
    onDelete: fn(),
    onViewPeriods: fn(),
  },
} satisfies Meta<typeof CalendarTabUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** A new organization: only the built-in calendar sets. */
export const Empty: Story = {};

/** A Feb-1 fiscal year with quarters that follow it. */
export const FiscalYearWithQuarters: Story = {
  args: {
    periodSets: [FEB_FISCAL_YEAR, FISCAL_QUARTERS],
    fiscalYearKey: FEB_FISCAL_YEAR.key,
  },
};

/** Every kind of set side by side. */
export const EveryKind: Story = {
  args: {
    periodSets: [
      FEB_FISCAL_YEAR,
      FISCAL_QUARTERS,
      RETAIL_445,
      SPRINTS,
      ENDED_SPRINTS,
      GOAL_WINDOW,
    ],
    fiscalYearKey: FEB_FISCAL_YEAR.key,
  },
};

/** Without `org.write`: everything visible, nothing to change. */
export const ReadOnly: Story = {
  args: { ...FiscalYearWithQuarters.args, editGate: { kind: "hide" } },
};

export const SavingFiscalYear: Story = {
  args: { ...FiscalYearWithQuarters.args, markerPending: true },
};
