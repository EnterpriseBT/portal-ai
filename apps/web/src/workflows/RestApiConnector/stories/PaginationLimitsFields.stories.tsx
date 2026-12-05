import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { PaginationLimitsFieldsUI } from "../PaginationLimitsFields.component";

const meta = {
  title: "Workflows/RestApiConnector/PaginationLimitsFields",
  component: PaginationLimitsFieldsUI,
  args: {
    maxPages: "",
    maxRecords: "",
    onChange: fn(),
    onBlur: fn(),
    errors: {},
    touched: {},
    showMaxPages: true,
  },
  decorators: [(Story) => <div style={{ maxWidth: 640 }}>{Story()}</div>],
} satisfies Meta<typeof PaginationLimitsFieldsUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

export const Set: Story = { args: { maxPages: "50", maxRecords: "5000" } };

export const Errors: Story = {
  args: {
    maxPages: "5000",
    maxRecords: "0",
    errors: {
      maxPages: "Max pages can't be more than 1,000, the platform limit.",
      maxRecords: "Enter a whole number of 1 or more.",
    },
    touched: { maxPages: true, maxRecords: true },
  },
};

/** A single-page endpoint takes only a record limit. */
export const RecordsOnly: Story = {
  args: { showMaxPages: false, maxRecords: "250" },
};
