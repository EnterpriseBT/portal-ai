import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { DeletePeriodSetDialogUI } from "../components/DeletePeriodSetDialog.component";

/** Deleting a period set (#1350). */
const meta = {
  title: "Components/DeletePeriodSetDialog",
  component: DeletePeriodSetDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    setName: "Sprints",
    isFiscalYear: false,
    inUse: null,
    isPending: false,
    serverError: null,
    onConfirm: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof DeletePeriodSetDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** Deleting the fiscal year falls back to the calendar year. */
export const FiscalYear: Story = {
  args: { setName: "Fiscal year", isFiscalYear: true },
};

export const Deleting: Story = { args: { isPending: true } };

/** Refused: a pin and a view use it (linked, so they can be changed), one
 *  use the caller can't see, and quarters follow it. Delete is held. */
export const InUse: Story = {
  args: {
    setName: "Fiscal year",
    isFiscalYear: true,
    inUse: {
      referrers: [
        { type: "period_set", id: "ps-q", name: "Quarters" },
        { type: "pin", id: "pin-1", name: "Revenue by fiscal quarter" },
        {
          type: "curated_view",
          id: "view-1",
          name: "Bookings this fiscal year",
        },
      ],
      hiddenCount: 1,
    },
    serverError: {
      message: "This period set is in use. Remove what uses it first.",
      code: "PERIOD_SET_IN_USE",
    },
  },
};
