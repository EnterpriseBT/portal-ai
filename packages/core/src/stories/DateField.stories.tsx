import React, { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react";

import { DateField, type DateFieldProps } from "../ui/DateField";

/** A date typed day by day or picked from a calendar, as `YYYY-MM-DD`. */
const Controlled = (args: DateFieldProps) => {
  const [value, setValue] = useState(args.value);
  return (
    <DateField
      {...args}
      value={value}
      onChange={(next) => {
        setValue(next);
        args.onChange(next);
      }}
    />
  );
};

const meta = {
  title: "Components/Form/DateField",
  component: DateField,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    label: "First period starts",
    value: "2025-01-08",
    onChange: () => {},
  },
  render: (args) => <Controlled {...args} />,
} satisfies Meta<typeof DateField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = { args: { value: "", required: true } };

export const WithHelperText: Story = {
  args: {
    value: "",
    helperText: "The last period is the one containing this date.",
  },
};

export const Error: Story = {
  args: { value: "", required: true, error: true, helperText: "Enter a date" },
};

/** The calendar offers only the dates between its bounds. */
export const Bounded: Story = {
  args: { minDate: "1950-01-01", maxDate: "2149-12-31" },
};

export const Disabled: Story = { args: { disabled: true } };

/** Named for assistive technology only, as in a filter row (#1398). */
export const AriaLabelled: Story = {
  args: { label: undefined, "aria-label": "Minimum", size: "small" },
};
