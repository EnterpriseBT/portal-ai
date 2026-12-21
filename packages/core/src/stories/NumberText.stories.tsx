import type { Meta, StoryObj } from "@storybook/react";

import { NumberText } from "../ui/NumberText";

const sqft = { key: "sqft", label: "Square feet", suffix: "sq ft" };

/** One stored number, by the app's one rule (#1349): exact digits, the
 *  column's scale and unit, and the viewer's separators. */
const meta = {
  title: "Components/NumberText",
  component: NumberText,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    value: "1234.5",
    display: {
      scale: 2,
      unit: { currency: "USD", named: null, label: "USD" },
    },
    locale: "en-US",
  },
} satisfies Meta<typeof NumberText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Usd: Story = {};

/** A zero-decimal currency. */
export const Yen: Story = {
  args: {
    value: "1234",
    display: { scale: 0, unit: { currency: "JPY", named: null, label: "JPY" } },
  },
};

/** The locale places the symbol and the separators. */
export const EuroGerman: Story = {
  args: {
    display: { scale: 2, unit: { currency: "EUR", named: null, label: "EUR" } },
    locale: "de-DE",
  },
};

export const SquareFeet: Story = {
  args: {
    value: "1200",
    display: {
      scale: 0,
      unit: { currency: null, named: sqft, label: "sq ft" },
    },
  },
};

/** Shown as stored, never multiplied. */
export const Percent: Story = {
  args: {
    value: "12.5",
    display: {
      scale: 1,
      unit: {
        currency: null,
        named: { key: "percent", label: "Percent", suffix: "%" },
        label: "%",
      },
    },
  },
};

/** A rate: currency per unit. */
export const UsdPerSquareFoot: Story = {
  args: {
    value: "12.5",
    display: {
      scale: 2,
      unit: { currency: "USD", named: sqft, label: "USD / sq ft" },
    },
  },
};

/** Inputs with different units: no unit, never a guessed one. */
export const Unitless: Story = {
  args: { display: { scale: 2, unit: null } },
};

/** No declared scale: the places as stored. */
export const Exact: Story = {
  args: { value: "0.123456", display: { scale: null, unit: null } },
};

/** Every digit of a long value survives. */
export const LongValue: Story = {
  args: {
    value: "1234567890123456789012345678.25",
    display: { scale: 2, unit: null },
  },
};
