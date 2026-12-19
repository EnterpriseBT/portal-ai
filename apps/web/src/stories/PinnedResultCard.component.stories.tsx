import type { Meta, StoryObj } from "@storybook/react";
import { fn } from "@storybook/test";
import type { PortalResultListResponsePayload } from "@portalai/core/contracts";

import {
  PinnedResultCardUI,
  type PinnedResultCardUIProps,
} from "../components/PinnedResultCard.component";

type Row = PortalResultListResponsePayload["portalResults"][number];

const pin = (overrides: Partial<Row>): Row => ({
  id: "result-1",
  organizationId: "org-1",
  stationId: "station-1",
  curatedViewId: null,
  connectorEntityId: null,
  portalId: "portal-1",
  messageId: null,
  blockIndex: null,
  name: "Open invoices by region",
  type: "data-table",
  content: {},
  created: Date.now() - 3_600_000,
  createdBy: "user-1",
  definerPrincipalType: "user",
  definerPrincipalId: "user-1",
  definer: { id: "user-1", displayName: "Ana Ruiz" },
  mode: "user",
  viewerIsDefiner: false,
  updated: null,
  updatedBy: null,
  deleted: null,
  deletedBy: null,
  portalName: "Revenue review",
  capabilities: {
    read: true,
    write: false,
    delete: false,
    share: false,
    publish: false,
  },
  ...overrides,
});

const meta = {
  title: "Components/PinnedResultCard",
  component: PinnedResultCardUI,
  parameters: { layout: "padded" },
  tags: ["autodocs"],
  args: { onUnpin: fn(), result: pin({}) },
} satisfies Meta<typeof PinnedResultCardUI>;

export default meta;
type Story = StoryObj<PinnedResultCardUIProps>;

/** #1248: someone else's pin, shown with their access. */
export const AsAPerson: Story = {};

/** The caller's own pin: no label, it's their data. */
export const OwnPin: Story = {
  args: { result: pin({ viewerIsDefiner: true }) },
};

/** Runs with a group's access. */
export const PublishedAsGroup: Story = {
  args: {
    result: pin({
      mode: "group",
      definerPrincipalType: "group",
      definerPrincipalId: "g-1",
      definer: { id: "g-1", displayName: "Finance analysts" },
    }),
  },
};

/** Runs as each viewer: the reader's own data. */
export const EachViewer: Story = {
  args: {
    result: pin({
      mode: "viewer",
      definerPrincipalType: "viewer",
      definerPrincipalId: null,
      definer: undefined,
      viewerIsDefiner: true,
    }),
  },
};

/** Its group was deleted: the pin shows no data. */
export const GroupDeleted: Story = {
  args: {
    result: pin({
      mode: "group",
      definerPrincipalType: "group",
      definerPrincipalId: "g-1",
      definer: { id: "g-1", displayName: "", deleted: true },
    }),
  },
};

/** #1389: a pin made from a saved view, naming it. */
export const FromAView: Story = {
  args: {
    result: pin({
      stationId: null,
      portalName: null,
      curatedViewId: "cv-1",
      sourceKind: "curated_view",
      sourceName: "Paid invoices",
      sourceDeleted: false,
    }),
  },
};

/** #1389: a pin whose entity was deleted. */
export const SourceDeleted: Story = {
  args: {
    result: pin({
      stationId: null,
      portalName: null,
      connectorEntityId: "e-1",
      sourceKind: "connector_entity",
      sourceName: "Invoices",
      sourceDeleted: true,
    }),
  },
};
