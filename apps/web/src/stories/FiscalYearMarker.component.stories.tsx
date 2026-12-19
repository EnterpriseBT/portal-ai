import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { FiscalYearMarkerUI } from "../components/FiscalYearMarker.component";

const options = [
  { key: "calendar_year", name: "Calendar year" },
  { key: "fiscal_feb", name: "Fiscal year (Feb 1)" },
  {
    key: "retail_year",
    name: "Retail year (NRF)",
    disabledReason:
      "2 sets of months follow the fiscal year, and a year of weeks can't place them",
  },
];

/** Which set is the fiscal year (#1350). */
const meta = {
  title: "Components/FiscalYearMarker",
  component: FiscalYearMarkerUI,
  tags: ["autodocs"],
  args: {
    value: "fiscal_feb",
    options,
    followerCount: 2,
    gate: { kind: "allow" },
    proposedKey: null,
    pending: false,
    serverError: null,
    onPropose: fn(),
    onConfirm: fn(),
  },
} satisfies Meta<typeof FiscalYearMarkerUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** Open it: the retail year is offered but held back, saying why. */
export const FebruaryFiscalYear: Story = {};
export const CalendarYear: Story = {
  args: {
    value: "calendar_year",
    followerCount: 0,
    options: options.slice(0, 2),
  },
};
/** A choice waits for confirmation. */
export const Confirming: Story = { args: { proposedKey: "calendar_year" } };
export const Saving: Story = {
  args: { proposedKey: "calendar_year", pending: true },
};
export const Refused: Story = {
  args: {
    proposedKey: "calendar_year",
    serverError: {
      message: "Sets of weeks follow the fiscal year, so it can't be months.",
      code: "PERIOD_SET_ANCHOR_MISMATCH",
    },
  },
};
/** Without `org.write`. */
export const ReadOnly: Story = { args: { gate: { kind: "hide" } } };
