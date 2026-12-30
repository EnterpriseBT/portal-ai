import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { CreateColumnDefinitionDialog } from "../components/CreateColumnDefinitionDialog.component";
import { editKeyThenLabel, typeLabel } from "./key-follows-label.play";

/** Creating a column definition (#1481: the key follows the label). */
const meta = {
  title: "Components/CreateColumnDefinitionDialog",
  component: CreateColumnDefinitionDialog,
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    onSubmit: fn(),
    isPending: false,
    serverError: null,
  },
} satisfies Meta<typeof CreateColumnDefinitionDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

/** Typing "2024 Café Sales" fills in `f_2024_cafe_sales`. */
export const KeyFollowsLabel: Story = { play: typeLabel(/^Label/) };

/** After the key is edited, more typing in the label leaves it alone. */
export const KeyEdited: Story = {
  play: editKeyThenLabel(/^Label/, /^Key/),
};

export const KeyTaken: Story = {
  args: {
    serverError: {
      message: 'A column definition with key "customer_name" already exists',
      code: "COLUMN_DEFINITION_KEY_TAKEN",
    },
  },
  play: typeLabel(/^Label/, "Customer Name"),
};
