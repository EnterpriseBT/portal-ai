import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { DeleteUnitDialogUI } from "../components/DeleteUnitDialog.component";

/** Deleting an organization's unit (#1349). */
const meta = {
  title: "Components/DeleteUnitDialog",
  component: DeleteUnitDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    unitLabel: "Desks",
    inUse: null,
    isPending: false,
    serverError: null,
    onConfirm: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof DeleteUnitDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

export const Deleting: Story = { args: { isPending: true } };

/** Refused: columns use it. The readable ones are linked; the rest counted. */
export const InUse: Story = {
  args: {
    inUse: {
      referrers: [
        { type: "column_definition", id: "c1", name: "Desk count" },
        { type: "column_definition", id: "c2", name: "Desks per floor" },
      ],
      hiddenCount: 2,
    },
    serverError: {
      message: "Desks is used by columns. Change their unit first.",
      code: "UNIT_IN_USE",
    },
  },
};
