import React, { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react";

import { DateTimeField, type DateTimeFieldProps } from "../ui/DateTimeField";

/** A date and time typed section by section or picked, as `YYYY-MM-DDTHH:mm`. */
const Controlled = (args: DateTimeFieldProps) => {
  const [value, setValue] = useState(args.value);
  return (
    <DateTimeField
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
  title: "Components/Form/DateTimeField",
  component: DateTimeField,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    label: "Due",
    value: "2025-01-08T14:30",
    onChange: () => {},
  },
  render: (args) => <Controlled {...args} />,
} satisfies Meta<typeof DateTimeField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Empty: Story = { args: { value: "", required: true } };

export const WithHelperText: Story = {
  args: { value: "", helperText: "When the work is due, in UTC." },
};

export const Error: Story = {
  args: {
    value: "",
    required: true,
    error: true,
    helperText: "Enter a date and time",
  },
};

/** A value read back from the API carries an offset; it shows in UTC. */
export const StoredOffsetValue: Story = {
  args: { value: "2025-02-01T14:30:00.000+00:00" },
};

export const Disabled: Story = { args: { disabled: true } };

/** Named for assistive technology only, as in a filter row. */
export const AriaLabelled: Story = {
  args: { label: undefined, "aria-label": "Maximum", size: "small" },
};
