import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";

import {
  PinnedResultDetailUI,
  type PinnedResultDetailUIProps,
} from "../views/PinnedResultDetail.view";

import type { PortalResult } from "@portalai/core/models";

/** #1389: a pin made from a saved view, with no portal or station. */
const viewPin: PortalResult = {
  id: "pin-1",
  organizationId: "org-1",
  stationId: null,
  curatedViewId: "cv-1",
  connectorEntityId: null,
  portalId: null,
  messageId: null,
  blockIndex: null,
  name: "Paid invoices",
  type: "data-table",
  content: {},
  created: Date.now() - 3_600_000,
  createdBy: "user-1",
  definerPrincipalType: "user",
  definerPrincipalId: "user-1",
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
};

const meta = {
  title: "Views/PinnedResultDetail",
  component: PinnedResultDetailUI,
  parameters: { layout: "fullscreen" },
  args: {
    result: viewPin,
    canShare: true,
    canWrite: true,
    canDelete: true,
    onRenameClick: fn(),
    onDeleteClick: fn(),
    onUnpin: fn(),
    onNavigate: fn(),
    source: {
      kind: "curated_view",
      name: "Paid invoices",
      deleted: false,
      href: "/views/cv-1",
    },
  },
} satisfies Meta<typeof PinnedResultDetailUI>;

export default meta;
type Story = StoryObj<PinnedResultDetailUIProps>;

/** #1389: the reader can open the view: its name links to it. No Open
 *  Portal, since the pin has none. */
export const SourceLinked: Story = {};

/** Shared with someone who can't read the view: named, not linked. */
export const SourceNotReadable: Story = {
  args: {
    canShare: false,
    canWrite: false,
    canDelete: false,
    source: {
      kind: "curated_view",
      name: "Paid invoices",
      deleted: false,
      href: null,
    },
  },
};

/** The view was deleted: the pin stays, says so, and shows no data. */
export const SourceDeleted: Story = {
  args: {
    source: {
      kind: "curated_view",
      name: "Paid invoices",
      deleted: true,
      href: null,
    },
    dataRefusal: "source-deleted",
  },
};
