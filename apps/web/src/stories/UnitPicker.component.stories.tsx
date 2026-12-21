import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import type { OrgUnit } from "@portalai/core/models";

import { NO_UNIT, UnitPickerUI } from "../components/UnitPicker.component";

const desk: OrgUnit = {
  id: "u1",
  organizationId: "org-1",
  key: "desk",
  label: "Desks",
  suffix: "desks",
  created: 1,
  createdBy: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

/** A number column's unit (#1349): a currency, a named unit, or both. */
const meta = {
  title: "Components/UnitPicker",
  component: UnitPickerUI,
  tags: ["autodocs"],
  args: {
    value: NO_UNIT,
    orgUnits: [desk],
    onChange: fn(),
    addGate: { kind: "allow" },
    onAddUnit: fn(),
  },
} satisfies Meta<typeof UnitPickerUI>;

export default meta;
type Story = StoryObj<typeof meta>;

export const NoUnit: Story = {};

export const Currency: Story = {
  args: { value: { ...NO_UNIT, currency: "USD" } },
};

export const NamedUnit: Story = {
  args: { value: { ...NO_UNIT, builtin: "sqft" } },
};

/** US dollars per square foot. */
export const Rate: Story = {
  args: { value: { currency: "USD", builtin: "sqft", orgUnitId: null } },
};

export const OrganizationUnit: Story = {
  args: { value: { ...NO_UNIT, orgUnitId: "u1" } },
};

/** Adding a unit needs access the caller doesn't have. */
export const AddUnitHeld: Story = {
  args: {
    addGate: { kind: "disable", reason: "Ask for access to add units" },
  },
};
