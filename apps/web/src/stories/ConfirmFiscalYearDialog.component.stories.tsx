import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { ConfirmFiscalYearDialogUI } from "../components/ConfirmFiscalYearDialog.component";

/** Changing the fiscal year asks first (#1350). */
const meta = {
  title: "Components/ConfirmFiscalYearDialog",
  component: ConfirmFiscalYearDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    setName: "Retail calendar",
    followerCount: 3,
    isPending: false,
    serverError: null,
    onConfirm: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof ConfirmFiscalYearDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const WithFollowers: Story = {};
export const NoFollowers: Story = { args: { followerCount: 0 } };
export const Saving: Story = { args: { isPending: true } };
export const Refused: Story = {
  args: {
    serverError: {
      message: "Sets of months follow the fiscal year, so it can't be weeks.",
      code: "PERIOD_SET_ANCHOR_MISMATCH",
    },
  },
};
