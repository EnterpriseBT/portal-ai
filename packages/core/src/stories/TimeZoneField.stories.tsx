import React, { useState } from "react";
import type { Meta, StoryObj } from "@storybook/react";

import { TimeZoneField, type TimeZoneFieldProps } from "../ui/TimeZoneField";

/** An IANA time zone picker, each zone with its current offset (#1407). */
const Controlled = (args: TimeZoneFieldProps) => {
  const [value, setValue] = useState(args.value);
  return (
    <TimeZoneField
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
  title: "Components/Form/TimeZoneField",
  component: TimeZoneField,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    label: "Time zone",
    value: "America/New_York",
    onChange: () => {},
    required: true,
  },
  render: (args) => <Controlled {...args} />,
} satisfies Meta<typeof TimeZoneField>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const WithError: Story = {
  args: {
    value: null,
    error: true,
    helperText: "Choose a time zone from the list",
  },
};
