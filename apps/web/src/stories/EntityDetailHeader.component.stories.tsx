import type { Meta, StoryObj } from "@storybook/react";

import { EntityDetailHeaderUI } from "../components/EntityDetailHeader.component";

const entity = {
  id: "ent-1",
  connectorInstanceId: "inst-1",
  organizationId: "org-1",
  key: "contacts",
  label: "Contacts",
  sourcePortalId: null,
  created: 1700000000000,
  createdBy: "system",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  capabilities: { read: true, write: true, delete: true },
};

const meta = {
  title: "Components/EntityDetailHeader",
  component: EntityDetailHeaderUI,
  parameters: { layout: "padded" },
  args: {
    zone: { timeZone: "America/New_York", fallback: false },
    entity,
    connectorInstanceName: "CRM",
    recordCount: 1200,
    lastSyncAt: 1700000000000,
    editGate: { kind: "allow" },
    deleteGate: { kind: "allow" },
    createViewGate: { kind: "allow" },
    onOpenCreateView: () => {},
    onOpenEditDialog: () => {},
    onOpenDeleteDialog: () => {},
    onNavigate: () => {},
  },
} satisfies Meta<typeof EntityDetailHeaderUI>;

export default meta;
type Story = StoryObj<typeof meta>;

/** #1368: Create view in the actions menu, before Delete. */
export const CreateViewShown: Story = {};

/** Can read views but not create them: disabled, naming the access. */
export const CreateViewDisabled: Story = {
  args: {
    createViewGate: {
      kind: "disable",
      reason: "Ask for access to create views",
    },
  },
};

/** Can't read views: no Create view. */
export const CreateViewHidden: Story = {
  args: { createViewGate: { kind: "hide" } },
};

/** A reader who can't change the entity: Create view is the menu's only item. */
export const ReadOnlyEntity: Story = {
  args: {
    entity: {
      ...entity,
      capabilities: { read: true, write: false, delete: false },
    },
    editGate: { kind: "hide" },
    deleteGate: { kind: "hide" },
  },
};

/** #1389: Pin in the actions menu. */
export const PinShown: Story = {
  args: { pinGate: { kind: "allow" }, onPin: () => {} },
};

/** Can see pins but not create them: Pin disabled, naming the access. */
export const PinDisabled: Story = {
  args: {
    pinGate: { kind: "disable", reason: "Needs pin create" },
    onPin: () => {},
  },
};
