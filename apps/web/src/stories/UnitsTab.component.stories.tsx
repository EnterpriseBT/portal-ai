import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import type { OrgUnit } from "@portalai/core/models";

import { UnitsTabUI } from "../components/UnitsTab.component";

const unit = (
  id: string,
  key: string,
  label: string,
  suffix: string
): OrgUnit => ({
  id,
  organizationId: "org-1",
  key,
  label,
  suffix,
  created: 1,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
});

/** Settings → Units (#1349). */
const meta = {
  title: "Components/UnitsTab",
  component: UnitsTabUI,
  tags: ["autodocs"],
  args: {
    units: [
      unit("u1", "desk", "Desks", "desks"),
      unit("u2", "bed", "Beds", "beds"),
    ],
    editGate: { kind: "allow" },
    onAdd: fn(),
    onEdit: fn(),
    onDelete: fn(),
  },
} satisfies Meta<typeof UnitsTabUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const Default: Story = {};

/** No units of its own yet: the built-ins are always there. */
export const Empty: Story = { args: { units: [] } };

/** Without `org.write`: read-only, saying why. */
export const ReadOnly: Story = {
  args: {
    editGate: { kind: "disable", reason: "Ask for access to edit units" },
  },
};
