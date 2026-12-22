import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { NumberColumnSettingsUI } from "../components/NumberColumnSettings.component";
import { NO_UNIT } from "../components/UnitPicker.component";

/** A number column's decimal places and unit (#1349), as the column
 *  definition dialogs show them. */
const meta = {
  title: "Components/NumberColumnSettings",
  component: NumberColumnSettingsUI,
  tags: ["autodocs"],
  args: {
    scale: 2,
    unit: NO_UNIT,
    orgUnits: [],
    onScaleChange: fn(),
    onUnitChange: fn(),
    scaleChanged: false,
    addUnitGate: { kind: "allow" },
    onAddUnit: fn(),
  },
} satisfies Meta<typeof NumberColumnSettingsUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const TwoPlaces: Story = {};

/** Values kept exactly as given. */
export const Exact: Story = { args: { scale: null } };

export const WithCurrency: Story = {
  args: { unit: { ...NO_UNIT, currency: "USD" } },
};

/** Editing a populated column's places: stored values are re-checked. */
export const ScaleChanged: Story = {
  args: { scale: 3, scaleChanged: true },
};
