import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { ColumnNumberChangeConfirmUI } from "../components/ColumnNumberChangeConfirm.component";

/** The Edit Column Definition dialog asks before a number column's unit or
 *  decimal places change (#1349), naming what the column reaches. */
const meta = {
  title: "Components/ColumnNumberChangeConfirm",
  component: ColumnNumberChangeConfirmUI,
  tags: ["autodocs"],
  args: {
    usage: { entities: 3, records: 12480 },
    onConfirm: fn(),
  },
} satisfies Meta<typeof ColumnNumberChangeConfirmUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** USD → EUR: a relabel, never a conversion. */
export const UnitChange: Story = {
  args: { unitChange: { from: "USD", to: "EUR" } },
};

/** 2 → 0 places: stored values are re-checked. */
export const ScaleChange: Story = {
  args: { scaleChange: { from: 2, to: 0 } },
};

export const Both: Story = {
  args: {
    unitChange: { from: null, to: "USD / sq ft" },
    scaleChange: { from: null, to: 2 },
  },
};

/** While the usage is being counted. */
export const CountsLoading: Story = {
  args: { unitChange: { from: "sq ft", to: "sq m" }, usage: null },
};

/** A column nothing maps yet. The dialog saves these without asking; the
 *  state is shown for completeness. */
export const NothingMappedYet: Story = {
  args: {
    unitChange: { from: "USD", to: "EUR" },
    usage: { entities: 0, records: 0 },
  },
};

export const Saving: Story = {
  args: { scaleChange: { from: 2, to: 4 }, pending: true },
};
