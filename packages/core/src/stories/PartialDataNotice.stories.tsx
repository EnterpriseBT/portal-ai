import type { Meta, StoryObj } from "@storybook/react";

import { PartialDataNotice } from "../ui/PartialDataNotice";
import { partialDataNote } from "../utils/partial-data-note.util";

const meta = {
  title: "Components/PartialDataNotice",
  component: PartialDataNotice,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
} satisfies Meta<typeof PartialDataNotice>;

export default meta;
type Story = StoryObj<typeof meta>;

const rows = { shown: 100_000, truncated: true, unit: "rows" } as const;

export const TableCannotContinue: Story = {
  args: {
    message: partialDataNote({
      ...rows,
      matchedCount: 1_234_567,
      matchedCountExact: true,
      surface: "table",
    }),
  },
};

export const ChartInexactTotal: Story = {
  args: {
    message: partialDataNote({
      ...rows,
      matchedCount: 1_234_567,
      matchedCountExact: false,
      surface: "chart",
    }),
  },
};

export const ShowDataNoTotal: Story = {
  args: { message: partialDataNote({ ...rows, surface: "data" }) },
};

export const MapFeatures: Story = {
  args: {
    message: partialDataNote({
      shown: 5_000,
      truncated: true,
      matchedCount: 12_000,
      matchedCountExact: true,
      unit: "features",
      surface: "map",
    }),
  },
};

export const Empty: Story = { args: {} };
