import type { Meta, StoryObj } from "@storybook/react";

import { DateTimeText } from "../ui/DateTimeText";

/** One instant, in the app's format and the zone its surface uses (#1407). */
const meta = {
  title: "Components/DateTimeText",
  component: DateTimeText,
  parameters: { layout: "centered" },
  tags: ["autodocs"],
  args: {
    value: "2026-12-21T19:30:05.000Z",
    zone: { timeZone: "America/New_York", fallback: false },
  },
} satisfies Meta<typeof DateTimeText>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Absolute: Story = {};

export const Seconds: Story = { args: { precision: "second" } };

export const DateOnly: Story = { args: { precision: "date" } };

/** Under a column header that names the zone; the zone is in the tooltip. */
export const Bare: Story = { args: { variant: "absolute-bare" } };

export const Relative: Story = {
  args: {
    variant: "relative",
    nowMs: Date.parse("2026-12-21T19:35:05.000Z"),
  },
};

/** The organization's zone is unset or unrecognised: labelled UTC. */
export const FallbackZone: Story = {
  args: { zone: { timeZone: "UTC", fallback: true } },
};
