import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { UnitDialogUI } from "../components/UnitDialog.component";
import { editKeyThenLabel, typeLabel } from "./key-follows-label.play";

/** Adding or renaming an organization's unit (#1349), from Settings → Units
 *  or from a number column's unit picker. */
const meta = {
  title: "Components/UnitDialog",
  component: UnitDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    editing: null,
    isPending: false,
    serverError: null,
    onSubmit: fn(),
    onClose: fn(),
  },
} satisfies Meta<typeof UnitDialogUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Add: Story = {};

/** #1481: typing "2024 Café Sales" fills in `f_2024_cafe_sales`. */
export const KeyFollowsName: Story = { play: typeLabel(/^Name/) };

/** #1481: after the key is edited, more typing in the name leaves it alone. */
export const KeyEdited: Story = {
  play: editKeyThenLabel(/^Name/, /^Key/),
};

/** Renaming: the key can't change. */
export const Rename: Story = {
  args: { editing: { key: "desk", label: "Desks", suffix: "desks" } },
};

/** Refused: the key is a built-in unit or a currency code. */
export const KeyReserved: Story = {
  args: {
    serverError: {
      message: "sqft is a built-in unit. Pick another key.",
      code: "UNIT_KEY_RESERVED",
    },
  },
};

export const KeyTaken: Story = {
  args: {
    serverError: {
      message: "Your organization already has a unit with the key desk.",
      code: "UNIT_KEY_TAKEN",
    },
  },
  play: typeLabel(/^Name/, "Desk"),
};

export const Saving: Story = { args: { isPending: true } };
