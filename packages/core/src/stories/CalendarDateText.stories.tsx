import type { Meta, StoryObj } from "@storybook/react";

import { CalendarDateText } from "../ui/CalendarDateText";

/** A calendar date, shown as written: never converted, never zoned (#1407). */
const meta = {
  title: "Components/CalendarDateText",
  component: CalendarDateText,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: { value: "2026-12-12" },
} satisfies Meta<typeof CalendarDateText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};
