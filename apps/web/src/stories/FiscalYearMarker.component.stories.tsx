import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { FiscalYearMarkerUI } from "../components/FiscalYearMarker.component";

const options = [
  { key: "calendar_year", name: "Calendar year" },
  { key: "fiscal_feb", name: "Fiscal year (Feb 1)" },
  { key: "retail_year", name: "Retail year (NRF)" },
];

/** Which set is the fiscal year (#1350). */
const meta = {
  title: "Components/FiscalYearMarker",
  component: FiscalYearMarkerUI,
  tags: ["autodocs"],
  args: {
    value: "calendar_year",
    options,
    gate: { kind: "allow" },
    pending: false,
    onChange: fn(),
  },
} satisfies Meta<typeof FiscalYearMarkerUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const CalendarYear: Story = {};
export const FebruaryFiscalYear: Story = { args: { value: "fiscal_feb" } };
export const Saving: Story = { args: { value: "fiscal_feb", pending: true } };
/** Without `org.write`. */
export const ReadOnly: Story = {
  args: { value: "fiscal_feb", gate: { kind: "hide" } },
};
