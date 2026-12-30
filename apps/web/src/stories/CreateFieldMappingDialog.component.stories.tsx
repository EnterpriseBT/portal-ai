import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import { CreateFieldMappingDialog } from "../components/CreateFieldMappingDialog.component";
import { editKeyThenLabel, typeLabel } from "./key-follows-label.play";

const ENTITIES = [
  { value: "ent-1", label: "Contacts" },
  { value: "ent-2", label: "Deals" },
];

/** Mapping a column definition to an entity's source field (#1481: the
 *  normalized key follows the source field). */
const meta = {
  title: "Components/CreateFieldMappingDialog",
  component: CreateFieldMappingDialog,
  tags: ["autodocs"],
  args: {
    open: true,
    onClose: fn(),
    onSubmit: fn(),
    onSearchConnectorEntities: async () => ENTITIES,
    onSearchConnectorEntitiesForRefKey: async () => ENTITIES,
    isPending: false,
    serverError: null,
    columnDefinitionId: "cd-1",
    columnDefinitionLabel: "First Name",
    columnDefinitionType: "string",
  },
} satisfies Meta<typeof CreateFieldMappingDialog>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Empty: Story = {};

/** Typing "2024 Café Sales" fills in `f_2024_cafe_sales`. */
export const KeyFollowsSourceField: Story = {
  play: typeLabel(/^Source Field/),
};

/** After the key is edited, more typing in the source field leaves it alone. */
export const KeyEdited: Story = {
  play: editKeyThenLabel(/^Source Field/, /^Normalized Key/),
};

export const KeyTaken: Story = {
  args: {
    serverError: {
      message:
        "A field mapping with this normalizedKey already exists on the same connector entity",
      code: "FIELD_MAPPING_DUPLICATE_NORMALIZED_KEY",
    },
  },
  play: typeLabel(/^Source Field/, "First Name"),
};
