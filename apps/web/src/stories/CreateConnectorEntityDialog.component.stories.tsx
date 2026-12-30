import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { CreateConnectorEntityDialogUI } from "../components/CreateConnectorEntityDialog.component";
import { editKeyThenLabel, typeLabel } from "./key-follows-label.play";

/** Creating an entity by hand (#1481: the key follows the label). */
const meta = {
  title: "Components/CreateConnectorEntityDialog",
  component: CreateConnectorEntityDialogUI,
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    onSubmit: fn(),
    isPending: false,
    serverError: null,
    lockedConnectorInstance: { id: "ci-1", name: "Sales CRM" },
    onSearchConnectorInstances: async () => [
      { value: "ci-1", label: "Sales CRM" },
      { value: "ci-2", label: "Finance ERP" },
    ],
  },
} satisfies Meta<typeof CreateConnectorEntityDialogUI>;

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
      message:
        'An entity with key "orders" already exists for this organization',
      code: "CONNECTOR_ENTITY_KEY_CONFLICT",
    },
  },
  play: typeLabel(/^Label/, "Orders"),
};

/** Opened from the Entities page: pick the connector too. */
export const PickConnector: Story = {
  args: { lockedConnectorInstance: null },
};
